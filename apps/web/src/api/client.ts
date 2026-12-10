const BASE = import.meta.env.VITE_SIDECAR_URL || 'http://127.0.0.1:8787/api'

let token = sessionStorage.getItem('canvasx.token') || ''

export function setToken(t: string) {
  token = t
  if (t) sessionStorage.setItem('canvasx.token', t)
  else sessionStorage.removeItem('canvasx.token')
}

export function getToken() { return token }

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(init?.headers as Record<string, string> || {}) }
  if (token) headers.Authorization = `Bearer ${token}`
  let res: Response
  try {
    res = await fetch(`${BASE}${path}`, { ...init, headers })
  } catch (e) {
    throw new Error(`无法连接本地服务 (${BASE})，请确认 CanvasX 已启动`)
  }
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((data as { detail?: string }).detail || `HTTP ${res.status}`)
  return data as T
}

export const api = {
  get: <T>(p: string) => request<T>(p),
  post: <T>(p: string, body: unknown) => request<T>(p, { method: 'POST', body: JSON.stringify(body) }),
}
