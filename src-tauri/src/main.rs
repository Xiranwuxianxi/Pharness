#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

use serde_json::Value;
use std::{
    fs::OpenOptions,
    io::{self, BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
};
use tauri::Manager;

struct Service {
    input: std::process::ChildStdin,
    out: BufReader<std::process::ChildStdout>,
}

// Keep shutdown independent of a pending request on the stdio stream.
struct Worker(Mutex<Child>);
impl Worker {
    fn stop(&self) {
        if let Ok(mut child) = self.0.lock() {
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

impl Service {
    fn start(root: &Path) -> io::Result<(Self, Worker)> {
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
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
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
        Ok((Self { input, out }, Worker(Mutex::new(child))))
    }

    fn request(&mut self, msg: Value) -> Result<Value, String> {
        writeln!(self.input, "{}", msg).map_err(|e| e.to_string())?;
        let mut line = String::new();
        if self.out.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            return Err("服务已退出，请检查运行环境".into());
        }
        serde_json::from_str(&line).map_err(|e| e.to_string())
    }
}

type Shared = Arc<Mutex<Service>>;

#[tauri::command]
async fn call(msg: Value, state: tauri::State<'_, Shared>) -> Result<Value, String> {
    let shared = state.inner().clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        shared
            .lock()
            .map_err(|_| "服务不可用".to_string())?
            .request(msg)
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(result)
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
        let (mut service, worker) = Service::start(&root).expect("start project service");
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
    let mut builder = tauri::Builder::default();
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }));
    }
    let app = builder
        .setup(|app| {
            let root = app.path().resource_dir()?;
            let (service, worker) = Service::start(&root)?;
            app.manage(worker);
            app.manage(Arc::new(Mutex::new(service)));

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![call, export_chat])
        .build(context)
        .expect("Pharness failed to start");
    app.run(|app, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(worker) = app.try_state::<Worker>() {
                worker.stop();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn embedded_frontend() {
        let ctx: tauri::Context<tauri::Wry> = tauri::generate_context!();
        assert!(ctx.config().build.dev_url.is_none());
        for name in ["index.html", "style.css", "app.js", "knowledge.js"] {
            assert!(
                ctx.assets()
                    .get(&name.into())
                    .is_some_and(|data| !data.is_empty()),
                "missing {name}"
            );
        }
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
        std::fs::remove_dir(dir).unwrap();
    }
}
