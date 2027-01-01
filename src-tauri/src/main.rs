#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

mod resource_usage;
#[cfg(windows)]
mod webview_memory;
mod window_placement;

use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::OpenOptions,
    io::{self, BufRead, BufReader, Write},
    path::{Component, Path, PathBuf, Prefix},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc, Mutex, MutexGuard, PoisonError,
    },
    thread,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};

const GONE: &str = "服务已退出，请检查运行环境";
const ASSISTANT_MODULES: [&str; 3] = [
    "apps/projects/assistants-process.mjs",
    "apps/projects/assistants-acp.mjs",
    "apps/projects/assistants-http.mjs",
];

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Multiplexes concurrent requests over one line-delimited JSON stream.
/// Requests go out as {"id":n,"msg":...}. Replies carry the same id, in any order.
struct Link<W> {
    // Held only while writing one request, never while waiting for its reply.
    input: Mutex<Option<W>>,
    // None once the stream has ended. Dropping a sender wakes its waiting request.
    waiters: Mutex<Option<HashMap<u64, mpsc::Sender<Value>>>>,
    next: AtomicU64,
}

impl<W: Write> Link<W> {
    fn new(input: W) -> Self {
        Self {
            input: Mutex::new(Some(input)),
            waiters: Mutex::new(Some(HashMap::new())),
            next: AtomicU64::new(1),
        }
    }

    /// Blocks until the matching reply arrives or the service goes away.
    fn request(&self, msg: Value) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (reply, wait) = mpsc::channel();
        // Register first: the reply can arrive before the write call returns.
        lock(&self.waiters).as_mut().ok_or(GONE)?.insert(id, reply);
        if self.send(&json!({"id": id, "msg": msg})).is_err() {
            if let Some(waiters) = lock(&self.waiters).as_mut() {
                waiters.remove(&id);
            }
        }
        wait.recv().map_err(|_| GONE.to_string())
    }

    fn send(&self, msg: &Value) -> io::Result<()> {
        let line = format!("{msg}\n");
        let mut input = lock(&self.input);
        let result = match input.as_mut() {
            Some(out) => out.write_all(line.as_bytes()).and_then(|()| out.flush()),
            None => Err(io::ErrorKind::BrokenPipe.into()),
        };
        if result.is_err() {
            // A partial line would corrupt whatever is written next.
            *input = None;
        }
        result
    }

    /// Hands one reply to its waiter. Returns false if the line breaks the protocol.
    fn deliver(&self, line: &str) -> bool {
        let Ok(Value::Object(mut reply)) = serde_json::from_str(line) else {
            return false;
        };
        let Some(id) = reply.remove("id").and_then(|id| id.as_u64()) else {
            return false;
        };
        let waiter = lock(&self.waiters).as_mut().and_then(|w| w.remove(&id));
        if let Some(waiter) = waiter {
            let _ = waiter.send(Value::Object(reply));
        }
        true
    }

    /// Runs on the reader thread until the stream ends, fails or breaks the protocol.
    fn read(&self, out: impl BufRead) {
        for line in out.lines() {
            if !line.is_ok_and(|line| self.deliver(&line)) {
                break;
            }
        }
        self.close();
    }

    /// Fails pending and later requests, then closes stdin so that Node can finish.
    fn close(&self) {
        drop(lock(&self.waiters).take());
        drop(lock(&self.input).take());
    }
}

type Service = Link<ChildStdin>;

// Keep shutdown independent of a pending request on the stdio stream.
struct Worker(Mutex<Child>);
impl Worker {
    /// Gives Node a short chance to exit after its input is closed so that the
    /// database closes cleanly, then stops it together with any child processes
    /// it started (the local assistant CLIs must not outlive the window).
    fn stop(&self) {
        if let Ok(mut child) = self.0.lock() {
            let pid = child.id();
            let deadline = std::time::Instant::now() + std::time::Duration::from_millis(1000);
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => return,
                    Ok(None) if std::time::Instant::now() < deadline => {
                        thread::sleep(std::time::Duration::from_millis(15));
                    }
                    _ => break,
                }
            }
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                let pid = pid.to_string();
                let _ = Command::new("taskkill")
                    .args(["/PID", &pid, "/T", "/F"])
                    .creation_flags(0x08000000)
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
            #[cfg(unix)]
            {
                // Node runs as its own process group leader, so its children can be stopped too.
                let _ = Command::new("kill")
                    .args(["-s", "KILL", "--", &format!("-{pid}")])
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Tauri canonicalizes the resource directory, which on Windows gives a \\?\C:\ path.
/// Node cannot resolve an entry script through that prefix and exits at startup.
fn node_path(path: &Path) -> PathBuf {
    let mut parts = path.components();
    if let Some(Component::Prefix(prefix)) = parts.next() {
        if let Prefix::VerbatimDisk(disk) = prefix.kind() {
            return PathBuf::from(format!("{}:", disk as char)).join(parts.as_path());
        }
    }
    path.to_path_buf()
}

impl Service {
    fn start(root: &Path) -> io::Result<(Arc<Self>, Worker)> {
        let root = &node_path(root);
        for name in ASSISTANT_MODULES {
            if !root.join(name).is_file() {
                return Err(io::Error::new(io::ErrorKind::NotFound, format!("Missing backend resource: {name}")));
            }
        }
        let mut cmd = Command::new(root.join(if cfg!(windows) {
            "runtime/node.exe"
        } else {
            "runtime/node"
        }));
        cmd.arg(root.join("apps/projects/service.mjs"))
            .current_dir(root)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("NODE_REPL_EXTERNAL_MODULE");
        // A copied debug bundle can still start after the original repository was moved.
        #[cfg(debug_assertions)]
        if let Some(repo) = Path::new(env!("CARGO_MANIFEST_DIR")).parent() {
            if repo.join("src-tauri/Cargo.toml").is_file() {
                cmd.arg(repo);
            }
        }
        // Marks the desktop host: only then does the service check for updates.
        cmd.arg("--desktop");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        if smoke_test() {
            let folder = smoke_folder();
            cmd.env("LOCALAPPDATA", &folder)
                .env("HOME", &folder)
                .env("USERPROFILE", &folder)
                .env("XDG_DATA_HOME", &folder);
        }
        let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
        let out = BufReader::new(child.stdout.take().expect("piped stdout"));
        let input = child.stdin.take().expect("piped stdin");
        // From here on, an early return drops the worker and stops Node.
        let worker = Worker(Mutex::new(child));
        let service = Arc::new(Self::new(input));
        let reader = service.clone();
        thread::Builder::new()
            .name("service-replies".into())
            .spawn(move || reader.read(out))?;
        Ok((service, worker))
    }
}

type Shared = Arc<Service>;

#[tauri::command]
async fn call(msg: Value, state: tauri::State<'_, Shared>) -> Result<Value, String> {
    let service = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.request(msg))
        .await
        .map_err(|e| e.to_string())?
}

// Writes a new file without overwriting existing downloads; the stem must already be validated.
fn write_unique(dir: &Path, filename: &str, content: &[u8]) -> Result<PathBuf, String> {
    let (stem, ext) = filename.rsplit_once('.').ok_or("缺少文件扩展名")?;
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    for i in 0..1000 {
        let path = if i == 0 {
            dir.join(filename)
        } else {
            dir.join(format!("{stem} ({i}).{ext}"))
        };
        let mut file = match opts.open(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("无法在下载目录创建文件：{e}")),
        };
        file.write_all(content)
            .and_then(|()| file.sync_all())
            .map_err(|e| format!("写入未完成：{} ({e})", path.display()))?;
        return Ok(path);
    }
    Err("下载目录中的同名文件过多".into())
}

// The renderer only supplies a numeric conversation ID and format, never a path.
fn write_export(dir: &Path, filename: &str, content: &[u8]) -> Result<PathBuf, String> {
    let (stem, ext) = filename.rsplit_once('.').ok_or("缺少文件扩展名")?;
    let id = stem.strip_prefix("Pharness-").ok_or("无效的导出文件名")?;
    if !matches!(ext, "md" | "json")
        || id.is_empty()
        || id.len() > 20
        || !id.bytes().all(|b| b.is_ascii_digit())
    {
        return Err("无效的对话编号或文件格式".into());
    }
    write_unique(dir, filename, content)
}

// Backup exports use Pharness-backup-YYYYMMDD-HHMMSS.json; the renderer never supplies a path.
fn write_backup(dir: &Path, filename: &str, content: &[u8]) -> Result<PathBuf, String> {
    let (stem, ext) = filename.rsplit_once('.').ok_or("缺少文件扩展名")?;
    let stamp = stem.strip_prefix("Pharness-backup-").ok_or("无效的导出文件名")?;
    if ext != "json"
        || stamp.len() != 15
        || stamp.as_bytes()[8] != b'-'
        || !stamp
            .bytes()
            .enumerate()
            .all(|(i, b)| i == 8 || b.is_ascii_digit())
    {
        return Err("无效的导出文件名".into());
    }
    write_unique(dir, filename, content)
}

#[tauri::command]
async fn export_chat(
    app: tauri::AppHandle,
    filename: String,
    content: String,
) -> Result<String, String> {
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        write_export(&dir, &filename, content.as_bytes()).map(|path| path.display().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn export_backup(
    app: tauri::AppHandle,
    filename: String,
    content: String,
) -> Result<String, String> {
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        write_backup(&dir, &filename, content.as_bytes()).map(|path| path.display().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Reads `{"result":{"install":{"program":..,"args":[..]}}}` from the service's
/// `updateExit` reply. Anything else, including an empty or partial plan, means
/// there is nothing to install.
fn install_command(reply: &Value) -> Option<(String, Vec<String>)> {
    let install = reply.get("result")?.get("install")?.as_object()?;
    let usable = |s: &str| !s.is_empty() && !s.contains('\0');
    let program = install.get("program")?.as_str().filter(|s| usable(s))?;
    let args = install.get("args")?.as_array()?;
    if args.is_empty() {
        return None;
    }
    let args = args
        .iter()
        .map(|a| a.as_str().filter(|s| usable(s)).map(str::to_owned))
        .collect::<Option<Vec<_>>>()?;
    Some((program.to_owned(), args))
}

/// The `.app` bundle that contains `exe`, e.g. `/Applications/Pharness.app`.
fn bundle_of(exe: &Path) -> Option<PathBuf> {
    exe.ancestors()
        .filter(|p| p.extension().is_some_and(|e| e == "app"))
        .last()
        .map(Path::to_path_buf)
}

fn app_bundle() -> Option<String> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let exe = std::env::current_exe().ok()?;
    bundle_of(&exe).and_then(|p| p.to_str().map(str::to_owned))
}

/// Starts the update helper so that it outlives this process and its console.
fn launch_detached(program: &str, args: &[String]) -> io::Result<()> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP. Not DETACHED_PROCESS: Windows PowerShell
        // started without any console exits at once with code 0 and never runs the script.
        cmd.creation_flags(0x08000000 | 0x00000200);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    cmd.spawn().map(drop)
}

/// Asks the service for a staged update and starts its installer helper. Bounded in
/// time and silent on every failure: quitting must never depend on the updater.
fn start_pending_update(service: &Shared, relaunch: bool) {
    let (done, wait) = mpsc::channel();
    let link = service.clone();
    let exe = std::env::current_exe().ok();
    let msg = json!({
        "op": "updateExit",
        "appBundle": app_bundle(),
        "exe": exe.as_deref().and_then(Path::to_str),
        "relaunch": relaunch
    });
    if thread::Builder::new()
        .name("update-exit".into())
        .spawn(move || {
            let _ = done.send(link.request(msg));
        })
        .is_err()
    {
        return;
    }
    // A request still waiting is released when the service is closed right after.
    if let Ok(Ok(reply)) = wait.recv_timeout(std::time::Duration::from_secs(3)) {
        if let Some((program, args)) = install_command(&reply) {
            let _ = launch_detached(&program, &args);
        }
    }
}

/// The standard Windows folder dialog: address bar, favourites and "New folder".
/// It is owned by the main window, so it cannot end up hidden behind it, and it runs
/// on its own thread, so the window keeps painting while the dialog is open.
#[cfg(windows)]
fn folder_dialog(owner: isize, start: &str) -> Result<Option<String>, String> {
    use windows::{
        core::HSTRING,
        Win32::{
            Foundation::{ERROR_CANCELLED, HWND},
            System::Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize,
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
            },
            UI::Shell::{
                FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
                FOS_FORCEFILESYSTEM, FOS_NOCHANGEDIR, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS,
                SIGDN_FILESYSPATH,
            },
        },
    };
    unsafe fn show(owner: isize, start: &str) -> windows::core::Result<Option<String>> {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        dialog.SetOptions(
            dialog.GetOptions()?
                | FOS_PICKFOLDERS
                | FOS_FORCEFILESYSTEM
                | FOS_PATHMUSTEXIST
                | FOS_NOCHANGEDIR,
        )?;
        if !start.is_empty() {
            let item: windows::core::Result<IShellItem> =
                SHCreateItemFromParsingName(&HSTRING::from(start), None);
            if let Ok(item) = item {
                let _ = dialog.SetFolder(&item);
            }
        }
        if let Err(e) = dialog.Show(Some(HWND(owner as *mut _))) {
            return if e.code() == ERROR_CANCELLED.to_hresult() {
                Ok(None)
            } else {
                Err(e)
            };
        }
        let name = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let path = name.to_string();
        CoTaskMemFree(Some(name.0 as *const _));
        Ok(Some(path?))
    }
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
            .ok()
            .map_err(|e| e.to_string())?;
        let result = show(owner, start).map_err(|e| e.to_string());
        CoUninitialize();
        result
    }
}

/// Returns None when the user cancels. Other platforms keep using the service's picker.
#[tauri::command]
async fn pick_folder(
    window: tauri::WebviewWindow,
    start: String,
) -> Result<Option<String>, String> {
    #[cfg(windows)]
    {
        let owner = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        let (done, wait) = mpsc::channel();
        thread::spawn(move || {
            let _ = done.send(folder_dialog(owner, &start));
        });
        tauri::async_runtime::spawn_blocking(move || {
            wait.recv().unwrap_or_else(|e| Err(e.to_string()))
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, start);
        Err("unsupported".into())
    }
}

/// Set when the user chose "update and reopen": the helper opens the app again afterwards.
/// An ordinary quit still installs a waiting update, but leaves the app closed.
#[derive(Default)]
struct Relaunch(AtomicBool);

#[tauri::command]
fn quit_app(app: tauri::AppHandle, relaunch: Option<bool>) {
    if let Some(state) = app.try_state::<Relaunch>() {
        state.0.store(relaunch.unwrap_or(false), Ordering::Relaxed);
    }
    app.exit(0);
}

/// Window close behavior: hide to the system tray and keep running (default) or exit the app.
struct CloseBehavior(AtomicBool);

fn parse_close_action(action: &str) -> Result<bool, String> {
    match action {
        "minimize" => Ok(true),
        "quit" => Ok(false),
        _ => Err("无效的关闭行为".into()),
    }
}

#[tauri::command]
fn set_close_action(state: tauri::State<CloseBehavior>, action: String) -> Result<(), String> {
    let minimize = parse_close_action(&action)?;
    state.0.store(minimize, Ordering::Relaxed);
    Ok(())
}

/// The tray menu entries. Present only when the tray icon exists; without it, closing falls back to
/// minimizing so the window can never become unreachable.
struct Tray {
    open: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

/// The page owns the language setting, so it sends the localized labels.
#[tauri::command]
fn set_tray_labels(app: tauri::AppHandle, open: String, quit: String) -> Result<(), String> {
    let ok = |s: &str| !s.trim().is_empty() && s.chars().count() <= 40 && !s.contains(['\n', '&']);
    if !ok(&open) || !ok(&quit) {
        return Err("invalid label".into());
    }
    if let Some(tray) = app.try_state::<Tray>() {
        tray.open.set_text(open).map_err(|e| e.to_string())?;
        tray.quit.set_text(quit).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        #[cfg(windows)]
        webview_memory::sync(&w);
        let _ = w.set_focus();
    }
}

fn build_tray(app: &tauri::App) -> tauri::Result<Tray> {
    let open = MenuItem::with_id(app, "open", "Open Pharness", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut tray = TrayIconBuilder::with_id("main")
        .tooltip("Pharness")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(Tray { open, quit })
}

fn smoke_test() -> bool {
    cfg!(debug_assertions)
        && std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--smoke-test"))
}

fn smoke_folder() -> PathBuf {
    std::env::temp_dir().join(format!("pharness-smoke-{}", std::process::id()))
}

fn main() {
    if smoke_test() {
        let folder = smoke_folder();
        std::fs::create_dir(&folder).expect("temporary database directory");
        let root = std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf();
        let (service, worker) = Service::start(&root).expect("start project service");
        let projects = service.request(serde_json::json!({"op":"state"})).unwrap();
        let kb = service
            .request(serde_json::json!({"op":"kbState"}))
            .unwrap();
        let mem = service
            .request(serde_json::json!({"op":"memoryState"}))
            .unwrap();
        worker.stop();
        assert!(projects["result"]["projects"].is_array());
        assert!(kb["result"]["items"].is_array());
        assert!(mem["result"]["connected"].is_boolean());
        return;
    }
    let context = tauri::generate_context!();
    let mut builder = tauri::Builder::default()
        .manage(CloseBehavior(AtomicBool::new(true)))
        .manage(Relaunch::default())
        .manage(resource_usage::Sampler::default());
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            // Starting it again brings the running window back, also when it is hidden in the tray.
            show_main(app);
        }));
    }
    let app = builder
        .on_window_event(|window, event| {
            if window.label() == "main" {
                let app = window.app_handle();
                if let Some(main) = app.get_webview_window("main") {
                    #[cfg(windows)]
                    if matches!(
                        event,
                        tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Focused(true)
                    ) {
                        webview_memory::sync(&main);
                    }
                    if let Some(state) = app.try_state::<window_placement::WindowState>() {
                        match event {
                            tauri::WindowEvent::CloseRequested { .. } => state.save(Some(&main)),
                            tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                                state.observe(&main);
                            }
                            _ => {}
                        }
                    }
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let keep = window
                    .app_handle()
                    .try_state::<CloseBehavior>()
                    .map(|state| state.0.load(Ordering::Relaxed))
                    .unwrap_or(true);
                if keep {
                    api.prevent_close();
                    let tray = window.app_handle().try_state::<Tray>().is_some();
                    if !tray || window.hide().is_err() {
                        let _ = window.minimize();
                    }
                    #[cfg(windows)]
                    if let Some(main) = window.app_handle().get_webview_window(window.label()) {
                        webview_memory::sync(&main);
                    }
                }
            }
        })
        .setup(|app| {
            let root = app.path().resource_dir()?;
            let (service, worker) = Service::start(&root)?;
            app.manage(worker);
            app.manage::<Shared>(service);
            if let Ok(tray) = build_tray(app) {
                app.manage(tray);
            }
            if let Some(window) = app.get_webview_window("main") {
                app.manage(window_placement::WindowState::restore(app.handle(), &window));
                window.show()?;
                #[cfg(windows)]
                webview_memory::sync(&window);
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            call,
            export_chat,
            export_backup,
            set_close_action,
            set_tray_labels,
            pick_folder,
            resource_usage::resource_usage,
            quit_app
        ])
        .build(context)
        .expect("Pharness failed to start");
    app.run(|app, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            show_main(app);
        }
        if let tauri::RunEvent::ExitRequested { .. } = event {
            if let Some(state) = app.try_state::<window_placement::WindowState>() {
                state.save(app.get_webview_window("main").as_ref());
            }
        }
        if let tauri::RunEvent::Exit = event {
            // Close Node's input first so it can finish what it is doing and close
            // the database, then stop the process tree if it is still running.
            if let Some(service) = app.try_state::<Shared>() {
                let relaunch = app
                    .try_state::<Relaunch>()
                    .is_some_and(|state| state.0.load(Ordering::Relaxed));
                start_pending_update(service.inner(), relaunch);
                service.close();
            }
            if let Some(worker) = app.try_state::<Worker>() {
                worker.stop();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    type Requests = io::Lines<BufReader<io::PipeReader>>;

    /// A link wired to in-memory pipes, plus the service's ends of both.
    fn link() -> (Arc<Link<io::PipeWriter>>, Requests, io::PipeWriter) {
        let (requests, input) = io::pipe().unwrap();
        let (out, replies) = io::pipe().unwrap();
        let link = Arc::new(Link::new(input));
        let reader = link.clone();
        thread::spawn(move || reader.read(BufReader::new(out)));
        (link, BufReader::new(requests).lines(), replies)
    }

    fn ask(
        link: &Arc<Link<io::PipeWriter>>,
        op: &str,
    ) -> thread::JoinHandle<Result<Value, String>> {
        let (link, msg) = (link.clone(), json!({ "op": op }));
        thread::spawn(move || link.request(msg))
    }

    fn next(requests: &mut Requests) -> Value {
        serde_json::from_str(&requests.next().unwrap().unwrap()).unwrap()
    }

    #[test]
    fn slow_request_does_not_block_others() {
        let (link, mut requests, mut replies) = link();
        let slow = ask(&link, "pick");
        let first = next(&mut requests);
        assert_eq!(first["msg"]["op"], "pick");
        for i in 0..20 {
            let quick = ask(&link, "state");
            let sent = next(&mut requests);
            assert_ne!(sent["id"], first["id"]);
            writeln!(replies, "{}", json!({"id": sent["id"], "result": i})).unwrap();
            // The id stays inside the host. The renderer sees the same shape as before.
            assert_eq!(quick.join().unwrap().unwrap(), json!({ "result": i }));
        }
        assert!(!slow.is_finished());
        writeln!(replies, "{}", json!({"id": first["id"], "error": "已取消"})).unwrap();
        assert_eq!(slow.join().unwrap().unwrap(), json!({"error": "已取消"}));
        assert!(lock(&link.waiters).as_ref().unwrap().is_empty());
    }

    #[test]
    fn lost_service_fails_pending_and_later_requests() {
        // An empty string stands for a clean end of the stream.
        for ending in ["", "not json\n", "{\"result\":1}\n", "[1]\n"] {
            let (link, mut requests, mut replies) = link();
            let pending = [ask(&link, "pick"), ask(&link, "agents")];
            for _ in &pending {
                next(&mut requests);
            }
            replies.write_all(ending.as_bytes()).unwrap();
            if ending.is_empty() {
                drop(replies);
            }
            for request in pending {
                assert_eq!(request.join().unwrap(), Err(GONE.to_string()));
            }
            assert_eq!(link.request(json!({"op": "state"})), Err(GONE.to_string()));
            // Closing stdin is what lets a surviving Node process exit.
            assert!(requests.next().is_none());
        }
    }

    #[test]
    fn failed_write_does_not_wait_for_a_reply() {
        let (link, requests, _replies) = link();
        drop(requests);
        for _ in 0..2 {
            assert_eq!(link.request(json!({"op": "state"})), Err(GONE.to_string()));
        }
        assert!(lock(&link.waiters).as_ref().unwrap().is_empty());
    }

    #[test]
    fn unknown_reply_id_is_ignored() {
        let (link, mut requests, mut replies) = link();
        let request = ask(&link, "state");
        let id = next(&mut requests)["id"].clone();
        writeln!(replies, "{}", json!({"id": 999, "result": "stray"})).unwrap();
        writeln!(replies, "{}", json!({"id": id, "result": null})).unwrap();
        assert_eq!(request.join().unwrap().unwrap(), json!({ "result": null }));
    }

    #[cfg(windows)]
    #[test]
    fn node_gets_plain_drive_paths() {
        for (path, expected) in [
            (r"\\?\C:\Program Files\Pharness", r"C:\Program Files\Pharness"),
            (r"D:\应用\Pharness", r"D:\应用\Pharness"),
            (r"\\?\UNC\server\share", r"\\?\UNC\server\share"),
        ] {
            assert_eq!(node_path(Path::new(path)).as_os_str(), expected);
        }
    }

    #[test]
    fn embedded_frontend() {
        let ctx: tauri::Context<tauri::Wry> = tauri::generate_context!();
        assert!(ctx.config().build.dev_url.is_none());
        for name in [
            "index.html",
            "style.css",
            "app.js",
            "knowledge.js",
            "i18n.js",
            "backend-en.js",
            "avatars/bot-1.svg",
            "avatars/bot-2.svg",
            "avatars/bot-3.svg",
            "avatars/bot-4.svg",
            "avatars/bot-5.svg",
            "avatars/bot-6.svg",
        ] {
            assert!(
                ctx.assets()
                    .get(&name.into())
                    .is_some_and(|data| !data.is_empty()),
                "missing {name}"
            );
        }
    }

    #[test]
    fn install_command_accepts_only_a_complete_plan() {
        let plan = json!({"result": {"install": {
            "version": "0.2.0",
            "program": "/bin/sh",
            "args": ["/data/updates/0.2.0/apply-update.sh", "42", "/Applications/Pharness.app"]
        }}});
        assert_eq!(
            install_command(&plan),
            Some((
                "/bin/sh".to_string(),
                vec![
                    "/data/updates/0.2.0/apply-update.sh".to_string(),
                    "42".to_string(),
                    "/Applications/Pharness.app".to_string()
                ]
            ))
        );
        let windows = json!({"result": {"install": {"program": "powershell.exe",
            "args": ["-NoProfile", "-File", "C:\\Users\\a b\\apply-update.ps1", "-AppPid", "7"]}}});
        assert_eq!(install_command(&windows).unwrap().1.len(), 5);
        for bad in [
            json!(null),
            json!({"error": "failed"}),
            json!({"result": null}),
            json!({"result": {"install": null}}),
            json!({"result": {"install": "powershell.exe"}}),
            json!({"result": {"install": {"args": ["x"]}}}),
            json!({"result": {"install": {"program": "", "args": ["x"]}}}),
            json!({"result": {"install": {"program": 3, "args": ["x"]}}}),
            json!({"result": {"install": {"program": "sh"}}}),
            json!({"result": {"install": {"program": "sh", "args": []}}}),
            json!({"result": {"install": {"program": "sh", "args": "x"}}}),
            json!({"result": {"install": {"program": "sh", "args": ["x", 1]}}}),
            json!({"result": {"install": {"program": "sh", "args": ["x", ""]}}}),
            json!({"result": {"install": {"program": "sh", "args": ["x\u{0000}y"]}}}),
            json!({"result": {"install": {"program": "s\u{0000}h", "args": ["x"]}}}),
        ] {
            assert_eq!(install_command(&bad), None, "{bad}");
        }
    }

    /// The update helper is a PowerShell script; it must really run with the flags used here.
    #[cfg(windows)]
    #[test]
    fn detached_powershell_script_runs() {
        let dir = std::env::temp_dir().join(format!("pharness-detached {}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (script, mark) = (dir.join("helper.ps1"), dir.join("ran.txt"));
        std::fs::write(
            &script,
            "param([int]$AppPid)\r\n[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'ran.txt'), \"$AppPid\")\r\n",
        )
        .unwrap();
        let args = [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            script.to_str().unwrap(),
            "-AppPid",
            "4321",
        ]
        .map(str::to_owned);
        launch_detached("powershell.exe", &args).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
        let mut text = String::new();
        while text != "4321" && std::time::Instant::now() < deadline {
            thread::sleep(std::time::Duration::from_millis(100));
            text = std::fs::read_to_string(&mark).unwrap_or_default();
        }
        assert_eq!(text, "4321");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn finds_the_outermost_app_bundle() {
        assert_eq!(
            bundle_of(Path::new("/Applications/Pharness.app/Contents/MacOS/pharness")),
            Some(PathBuf::from("/Applications/Pharness.app"))
        );
        assert_eq!(
            bundle_of(Path::new("/A/Outer.app/Contents/Inner.app/Contents/MacOS/x")),
            Some(PathBuf::from("/A/Outer.app"))
        );
        assert_eq!(bundle_of(Path::new("/usr/bin/pharness")), None);
    }

    #[test]
    fn non_destructive_exports() {
        let dir = std::env::temp_dir().join(format!("pharness-export-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        for bad in [
            "../Pharness-1.md",
            "Pharness-1.exe",
            "Pharness-1:foo.json",
            "Pharness-../1.md",
            "Pharness-.md",
        ] {
            assert!(write_export(&dir, bad, b"x").is_err());
        }
        let first = write_export(&dir, "Pharness-4.md", "保留".as_bytes()).unwrap();
        let other = write_export(&dir, "Pharness-4.md", b"new").unwrap();
        let json = write_export(&dir, "Pharness-4.json", b"{}").unwrap();
        assert_ne!(first, other);
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "保留");
        for name in [first, other, json] {
            std::fs::remove_file(name).unwrap();
        }
        for bad in [
            "../Pharness-backup-20261227-010203.json",
            "Pharness-backup-20261227-010203.txt",
            "Pharness-backup-2026122-010203.json",
            "Pharness-backup-20261227-010203:0.json",
            "Pharness-backup-abcdefgh-ijklmn.json",
            "Pharness-backup-20261227-010203.md",
        ] {
            assert!(write_backup(&dir, bad, b"x").is_err());
        }
        let b1 = write_backup(&dir, "Pharness-backup-20261227-010203.json", "{}".as_bytes()).unwrap();
        let b2 = write_backup(&dir, "Pharness-backup-20261227-010203.json", b"{}").unwrap();
        assert_ne!(b1, b2);
        assert!(b1.ends_with("Pharness-backup-20261227-010203.json"));
        for name in [b1, b2] {
            std::fs::remove_file(name).unwrap();
        }
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn close_action_defaults_to_keep_running_and_only_accepts_known_values() {
        assert!(parse_close_action("minimize").unwrap());
        assert!(!parse_close_action("quit").unwrap());
        for bad in ["", "hide", "minimize ", "QUIT", "exit"] {
            assert_eq!(parse_close_action(bad), Err("无效的关闭行为".into()));
        }
        let behavior = CloseBehavior(AtomicBool::new(true));
        assert!(behavior.0.load(Ordering::Relaxed));
    }
}
