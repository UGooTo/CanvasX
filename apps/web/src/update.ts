/** 自动更新：GitHub Release 产物驱动。
 *
 * 链路：请求 latest.json（Rust updater，走系统网络）→ 有新版本用系统对话框确认 →
 *   downloadAndInstall（校验 minisign 签名）→ 重启。安装只替换程序目录，用户数据保留。
 *
 * 返回结构化结果，调用方据此明确提示「成功 / 失败」，失败时给出手动下载链接。
 */
const DOWNLOAD_URL = 'https://github.com/UGooTo/CanvasX/releases/latest'

export type UpdateResult =
  | { status: 'latest'; message: string }
  | { status: 'cancelled'; message: string }
  | { status: 'updated'; message: string }
  | { status: 'error'; message: string; downloadUrl: string }

export async function checkForUpdate(): Promise<UpdateResult> {
  try {
    const { check } = await import('@tauri-apps/plugin-updater')
    const upd = await check()
    if (!upd) return { status: 'latest', message: '已是最新版本。' }
    const { confirm } = await import('@tauri-apps/plugin-dialog')
    const notes = (upd.body || '').trim()
    const ok = await confirm(
      `发现新版本 v${upd.version}（当前 v${upd.currentVersion}）。\n` +
      (notes ? `\n${notes}\n` : '') +
      '\n是否立即下载并安装？安装完成后自动重启，本地资源与 API Key 均会保留。',
      { title: '发现新版本', kind: 'info', okLabel: '立即更新', cancelLabel: '暂不' },
    )
    if (!ok) return { status: 'cancelled', message: '已取消更新。' }
    await upd.downloadAndInstall()
    const { relaunch } = await import('@tauri-apps/plugin-process')
    await relaunch()
    return { status: 'updated', message: '更新完成，正在重启…' }
  } catch (e) {
    const msg = String((e as Error)?.message || e)
    return { status: 'error', message: `检查更新失败：${msg}`, downloadUrl: DOWNLOAD_URL }
  }
}
