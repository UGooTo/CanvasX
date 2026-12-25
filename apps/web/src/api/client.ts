/**
 * 统一后端调用层。
 * 桌面端走 Tauri IPC（cx_call），渲染层 **不出现任何 URL / 端口**。
 * 浏览器直开（仅开发调试）时给出明确提示，不再回退到写死的本地地址。
 */
import { invoke } from '@tauri-apps/api/core'

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

function friendly(raw: string): string {
  // Rust 侧把 HTTP 错误编码成 "状态码|后端 detail"
  const bar = raw.indexOf('|')
  if (bar > 0 && /^\d{3}$/.test(raw.slice(0, bar))) return raw.slice(bar + 1)
  return raw
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!isTauri) {
    throw new Error('请用 CanvasX 桌面应用打开（浏览器模式不支持本地执行）')
  }
  try {
    const raw = await invoke<string>('cx_call', {
      method,
      path: '/api' + path,
      body: body === undefined ? null : JSON.stringify(body),
    })
    return (raw ? JSON.parse(raw) : {}) as T
  } catch (e) {
    throw new Error(friendly(String(e)))
  }
}

export const api = {
  get: <T>(p: string) => call<T>('GET', p),
  post: <T>(p: string, body: unknown) => call<T>('POST', p, body),
  put: <T>(p: string, body: unknown) => call<T>('PUT', p, body),
  del: <T>(p: string) => call<T>('DELETE', p),
  patch: <T>(p: string, body: unknown) => call<T>('PATCH', p, body),
}

export const shell = {
  open: (url: string) => (isTauri ? invoke('open_external', { url }) : Promise.resolve()),
  /** 应用内极简注册 / 登录窗口（原生标准最小化 / 最大化 / 关闭，无浏览器地址栏） */
  openAuthWindow: (url: string) =>
    (isTauri ? invoke('cx_open_auth_window', { url }) : Promise.reject(new Error('仅桌面端支持内置窗口'))),
  isTauri,
}
