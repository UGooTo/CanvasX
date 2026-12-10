use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use tauri::{AppHandle, Manager};

/// 启动诊断日志：只记路径与判定结果，不含任何凭据。
/// 优先写 %APPDATA%/CanvasX/desktop.log；失败则退回 exe 同目录。
fn dlog(msg: &str) {
    use std::io::Write;
    let mut targets: Vec<PathBuf> = Vec::new();
    if let Ok(base) = std::env::var("APPDATA") {
        targets.push(PathBuf::from(base).join("CanvasX").join("desktop.log"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            targets.push(dir.join("desktop.log"));
        }
    }
    for path in targets {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(mut f) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
        {
            let _ = writeln!(f, "{}", msg);
            return;
        }
    }
}

/// 定位 Python sidecar 运行时。
/// 顺序：exe 同目录（NSIS/安装后布局）→ Tauri 资源目录 → 源码树（开发态）。
fn locate_runtime(app: &AppHandle) -> (PathBuf, PathBuf) {
    dlog("[boot] locate_runtime entered");
    let py_name = if cfg!(windows) {
        "python/pythonw.exe"
    } else {
        "python/bin/python3"
    };

    let mut bases: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            bases.push(dir.to_path_buf());
        }
    }
    if let Ok(dir) = app.path().resource_dir() {
        bases.push(dir);
    }

    for base in &bases {
        let py = base.join("runtime").join(py_name);
        let script = base.join("runtime").join("sidecar").join("run.py");
        dlog(&format!(
            "candidate base={:?} py={} script={}",
            base,
            py.exists(),
            script.exists()
        ));
        if py.exists() && script.exists() {
            return (py, script);
        }
    }

    let cwd = std::env::current_dir().unwrap_or_default();
    dlog(&format!("fallback cwd={:?}", cwd));
    (cwd.join(py_name), cwd.join("apps/sidecar/run.py"))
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
    // 发布版没有控制台，panic / 启动错误必须落日志，否则用户只看到「双击没反应」。
    std::panic::set_hook(Box::new(|info| {
        dlog(&format!("[panic] {}", info));
    }));
    dlog("[boot] run() entered");
    let res = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            spawn_sidecar(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![open_external, sidecar_status])
        .run(tauri::generate_context!());
    if let Err(e) = res {
        dlog(&format!("[fatal] {}", e));
    }
}
