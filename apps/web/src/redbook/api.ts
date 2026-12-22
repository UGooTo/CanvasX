/** 红绿书（docs/15）· API 封装：走现有 Tauri IPC，经 /api/redbook/* 与 /assets 访问后端。 */
import { api } from '../api/client'
import type {
  RedbookDraft, RedbookEvent, RedbookMeta, RedbookOutline, RedbookSession, RedbookSessionItem,
} from './types'

export interface RedbookAssetRow {
  id: string
  kind: string
  path: string
  meta: string
  created_at: string
}

export const redbookApi = {
  meta: () => api.get<RedbookMeta>('/redbook/meta'),

  createSession: (draft: RedbookDraft) =>
    api.post<RedbookSession>('/redbook/sessions', {
      topic: draft.topic,
      pageCount: draft.pageCount,
      stylePreset: draft.stylePreset,
      referenceAssetIds: draft.referenceAssetIds,
    }),

  listSessions: (limit = 50, offset = 0) =>
    api.get<{ items: RedbookSessionItem[]; total: number }>(`/redbook/sessions?limit=${limit}&offset=${offset}`),

  getSession: (id: string) =>
    api.get<RedbookSession>(`/redbook/sessions/${encodeURIComponent(id)}`),

  patchSession: (id: string, patch: {
    topic?: string
    stylePreset?: string
    referenceAssetIds?: string[]
    outline?: RedbookOutline
  }) => api.patch<RedbookSession>(`/redbook/sessions/${encodeURIComponent(id)}`, patch),

  deleteSession: (id: string) =>
    api.del<{ ok: boolean }>(`/redbook/sessions/${encodeURIComponent(id)}`),

  events: (id: string, limit = 200) =>
    api.get<{ events: RedbookEvent[] }>(`/redbook/sessions/${encodeURIComponent(id)}/events?limit=${limit}`),

  retryOutline: (id: string) =>
    api.post<{ ok: boolean }>(`/redbook/sessions/${encodeURIComponent(id)}/outline/retry`, {}),

  generate: (id: string, opts: { pageIndexes?: number[]; force?: boolean } = {}) =>
    api.post<{ ok: boolean; stage: string }>(`/redbook/sessions/${encodeURIComponent(id)}/generate`, opts),

  regenerate: (id: string, idx: number) =>
    api.post<{ ok: boolean; stage: string }>(
      `/redbook/sessions/${encodeURIComponent(id)}/pages/${idx}/regenerate`, { force: true }),

  generateContent: (id: string) =>
    api.post<{ ok: boolean }>(`/redbook/sessions/${encodeURIComponent(id)}/content`, {}),

  cancel: (id: string) =>
    api.post<{ ok: boolean; cancelled?: boolean }>(`/redbook/sessions/${encodeURIComponent(id)}/cancel`, {}),

  uploadAsset: (name: string, mime: string, dataBase64: string) =>
    api.post<{ asset: { id: string } }>('/assets', { name, data_base64: dataBase64, mime }),

  assetData: (assetId: string) =>
    api.get<{ mime: string; base64: string }>(`/assets/${encodeURIComponent(assetId)}/data`),

  listAssets: (limit = 60) =>
    api.get<{ assets: RedbookAssetRow[] }>(`/assets?limit=${limit}`),
}

export interface CanvasDropItem {
  assetId: string
  title?: string
  pageIndex?: number
}

/** 发射到画布：写入 canvasx.image-drop（items[] 批量），由 CanvasWorkspace 轮询消费为图片节点。 */
export function emitPagesToCanvas(session: RedbookSession): number {
  const items: CanvasDropItem[] = [...session.pages]
    .filter(p => p.status === 'ok' && p.assetId)
    .sort((a, b) => a.idx - b.idx)
    .map(p => ({
      assetId: p.assetId,
      pageIndex: p.idx,
      title: `红绿书 · ${p.idx === 0 ? '封面' : `第 ${p.idx + 1} 页`}${p.title ? ` ${p.title}` : ''}`.slice(0, 40),
    }))
  if (!items.length) return 0
  try {
    localStorage.setItem('canvasx.image-drop', JSON.stringify({
      items,
      title: session.topic || session.outline?.title || '红绿书图文',
      ts: Date.now(),
    }))
  } catch {
    return 0
  }
  return items.length
}

export function errText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e ?? '')
  return msg || '操作失败，请重试'
}
