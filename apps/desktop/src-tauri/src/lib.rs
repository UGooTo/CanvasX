use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use tauri::{AppHandle, Manager};

/// 定位 Python sidecar 运行时。
/// 发布版：从打包资源目录 runtime/ 读取（由 scripts/build-* 预先准备）。
/// 开发版：回退到源码树 apps/sidecar/run.py + 便携 python。
fn locate_runtime(app: &AppHandle) -> (PathBuf, PathBuf) {
    if let Ok(dir) = app.path().resource_dir() {
        let py = if cfg!(windows) {
            dir.join("runtime/python/pythonw.exe")
        } else {
            dir.join("runtime/python/bin/python3")
        };
        let script = dir.join("runtime/sidecar/run.py");
        if py.exists() && script.exists() {
            return (py, script);
        }
    }
    let cwd = std::env::current_dir().unwrap_or_default();
    let py = if cfg!(windows) {
        cwd.join("python/pythonw.exe")
    } else {
        cwd.join("python/bin/python3")
    };
    (py, cwd.join("apps/sidecar/run.py"))
}

fn spawn_sidecar(app: &AppHandle) {
    let (py, script) = locate_runtime(app);
    if !py.exists() || !script.exists() {
        eprintln!("[CanvasX] sidecar runtime missing: {:?} / {:?}", py, script);
        return;
    }
    let workdir = script.parent().unwrap_or(&py).to_path_buf();
    let mut cmd = Command::new(&py);
    cmd.arg(&script)
        .current_dir(workdir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .env("CANVASX_SIDECAR_HOST", "127.0.0.1")
        .env("CANVASX_SIDECAR_PORT", "8787");

    // CREATE_NO_WINDOW：Windows 下连 pythonw 都不弹控制台
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    match cmd.spawn() {
        Ok(_) => eprintln!("[CanvasX] sidecar started"),
        Err(e) => eprintln!("[CanvasX] sidecar start failed: {}", e),
    }
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    open::that(url).map_err(|e| e.to_string())
}

#[tauri::command]
fn sidecar_status() -> bool {
    TcpStream::connect("127.0.0.1:8787").is_ok()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            spawn_sidecar(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![open_external, sidecar_status])
        .run(tauri::generate_context!())
        .expect("error while running CanvasX");
}
