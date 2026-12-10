import { api, setToken } from '../api/client'

export interface PkceInfo {
  state: string
  challenge: string
  verifier: string
  authorize_url: string
  note: string
}

/** 桌面端公开客户端：PKCE S256，不携带 client_secret。 */
export async function startLogin(): Promise<PkceInfo> {
  const p = await api.post<PkceInfo>('/auth/pkce', {})
  sessionStorage.setItem('canvasx.pkce', JSON.stringify(p))
  window.open(p.authorize_url, '_blank')
  return p
}

/**
 * 生产环境：Tauri 侧起 127.0.0.1:33333 loopback 接收回调后自动调用本函数。
 * 开发态：可手工把回调 URL 里的 code / state 填进设置页完成验证。
 */
export async function submitCallback(code: string, state: string): Promise<string> {
  const raw = sessionStorage.getItem('canvasx.pkce')
  if (!raw) throw new Error('缺少 PKCE 会话，请先发起登录')
  const p = JSON.parse(raw) as PkceInfo
  if (state && p.state !== state) throw new Error('state 不匹配，已拒绝')
  const t = await api.post<{ id_token?: string; access_token?: string }>(
    '/auth/callback', { code, verifier: p.verifier },
  )
  const tok = t.id_token || t.access_token || ''
  setToken(tok)
  return tok
}
