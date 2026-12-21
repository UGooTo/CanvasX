/** 自动更新：GitHub Release 产物驱动。
 *
 * 链路：应用启动后静默请求 `latest.json`（Rust updater 插件，走系统网络，不走 WebView CSP）
 *   → 有新版本弹确认 → 下载安装包并校验 minisign 签名 → 重启应用。
 * 安装只替换程序目录，用户数据（%APPDATA%/CanvasX 的数据库、API Key 绑定、voice-cache）
 * 与本地资源不会被清理。
 */
export async function checkForUpdate(opts: { manual?: boolean } = {}): Promise<string> {
  try {
    const { check } = await import('@tauri-apps/plugin-updater')
    const upd = await check()
    if (!upd) return opts.manual ? '当前已是最新版本。' : ''
    const notes = (upd.body || '').trim()
    const ok = window.confirm(
      `发现新版本 ${upd.version}（当前 ${upd.currentVersion}）。\n` +
      (notes ? `\n${notes}\n` : '') +
      '\n是否立即下载并安装？安装完成后会自动重启；本地资源与 API Key 均会保留。',
    )
    if (!ok) return opts.manual ? '已取消更新。' : ''
    await upd.downloadAndInstall()
    const { relaunch } = await import('@tauri-apps/plugin-process')
    await relaunch()
    return '更新完成，正在重启…'
  } catch (e) {
    const msg = String((e as Error)?.message || e)
    if (opts.manual) return `检查更新失败：${msg}`
    console.warn('[update] check failed:', msg)
    return ''
  }
}
