// Windows 发布版不创建控制台窗口（配合 pythonw sidecar 实现全程无黑框）
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    canvasx_desktop::run()
}
