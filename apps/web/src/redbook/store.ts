/** 红绿书 · 本地持久化（仅存会话 id 与输入草稿，业务数据全在后端 SQLite）。 */
import type { RedbookDraft } from './types'

const LAST_KEY = 'canvasx.redbook.lastSession'
const DRAFT_KEY = 'canvasx.redbook.draft'

export function loadLastSessionId(): string {
  try { return localStorage.getItem(LAST_KEY) || '' } catch { return '' }
}

export function saveLastSessionId(id: string): void {
  try { localStorage.setItem(LAST_KEY, id) } catch { /* ignore */ }
}

export function clearLastSessionId(): void {
  try { localStorage.removeItem(LAST_KEY) } catch { /* ignore */ }
}

export function loadDraft(): RedbookDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY)
    if (!raw) return null
    const d = JSON.parse(raw) as Partial<RedbookDraft>
    return {
      topic: typeof d.topic === 'string' ? d.topic : '',
      pageCount: Number(d.pageCount) || 5,
      stylePreset: typeof d.stylePreset === 'string' && d.stylePreset ? d.stylePreset : 'fresh',
      referenceAssetIds: Array.isArray(d.referenceAssetIds)
        ? d.referenceAssetIds.filter((x): x is string => typeof x === 'string' && !!x).slice(0, 4)
        : [],
    }
  } catch {
    return null
  }
}

export function saveDraft(draft: RedbookDraft): void {
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draft)) } catch { /* ignore */ }
}

export function clearDraft(): void {
  try { localStorage.removeItem(DRAFT_KEY) } catch { /* ignore */ }
}
