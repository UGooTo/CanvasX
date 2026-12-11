use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Command, Stdio};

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
/// 顺序：exe 同目录（安装后布局）→ 源码树（tauri dev，向上找 3 层）。
/// 不再依赖 AppHandle：sidecar 必须在窗口创建**之前**拉起，
/// 否则 WebView2 一卡住，后端永远起不来，用户看到的就是「全都点不了」。
fn locate_runtime() -> (PathBuf, PathBuf) {
    let py_name = if cfg!(windows) {
        "python/pythonw.exe"
    } else {
        "python/bin/python3"
    };

    let mut bases: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            bases.push(dir.to_path_buf());
            // target/release → tauri dev / 源码树
            for up in [2usize, 3, 4] {
                let mut d = dir.to_path_buf();
                for _ in 0..up {
                    if let Some(p) = d.parent() {
                        d = p.to_path_buf();
                    }
                }
                bases.push(d);
            }
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        bases.push(cwd);
    }

    for base in &bases {
        // 打包布局
        let py = base.join("runtime").join(py_name);
        let script = base.join("runtime").join("sidecar").join("run.py");
        if py.exists() && script.exists() {
            dlog(&format!("[sidecar] packaged base={:?}", base));
            return (py, script);
        }
        // 开发布局：便携 python + 源码 sidecar
        let dpy = base.join(py_name);
        let dscript = base.join("apps").join("sidecar").join("run.py");
        if dpy.exists() && dscript.exists() {
            dlog(&format!("[sidecar] dev base={:?}", base));
            return (dpy, dscript);
        }
    }

    dlog("[sidecar] runtime not found in any candidate base");
    (PathBuf::from("pythonw.exe"), PathBuf::from("apps/sidecar/run.py"))
}

fn spawn_sidecar() {
    let (py, script) = locate_runtime();
    dlog(&format!("[sidecar] py={:?} script={:?}", py, script));
    if !py.exists() || !script.exists() {
        dlog("[sidecar] runtime missing, abort");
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

    // 未配置云端账本时走本机内测模式（免登录、数据只在本机）。
    // 一旦填了 CANVASX_BILLING_ENDPOINT，就必须 Casdoor 登录，不再放行。
    let has_billing = std::env::var("CANVASX_BILLING_ENDPOINT")
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);
    if !has_billing {
        cmd.env("CANVASX_DEV_MODE", "1");
        dlog("[boot] local mode: CANVASX_DEV_MODE=1（未配置云端账本）");
    }

    // CREATE_NO_WINDOW：Windows 下连 pythonw 都不弹控制台
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    match cmd.spawn() {
        Ok(child) => dlog(&format!("[sidecar] spawned pid={}", child.id())),
        Err(e) => dlog(&format!("[sidecar] spawn failed: {}", e)),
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

    // 先起后端，再建窗口：WebView2 挂掉也不影响 sidecar 与已有登录态。
    std::thread::spawn(|| {
        spawn_sidecar();
    });

    let res = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![open_external, sidecar_status])
        .run(tauri::generate_context!());
    if let Err(e) = res {
        dlog(&format!("[fatal] {}", e));
    }
}
