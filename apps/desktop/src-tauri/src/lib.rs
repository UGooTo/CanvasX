// CanvasX 桌面壳。
// 设计要点：
// 1) sidecar（Python FastAPI）在窗口创建**之前**拉起，避免 WebView 卡住时后端永远不起；
// 2) 端口由系统分配（127.0.0.1:0），不写死任何端口；
// 3) 前端通过 IPC（cx_call）访问后端，渲染层不出现任何 URL / 端口；
// 4) 退出时杀掉 sidecar，避免残留进程占端口。
use std::io::{BufRead, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

static PORT: AtomicU16 = AtomicU16::new(0);
static CHILD: Mutex<Option<Child>> = Mutex::new(None);
/// 流式生成停止标志：前端点「停止」→ cx_chat_stop 置位 → 透传循环断开 TCP。
static STREAM_STOP: AtomicBool = AtomicBool::new(false);

/// 启动诊断日志：只记路径与判定结果，不含任何凭据。
fn dlog(msg: &str) {
    use std::io::Write as _;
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
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = writeln!(f, "{}", msg);
            return;
        }
    }
}

fn free_port() -> Option<u16> {
    TcpListener::bind(("127.0.0.1", 0)).ok().and_then(|l| l.local_addr().ok()).map(|a| a.port())
}

/// sidecar 启动形态：自包含 exe（PyInstaller，成品）/ 开发态 python 脚本。
enum Sidecar {
    Exe(PathBuf),
    Dev { py: PathBuf, script: PathBuf },
}

/// 定位 sidecar：优先 PyInstaller 自包含 exe（成品），其次开发态 python + run.py。
fn locate_sidecar() -> Option<Sidecar> {
    let exe_name = if cfg!(windows) { "canvasx-sidecar.exe" } else { "canvasx-sidecar" };
    let py_name = if cfg!(windows) { "python/pythonw.exe" } else { "python/bin/python3" };
    let mut bases: Vec<PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            bases.push(dir.to_path_buf());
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
        // 1) 安装布局：runtime/canvasx-sidecar[.exe]（PyInstaller 自包含，成品首选）
        let exe = base.join("runtime").join(exe_name);
        if exe.exists() {
            dlog(&format!("[sidecar] packaged exe={:?}", exe));
            return Some(Sidecar::Exe(exe));
        }
        // 2) 开发布局：PyInstaller dist 产物
        let dexe = base.join("apps").join("sidecar").join("dist").join(exe_name);
        if dexe.exists() {
            dlog(&format!("[sidecar] dev exe={:?}", dexe));
            return Some(Sidecar::Exe(dexe));
        }
        // 3) 开发兜底：复制解释器 + run.py（tauri dev 未跑 PyInstaller 时）
        let py = base.join("runtime").join(py_name);
        let script = base.join("runtime").join("sidecar").join("run.py");
        if py.exists() && script.exists() {
            dlog(&format!("[sidecar] dev python base={:?}", base));
            return Some(Sidecar::Dev { py, script });
        }
        let dpy = base.join(py_name);
        let dscript = base.join("apps").join("sidecar").join("run.py");
        if dpy.exists() && dscript.exists() {
            dlog(&format!("[sidecar] dev python base={:?}", base));
            return Some(Sidecar::Dev { py: dpy, script: dscript });
        }
    }
    dlog("[sidecar] runtime not found");
    None
}

fn start_sidecar() {
    let sc = match locate_sidecar() {
        Some(s) => s,
        None => {
            dlog("[sidecar] runtime missing, abort");
            return;
        }
    };
    let port = match free_port() {
        Some(p) => p,
        None => {
            dlog("[sidecar] 无可用本地端口");
            return;
        }
    };
    PORT.store(port, Ordering::SeqCst);

    let mut cmd = match &sc {
        Sidecar::Exe(exe) => {
            dlog(&format!("[sidecar] exe={:?} port={}", exe, port));
            let mut c = Command::new(exe);
            // 自包含 exe 无需脚本参数，工作目录设到 exe 所在目录
            c.current_dir(exe.parent().unwrap_or(exe));
            c
        }
        Sidecar::Dev { py, script } => {
            dlog(&format!("[sidecar] py={:?} port={}", py, port));
            let mut c = Command::new(py);
            c.arg(script).current_dir(script.parent().unwrap_or(py));
            c
        }
    };
    cmd.stdin(Stdio::null())
        // 不重定向 stdout/stderr：无控制台时 stdio 为 None，run.py / frozen 入口会自动
        // 改道到 %APPDATA%/CanvasX/sidecar.log（否则错误全被吞掉，无法排障）
        .env("CANVASX_SIDECAR_HOST", "127.0.0.1")
        .env("CANVASX_SIDECAR_PORT", port.to_string());

    // 未配置云端账本 → 本机内测模式（免登录）。接了账本就必须登录，不绕过。
    let has_billing = std::env::var("CANVASX_BILLING_ENDPOINT")
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);
    if !has_billing {
        cmd.env("CANVASX_DEV_MODE", "1");
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    match cmd.spawn() {
        Ok(child) => {
            let pid = child.id();
            *CHILD.lock().unwrap() = Some(child);
            dlog(&format!("[sidecar] spawned pid={} port={}", pid, port));
        }
        Err(e) => dlog(&format!("[sidecar] spawn failed: {}", e)),
    }
}

/// 极简本机 HTTP 客户端（只走 127.0.0.1，无 TLS）。
/// 渲染层不接触端口，所有请求都经这里转发。
fn http_local(method: &str, path: &str, body: Option<&str>) -> Result<String, String> {
    let port = PORT.load(Ordering::SeqCst);
    if port == 0 {
        return Err("sidecar 尚未就绪".into());
    }
    let deadline = Instant::now() + Duration::from_secs(120);
    let mut stream = loop {
        match TcpStream::connect(("127.0.0.1", port)) {
            Ok(s) => break s,
            Err(e) => {
                if Instant::now() > deadline {
                    return Err(format!("后端未就绪：{e}"));
                }
                std::thread::sleep(Duration::from_millis(150));
            }
        }
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(120)));
    let payload = body.unwrap_or("");
    let req = format!(
        "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{payload}",
        payload.len()
    );
    stream.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    stream.flush().ok();

    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&raw).to_string();
    let (head, body) = match text.split_once("\r\n\r\n") {
        Some(v) => v,
        None => return Err("后端返回格式异常".into()),
    };
    let status: u16 = head.lines().next().and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse().ok()).unwrap_or(0);
    let body = if head.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        decode_chunked(body)
    } else {
        body.to_string()
    };
    if status >= 400 {
        // 把后端的 detail 原样抛给前端，界面可以直接显示人话
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&body) {
            if let Some(d) = v.get("detail").and_then(|x| x.as_str()) {
                return Err(format!("{}|{}", status, d));
            }
        }
        return Err(format!("{}|{}", status, body.chars().take(200).collect::<String>()));
    }
    Ok(body)
}

fn decode_chunked(s: &str) -> String {
    let mut out = String::new();
    let mut rest = s;
    loop {
        let (size_line, tail) = match rest.split_once("\r\n") {
            Some(v) => v,
            None => break,
        };
        let size = usize::from_str_radix(size_line.trim(), 16).unwrap_or(0);
        if size == 0 || tail.len() < size {
            break;
        }
        out.push_str(&tail[..size]);
        rest = tail[size..].strip_prefix("\r\n").unwrap_or(&tail[size..]);
    }
    out
}

#[tauri::command]
fn cx_boot() -> u16 {
    PORT.load(Ordering::SeqCst)
}

#[tauri::command]
async fn cx_call(method: String, path: String, body: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || http_local(&method, &path, body.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// P2 流式透传：连 sidecar `/api/chat/stream`（SSE），逐块解析 `data:` 事件
/// 经 Tauri Channel 推给前端（打字机渲染）。
/// 三种退出路径：① 后端发完自然收尾；② 前端停止（cx_chat_stop 置位或 Channel 关闭）；
/// ③ 读超时（上游断流，视为结束，避免永远挂住）。
#[tauri::command]
async fn cx_chat_stream(
    payload: String,
    on_chunk: tauri::ipc::Channel<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        STREAM_STOP.store(false, Ordering::SeqCst);
        let port = PORT.load(Ordering::SeqCst);
        if port == 0 {
            return Err("sidecar 尚未就绪".to_string());
        }
        let deadline = Instant::now() + Duration::from_secs(120);
        let mut stream = loop {
            match TcpStream::connect(("127.0.0.1", port)) {
                Ok(s) => break s,
                Err(e) => {
                    if STREAM_STOP.load(Ordering::SeqCst) || Instant::now() > deadline {
                        return Err(format!("后端未就绪：{e}"));
                    }
                    std::thread::sleep(Duration::from_millis(150));
                }
            }
        };
        let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
        let req = format!(
            "POST /api/chat/stream HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            payload.len(),
            payload
        );
        stream.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
        stream.flush().ok();

        let mut reader = std::io::BufReader::new(stream);
        // 1) 读响应头（读超时=没数据可读 → 按 0 字节处理，循环自然退出）
        let status: u16 = loop {
            let got = reader
                .fill_buf()
                .map_err(|e| format!("读响应头失败：{e}"))?;
            if got.is_empty() {
                return Err("后端提前断开".to_string());
            }
            let pos = got
                .windows(4)
                .position(|w| w == b"\r\n\r\n")
                .map(|i| i + 4);
            if let Some(pos) = pos {
                let head = String::from_utf8_lossy(&got[..pos]).to_string();
                reader.consume(pos);
                break head
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(0);
            }
            let n = got.len();
            reader.consume(n);
        };
        if status >= 400 {
            // 读完全部错误体，提取 detail 给人话
            let mut rest = String::new();
            let _ = reader.read_to_string(&mut rest);
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&rest) {
                if let Some(d) = v.get("detail").and_then(|x| x.as_str()) {
                    return Err(d.to_string());
                }
            }
            return Err(format!("HTTP {status}"));
        }
        // 2) 读 SSE 事件：只取 `data:` 行原样推送（JSON 事件对象，前端自行解析）
        //    stop 置位或 Channel 关闭 → 立即断流；TCP 断开后 sidecar 会落已生成部分。
        'sse: loop {
            if STREAM_STOP.load(Ordering::SeqCst) {
                break 'sse;
            }
            let got = match reader.fill_buf() {
                Ok(g) => g,
                Err(_) => break 'sse, // 读超时/断开 → 结束本次流
            };
            if got.is_empty() {
                break 'sse; // 后端正常收尾
            }
            let line_end = got.iter().position(|&b| b == b'\n').unwrap_or(got.len());
            let got_len = got.len();
            let line = String::from_utf8_lossy(&got[..line_end]).to_string();
            reader.consume(line_end + usize::from(line_end < got_len));
            if let Some(data) = line.strip_prefix("data:") {
                let data = data.trim();
                if !data.is_empty() && data != "[DONE]" {
                    if on_chunk.send(data.to_string()).is_err() {
                        // 前端已停止（Channel 关闭）→ 断流
                        break 'sse;
                    }
                }
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// P2 停止生成：置位停止标志，让 cx_chat_stream 的透传循环尽快断开 TCP。
/// （仅本进程内标志；若有多 webview 场景再按会话 id 区分。）
#[tauri::command]
fn cx_chat_stop() {
    STREAM_STOP.store(true, Ordering::SeqCst);
}

fn b64decode(s: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    let mut buf: u32 = 0;
    let mut bits = 0;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => 0,
            _ => continue,
        } as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Ok(out)
}

#[tauri::command]
fn cx_export_file(name: String, content_base64: String) -> Result<String, String> {
    let bytes = b64decode(&content_base64)?;
    let mut d = std::env::var("USERPROFILE").map(std::path::PathBuf::from).unwrap_or_default();
    d.push("Downloads");
    let _ = std::fs::create_dir_all(&d);
    let path = d.join(&name);
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn cx_write_file(path: String, content_base64: String) -> Result<String, String> {
    // 导出 ZIP：写入用户在保存对话框里选择的自定义路径
    let bytes = b64decode(&content_base64)?;
    let target = std::path::PathBuf::from(&path);
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
    }
    std::fs::write(&target, &bytes).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().to_string())
}

#[derive(serde::Deserialize)]
struct ExportFolderFile {
    name: String,
    base64: String,
}

fn safe_child_name(name: &str) -> Result<String, String> {
    let n = name.trim();
    if n.is_empty()
        || n == "."
        || n == ".."
        || n.contains('/')
        || n.contains('\\')
        || n.contains(':')
        || n.contains("..")
    {
        return Err("非法文件名".to_string());
    }
    Ok(n.to_string())
}

#[tauri::command]
fn cx_export_folder(dir: String, folder_name: String, files: Vec<ExportFolderFile>) -> Result<String, String> {
    // 导出文件夹：在用户选择的目录下创建带日期的子文件夹并逐张写入
    let folder = safe_child_name(&folder_name)?;
    let base = std::path::PathBuf::from(&dir).join(&folder);
    std::fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    for f in files {
        let name = safe_child_name(&f.name)?;
        let bytes = b64decode(&f.base64)?;
        std::fs::write(base.join(&name), &bytes).map_err(|e| e.to_string())?;
    }
    Ok(base.to_string_lossy().to_string())
}

/// 打开本地输出文件夹（对话批量任务运行卡使用）
#[tauri::command]
fn cx_open_folder(path: String) -> Result<(), String> {
    let dir = std::path::PathBuf::from(path.trim());
    if path.trim().is_empty() || !dir.exists() || !dir.is_dir() {
        return Err("输出文件夹不存在（可能尚未生成或已被移动）".to_string());
    }
    open::that(dir).map_err(|e| e.to_string())
}

/// 注册 / 登录内置窗口顶部的刷新工具条（WebView2 初始化脚本注入，远程页面自带 CSP 不影响）。
const AUTH_TOOLBAR_JS: &str = r#"(function () {
  if (window.__cxAuthToolsInstalled) return;
  window.__cxAuthToolsInstalled = true;
  function mount() {
    if (!document.body || document.getElementById('cx-auth-tools')) return;
    var box = document.createElement('div');
    box.id = 'cx-auth-tools';
    box.style.position = 'fixed';
    box.style.right = '16px';
    box.style.bottom = '16px';
    box.style.zIndex = '2147483647';
    box.style.display = 'flex';
    box.style.gap = '8px';
    box.style.alignItems = 'center';
    box.style.padding = '7px 8px';
    box.style.borderRadius = '999px';
    box.style.background = 'rgba(17,24,39,.92)';
    box.style.boxShadow = '0 8px 24px rgba(0,0,0,.28)';
    box.style.fontFamily = '-apple-system,"Segoe UI","Microsoft YaHei",sans-serif';

    var refresh = document.createElement('button');
    refresh.type = 'button';
    refresh.id = 'cx-auth-refresh';
    refresh.textContent = '↻ 刷新';
    refresh.title = '刷新当前注册/登录页面';
    refresh.style.border = '0';
    refresh.style.borderRadius = '999px';
    refresh.style.padding = '7px 14px';
    refresh.style.background = '#2f6bff';
    refresh.style.color = '#fff';
    refresh.style.fontSize = '12px';
    refresh.style.fontWeight = '600';
    refresh.style.cursor = 'pointer';
    refresh.onclick = function () { window.location.reload(); };

    var consoleBtn = document.createElement('button');
    consoleBtn.type = 'button';
    consoleBtn.id = 'cx-auth-console';
    consoleBtn.textContent = '控制台';
    consoleBtn.title = '回到鱼骨API 控制台';
    consoleBtn.style.border = '1px solid rgba(255,255,255,.35)';
    consoleBtn.style.borderRadius = '999px';
    consoleBtn.style.padding = '7px 14px';
    consoleBtn.style.background = 'transparent';
    consoleBtn.style.color = '#fff';
    consoleBtn.style.fontSize = '12px';
    consoleBtn.style.fontWeight = '600';
    consoleBtn.style.cursor = 'pointer';
    consoleBtn.onclick = function () { window.location.href = 'https://api.ugooto-ai.com/console'; };

    box.appendChild(refresh);
    box.appendChild(consoleBtn);
    document.body.appendChild(box);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else {
    mount();
  }
  window.addEventListener('load', mount, { once: true });
})();"#;

/// 打开无头极简注册 / 登录窗口：WebView 直接加载远程页面，无地址栏 / 工具栏，
/// 仅保留系统标准最小化、最大化/还原、关闭按钮；重复点击聚焦已有窗口。
/// 注意：必须是 async —— 同步命令在 Windows 主线程里执行，创建 WebView 会等待主线程消息循环而卡死（白屏且关不掉）。
#[tauri::command]
async fn cx_open_auth_window(app: tauri::AppHandle, url: Option<String>) -> Result<(), String> {
    use tauri::Manager;
    let target = url
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty())
        .unwrap_or_else(|| "https://api.ugooto-ai.com/console".to_string());
    if let Some(win) = app.get_webview_window("ugooto-auth") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }
    let parsed: tauri::Url = target.parse().map_err(|e| format!("链接无效：{e}"))?;
    tauri::WebviewWindowBuilder::new(&app, "ugooto-auth", tauri::WebviewUrl::External(parsed))
        .title("鱼骨API · 注册 / 登录")
        .inner_size(1180.0, 820.0)
        .min_inner_size(720.0, 520.0)
        .center()
        .resizable(true)
        .decorations(true)
        .initialization_script(AUTH_TOOLBAR_JS)
        .build()
        .map_err(|e| format!("打开注册登录窗口失败：{e}"))?;
    Ok(())
}

#[tauri::command]
fn cx_opened() -> bool {
    PORT.load(Ordering::SeqCst) != 0
}

fn b64encode(data: &[u8]) -> String {
    const T: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

#[derive(serde::Serialize)]
struct FileData {
    base64: String,
    mime: String,
    name: String,
}

#[tauri::command]
fn cx_read_file(path: String) -> Result<FileData, String> {
    // P6 前置收紧（安全红线）：cx_read_file 是拖拽导入用的「任意路径读」，
    // 若前端被注入即可借此读全盘。这里加两道闸：
    //  1) 体积上限 64 MiB（拖入素材不可能更大，防读巨型文件/镜像/数据库）；
    //  2) 拒绝敏感扩展名（凭据/代码/配置/密钥库/数据库/压缩包等），拖入素材只认媒体与常见文档。
    const MAX_BYTES: u64 = 64 * 1024 * 1024;
    const BLOCKED_EXT: &[&str] = &[
        "pem", "key", "p12", "pfx", "crt", "cer", "der",          // 证书/密钥
        "db", "sqlite", "sqlite3", "db3", "wal", "shm",            // 数据库（含本应用 canvasx.db）
        "ps1", "bat", "cmd", "sh", "bash", "exe", "dll", "msi", "reg", "vbs", "js", "ts", "py",
        "toml", "yaml", "yml", "json", "env", "ini", "conf", "cfg", "rdp", "kdbx",   // 配置/凭据/脚本/远程桌面
        "zip", "7z", "rar", "tar", "gz", "iso",                    // 压缩包/镜像
    ];

    let path_obj = std::path::Path::new(&path);
    let ext = path_obj
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if BLOCKED_EXT.contains(&ext.as_str()) {
        return Err(format!("出于安全考虑，禁止读取 .{ext} 文件"));
    }

    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    if meta.len() > MAX_BYTES {
        return Err(format!("文件超过 {} MiB，禁止读取", MAX_BYTES / 1024 / 1024));
    }

    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    let name = path_obj
        .file_name().and_then(|n| n.to_str()).unwrap_or("file").to_string();
    let mime = match ext.as_str() {
        "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "webp" => "image/webp",
        "gif" => "image/gif", "mp4" => "video/mp4", "webm" => "video/webm",
        "mov" => "video/quicktime", "mp3" => "audio/mpeg", "wav" => "audio/wav",
        _ => "application/octet-stream",
    }.to_string();
    Ok(FileData { base64: b64encode(&bytes), mime, name })
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    open::that(url).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    std::panic::set_hook(Box::new(|info| {
        dlog(&format!("[panic] {}", info));
    }));
    dlog("[boot] run() entered");

    // 先起后端，再建窗口：WebView 出问题也不影响账号与任务。
    std::thread::spawn(start_sidecar);

    let res = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            cx_boot, cx_call, cx_chat_stream, cx_chat_stop, cx_open_auth_window, cx_opened,
            cx_open_folder, cx_export_file, cx_write_file, cx_export_folder, cx_read_file, open_external
        ])
        .run(tauri::generate_context!());

    if let Err(e) = res {
        dlog(&format!("[fatal] {}", e));
    }
    if let Some(mut child) = CHILD.lock().unwrap().take() {
        let _ = child.kill();
        dlog("[sidecar] killed on exit");
    }
}
