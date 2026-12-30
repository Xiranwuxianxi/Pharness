use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};
use tauri::{async_runtime, AppHandle, Manager};

struct Process {
    parent: u32,
    started: Option<u64>,
    cpu_ns: Option<u64>,
}

fn descendants(root: u32, processes: &HashMap<u32, Process>) -> (HashSet<u32>, bool) {
    if processes.get(&root).and_then(|p| p.started).is_none() {
        return (HashSet::new(), false);
    }
    let mut children = HashMap::<u32, Vec<u32>>::new();
    for (&pid, process) in processes {
        children.entry(process.parent).or_default().push(pid);
    }
    let mut members = HashSet::from([root]);
    let mut queue = vec![root];
    let mut complete = true;
    while let Some(parent) = queue.pop() {
        for &child in children.get(&parent).into_iter().flatten() {
            match processes[&child].started {
                Some(started) if Some(started) >= processes[&parent].started => {
                    if members.insert(child) {
                        queue.push(child);
                    } else {
                        complete = false;
                    }
                }
                None => complete = false,
                _ => {} // An older child belongs to a previous owner of the parent's PID.
            }
        }
    }
    (members, complete)
}

type CpuTimes = HashMap<(u32, u64), Option<u64>>;

fn cpu_percentage(
    before: &CpuTimes,
    after: &CpuTimes,
    elapsed: Duration,
    cores: u32,
) -> (Option<f64>, bool) {
    if elapsed.is_zero() || cores == 0 {
        return (None, false);
    }
    let mut total = None;
    let mut complete = true;
    for (id, &current) in after {
        let Some(&previous) = before.get(id) else {
            continue;
        };
        if let (Some(current), Some(previous)) = (current, previous) {
            let delta = current.saturating_sub(previous);
            total = Some(total.unwrap_or(0.0) + delta as f64);
            complete &= current >= previous;
        } else {
            complete = false;
        }
    }
    (
        total.map(|ns| ns / 1e9 / elapsed.as_secs_f64() / f64::from(cores) * 100.0),
        complete,
    )
}

#[derive(Default)]
struct Sample {
    cpu_times: CpuTimes,
    memory: u64,
    complete: bool,
    cores: u32,
}

fn collect(
    root: u32,
    processes: &HashMap<u32, Process>,
    mut memory: impl FnMut(u32, u64) -> Option<(u64, bool)>,
    cores: u32,
    enumerated: bool,
) -> Sample {
    let (members, attributed) = descendants(root, processes);
    let mut sample = Sample {
        complete: enumerated && attributed && cores > 0,
        cores,
        ..Sample::default()
    };
    for pid in members {
        let process = &processes[&pid];
        let started = process
            .started
            .expect("attributed process has a creation time");
        sample.cpu_times.insert((pid, started), process.cpu_ns);
        sample.complete &= process.cpu_ns.is_some();
        if let Some((bytes, private_resident)) = memory(pid, started) {
            sample.memory = sample.memory.saturating_add(bytes);
            sample.complete &= private_resident;
        } else {
            sample.complete = false;
        }
    }
    sample
}

struct CachedSample {
    started_at: Instant,
    finished_at: Instant,
    times: CpuTimes,
    result: Value,
}

#[derive(Default)]
pub(super) struct Sampler(async_runtime::Mutex<Option<CachedSample>>);

#[tauri::command]
pub(super) async fn resource_usage(app: AppHandle) -> Value {
    let state = app.state::<Sampler>();
    let mut cached = state.0.lock().await;
    if let Some(last) = cached
        .as_ref()
        .filter(|last| last.finished_at.elapsed() < Duration::from_secs(1))
    {
        return last.result.clone();
    }
    let (started_at, sample) =
        async_runtime::spawn_blocking(|| (Instant::now(), platform::sample(std::process::id())))
            .await
            .unwrap_or_else(|_| (Instant::now(), Sample::default()));
    let (cpu, cpu_complete) = cached.as_ref().map_or((None, true), |last| {
        cpu_percentage(
            &last.times,
            &sample.cpu_times,
            started_at - last.started_at,
            sample.cores,
        )
    });
    let result = json!({
        "memory": sample.memory, "cpu": cpu, "processes": sample.cpu_times.len(),
        "complete": sample.complete && cpu_complete,
    });
    *cached = Some(CachedSample {
        started_at,
        finished_at: Instant::now(),
        times: sample.cpu_times,
        result: result.clone(),
    });
    result
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::mem::size_of;
    use windows::Win32::{
        Foundation::{CloseHandle, ERROR_NO_MORE_FILES, FILETIME, HANDLE},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            ProcessStatus::{
                K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX, PROCESS_MEMORY_COUNTERS_EX2,
            },
            SystemInformation::GetSystemTimePreciseAsFileTime,
            Threading::{
                GetActiveProcessorCount, GetProcessTimes, OpenProcess, ALL_PROCESSOR_GROUPS,
                PROCESS_QUERY_LIMITED_INFORMATION,
            },
        },
    };

    struct Handle(HANDLE);

    impl Drop for Handle {
        fn drop(&mut self) {
            let _ = unsafe { CloseHandle(self.0) };
        }
    }

    fn ticks(time: FILETIME) -> u64 {
        (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime)
    }

    fn process_times(handle: &Handle) -> Option<(u64, u64)> {
        let (mut created, mut exited, mut kernel, mut user) = Default::default();
        unsafe { GetProcessTimes(handle.0, &mut created, &mut exited, &mut kernel, &mut user) }
            .ok()?;
        Some((
            ticks(created),
            (ticks(kernel) + ticks(user)).saturating_mul(100),
        ))
    }

    fn memory(handle: &Handle) -> Option<(u64, bool)> {
        let mut resident = PROCESS_MEMORY_COUNTERS_EX2::default();
        let size = size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32;
        if unsafe {
            K32GetProcessMemoryInfo(
                handle.0,
                (&mut resident as *mut PROCESS_MEMORY_COUNTERS_EX2).cast(),
                size,
            )
        }
        .as_bool()
        {
            return Some((resident.PrivateWorkingSetSize as u64, true));
        }
        // Private commit on older Windows avoids counting shared resident pages twice.
        let mut commit = PROCESS_MEMORY_COUNTERS_EX::default();
        let size = size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
        unsafe {
            K32GetProcessMemoryInfo(
                handle.0,
                (&mut commit as *mut PROCESS_MEMORY_COUNTERS_EX).cast(),
                size,
            )
        }
        .as_bool()
        .then_some((commit.PrivateUsage as u64, false))
    }

    pub(super) fn sample(root: u32) -> Sample {
        // Opening a PID after the snapshot must never attach a newer process to an old entry.
        let cutoff = ticks(unsafe { GetSystemTimePreciseAsFileTime() });
        let Ok(snapshot) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }).map(Handle)
        else {
            return Sample::default();
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut next = unsafe { Process32FirstW(snapshot.0, &mut entry) };
        let mut processes = HashMap::new();
        let mut handles = HashMap::new();
        while next.is_ok() {
            let pid = entry.th32ProcessID;
            let mut process = Process {
                parent: entry.th32ParentProcessID,
                started: None,
                cpu_ns: None,
            };
            if let Ok(handle) =
                (unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }).map(Handle)
            {
                if let Some((created, cpu)) =
                    process_times(&handle).filter(|&(created, _)| created <= cutoff)
                {
                    process.started = Some(created);
                    process.cpu_ns = Some(cpu);
                    handles.insert(pid, handle);
                }
            }
            processes.insert(pid, process);
            next = unsafe { Process32NextW(snapshot.0, &mut entry) };
        }
        let enumerated = next.is_err_and(|e| e.code() == ERROR_NO_MORE_FILES.to_hresult());
        let cores = unsafe { GetActiveProcessorCount(ALL_PROCESSOR_GROUPS) };
        collect(
            root,
            &processes,
            |pid, _| memory(handles.get(&pid)?),
            cores,
            enumerated,
        )
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::*;
    use std::{
        ffi::{c_int, c_long},
        fs, io,
        path::Path,
    };

    const SC_CLK_TCK: c_int = 2;

    unsafe extern "C" {
        fn sysconf(name: c_int) -> c_long;
    }

    fn stat(data: &[u8], rate: u64) -> Option<Process> {
        // A process name may contain spaces, parentheses or invalid UTF-8.
        let end = data.iter().rposition(|&byte| byte == b')')?;
        let mut fields = std::str::from_utf8(&data[end + 1..])
            .ok()?
            .split_ascii_whitespace();
        let parent = fields.nth(1)?.parse().ok()?;
        let user = fields.nth(9)?.parse::<u64>().ok()?;
        let kernel = fields.next()?.parse::<u64>().ok()?;
        let started = fields.nth(6)?.parse().ok()?;
        let cpu_ns = if rate == 0 {
            None
        } else {
            u64::try_from(
                (u128::from(user) + u128::from(kernel)) * 1_000_000_000 / u128::from(rate),
            )
            .ok()
        };
        Some(Process {
            parent,
            started: Some(started),
            cpu_ns,
        })
    }

    fn kb_field(data: &str, key: &str) -> Option<u64> {
        data.lines().find_map(|line| {
            line.strip_prefix(key)?
                .split_ascii_whitespace()
                .next()?
                .parse::<u64>()
                .ok()?
                .checked_mul(1024)
        })
    }

    fn private_resident(data: &str) -> Option<u64> {
        let clean = kb_field(data, "Private_Clean:")?;
        let dirty = kb_field(data, "Private_Dirty:")?;
        Some(
            clean
                .saturating_add(dirty)
                .saturating_add(kb_field(data, "Private_Hugetlb:").unwrap_or(0)),
        )
    }

    fn memory(dir: &Path, pid: u32, started: u64, rate: u64) -> Option<(u64, bool)> {
        let dir = dir.join(pid.to_string());
        let bytes = fs::read_to_string(dir.join("smaps_rollup"))
            .ok()
            .and_then(|data| private_resident(&data))
            .map(|bytes| (bytes, true))
            .or_else(|| {
                // RSS can count the same shared pages in more than one process.
                let status = fs::read_to_string(dir.join("status")).ok()?;
                Some((kb_field(&status, "VmRSS:")?, false))
            })?;
        let current = stat(&fs::read(dir.join("stat")).ok()?, rate)?;
        (current.started == Some(started)).then_some(bytes)
    }

    pub(super) fn sample(root: u32) -> Sample {
        let proc = Path::new("/proc");
        let Ok(entries) = fs::read_dir(proc) else {
            return Sample::default();
        };
        let rate = u64::try_from(unsafe { sysconf(SC_CLK_TCK) }).unwrap_or(0);
        let cores = fs::read_to_string(proc.join("stat")).map_or(0, |data| {
            data.lines()
                .skip(1)
                .take_while(|line| {
                    line.strip_prefix("cpu")
                        .is_some_and(|rest| rest.as_bytes().first().is_some_and(u8::is_ascii_digit))
                })
                .count() as u32
        });
        let mut enumerated = true;
        let mut processes = HashMap::new();
        for entry in entries {
            let Ok(entry) = entry else {
                enumerated = false;
                continue;
            };
            let Some(pid) = entry
                .file_name()
                .to_str()
                .and_then(|name| name.parse().ok())
            else {
                continue;
            };
            match fs::read(entry.path().join("stat")) {
                Ok(data) => {
                    if let Some(process) = stat(&data, rate) {
                        processes.insert(pid, process);
                    } else {
                        enumerated = false;
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(_) => enumerated = false,
            }
        }
        collect(
            root,
            &processes,
            |pid, started| memory(proc, pid, started, rate),
            cores,
            enumerated,
        )
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::process::{Command, Stdio};

    fn elapsed(text: &str) -> Option<f64> {
        let (days, clock) = text.split_once('-').unwrap_or(("0", text));
        let mut seconds = 0.0;
        for part in clock.split(':') {
            seconds = seconds * 60.0 + part.parse::<f64>().ok()?;
        }
        let total = days.parse::<f64>().ok()? * 86_400.0 + seconds;
        (total.is_finite() && total >= 0.0).then_some(total)
    }

    fn parse(row: &str) -> Option<(u32, Process, Option<u64>)> {
        let mut fields = row.split_ascii_whitespace();
        let pid = fields.next()?.parse().ok()?;
        let parent = fields.next()?.parse().ok()?;
        let _weekday = fields.next()?;
        let name = fields.next()?;
        let month = [
            "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
        ]
        .iter()
        .position(|&month| month == name)? as u64;
        let day = fields.next()?.parse::<u64>().ok()?;
        let clock = elapsed(fields.next()?)? as u64;
        let year = fields.next()?.parse::<u64>().ok()?;
        // UTC makes the second-resolution date ordered across DST transitions.
        let started = ((year * 12 + month) * 31 + day) * 86_400 + clock;
        let cpu_ns = elapsed(fields.next()?).map(|seconds| (seconds * 1e9).round() as u64);
        let rss = fields
            .next()
            .and_then(|kb| kb.parse::<u64>().ok())
            .and_then(|kb| kb.checked_mul(1024));
        Some((
            pid,
            Process {
                parent,
                started: Some(started),
                cpu_ns,
            },
            rss,
        ))
    }

    pub(super) fn sample(root: u32) -> Sample {
        let Ok(ps) = Command::new("/bin/ps")
            .args(["-ax", "-o", "pid=,ppid=,lstart=,time=,rss="])
            .env("LC_ALL", "C")
            .env("TZ", "UTC0")
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
        else {
            return Sample::default();
        };
        let sampler_pid = ps.id();
        let Ok(output) = ps.wait_with_output() else {
            return Sample::default();
        };
        if !output.status.success() {
            return Sample::default();
        }
        let mut processes = HashMap::new();
        let mut memory = HashMap::new();
        for (pid, process, rss) in String::from_utf8_lossy(&output.stdout)
            .lines()
            .filter_map(parse)
        {
            if pid != sampler_pid {
                processes.insert(pid, process);
                memory.insert(pid, rss);
            }
        }
        let cores = std::thread::available_parallelism().map_or(0, |count| count.get() as u32);
        // WKWebView services are brokered by macOS, and ps RSS includes shared pages.
        collect(
            root,
            &processes,
            |pid, _| Some((memory.get(&pid).copied().flatten()?, false)),
            cores,
            false,
        )
    }
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
mod platform {
    pub(super) fn sample(_: u32) -> super::Sample {
        super::Sample::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process(parent: u32, started: Option<u64>) -> Process {
        Process {
            parent,
            started,
            cpu_ns: Some(0),
        }
    }

    #[test]
    fn includes_all_generations_and_excludes_reused_parent_pids() {
        let processes = HashMap::from([
            (1, process(0, Some(10))),
            (2, process(1, Some(20))),
            (3, process(2, Some(30))),
            (4, process(3, Some(40))),
            (5, process(2, Some(15))),
            (6, process(5, Some(25))),
            (7, process(0, Some(50))),
        ]);
        assert_eq!(
            descendants(1, &processes),
            (HashSet::from([1, 2, 3, 4]), true)
        );
    }

    #[test]
    fn cycles_and_unknown_creation_times_leave_a_partial_tree() {
        let processes = HashMap::from([
            (1, process(2, Some(10))),
            (2, process(1, Some(10))),
            (3, process(2, None)),
            (4, process(3, Some(12))),
        ]);
        assert_eq!(descendants(1, &processes), (HashSet::from([1, 2]), false));
        assert_eq!(descendants(8, &processes), (HashSet::new(), false));
    }

    #[test]
    fn cpu_uses_only_matching_identities_and_machine_capacity() {
        let before = HashMap::from([
            ((1, 10), Some(500_000_000)),
            ((2, 20), Some(900)),
            ((3, 30), Some(800)),
            ((4, 40), Some(0)),
        ]);
        let after = HashMap::from([
            ((1, 10), Some(1_500_000_000)),
            ((2, 50), Some(900_000_000)),
            ((4, 40), Some(1_000_000_000)),
            ((5, 60), Some(900_000_000)),
        ]);
        assert_eq!(
            cpu_percentage(&before, &after, Duration::from_secs(2), 4),
            (Some(25.0), true)
        );
    }

    #[test]
    fn cpu_handles_missing_counters_and_never_goes_negative() {
        let before = HashMap::from([((1, 10), Some(200)), ((2, 20), None)]);
        let after = HashMap::from([((1, 10), Some(100)), ((2, 20), Some(200))]);
        let elapsed = Duration::from_secs(1);
        assert_eq!(
            cpu_percentage(&before, &after, elapsed, 1),
            (Some(0.0), false)
        );
        assert_eq!(
            cpu_percentage(&HashMap::new(), &after, elapsed, 1),
            (None, true)
        );
        assert_eq!(
            cpu_percentage(&before, &after, Duration::ZERO, 1),
            (None, false)
        );
    }

    #[test]
    fn fallback_memory_is_included_and_marked_incomplete() {
        let processes = HashMap::from([(1, process(0, Some(10))), (2, process(1, Some(20)))]);
        let sample = collect(1, &processes, |pid, _| Some((4096, pid == 1)), 2, true);
        assert_eq!(sample.cpu_times.len(), 2);
        assert_eq!(sample.memory, 8192);
        assert!(!sample.complete);
    }

    #[cfg(windows)]
    #[test]
    fn samples_a_live_windows_child() {
        use std::{
            os::windows::process::CommandExt,
            process::{Command, Stdio},
        };

        let mut child = Command::new("cmd.exe")
            .args(["/d", "/q"])
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let root = std::process::id();
        let pid = child.id();
        let sample = platform::sample(root);
        let _ = child.kill();
        let _ = child.wait();

        for expected in [root, pid] {
            assert!(sample
                .cpu_times
                .iter()
                .any(|(&(pid, _), cpu)| pid == expected && cpu.is_some()));
        }
        assert!(sample.memory > 0);
        assert!(sample.cores > 0);
    }
}
