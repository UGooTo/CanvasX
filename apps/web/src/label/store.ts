/** 标贴套图 · 本地持久化（会话 id 与输入草稿）。 */
import type { LabelDraft, LabelMeta, LabelMotifItem } from './types'

const LAST_KEY = 'canvasx.label.lastJob'
const DRAFT_KEY = 'canvasx.label.draft'

export function loadLastJobId(): string {
  try { return localStorage.getItem(LAST_KEY) || '' } catch { return '' }
}

export function saveLastJobId(id: string): void {
  try { localStorage.setItem(LAST_KEY, id) } catch { /* ignore */ }
}

export function clearLastJobId(): void {
  try { localStorage.removeItem(LAST_KEY) } catch { /* ignore */ }
}

export function defaultDraft(meta: LabelMeta): LabelDraft {
  return {
    topic: '',
    promptExtra: '',
    category: meta.defaults.category || 'spice',
    language: meta.defaults.language || 'en',
    designCount: Math.min(100, Math.max(1, meta.defaults.designCount || 10)),
    sceneCount: Math.min(30, Math.max(1, meta.defaults.sceneCount || 5)),
    outputSize: meta.defaults.outputSize || '1600x1600',
    motifs: [],
    shape: 'round',
    referenceAssetIds: [],
  }
}

export function loadDraft(meta: LabelMeta): LabelDraft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY)
    if (!raw) return null
    const d = JSON.parse(raw) as Partial<LabelDraft>
    const base = defaultDraft(meta)
    return {
      topic: typeof d.topic === 'string' ? d.topic : '',
      promptExtra: typeof d.promptExtra === 'string' ? d.promptExtra : '',
      category: typeof d.category === 'string' && d.category ? d.category : base.category,
      language: typeof d.language === 'string' && d.language ? d.language : base.language,
      designCount: Math.min(100, Math.max(1, Number(d.designCount) || base.designCount)),
      sceneCount: Math.min(30, Math.max(1, Number(d.sceneCount) || base.sceneCount)),
      outputSize: typeof d.outputSize === 'string' && d.outputSize ? d.outputSize : base.outputSize,
      motifs: Array.isArray(d.motifs)
        ? Array.from(new Set(d.motifs.filter((x): x is string => typeof x === 'string' && !!x))).slice(0, 24)
        : [],
      shape: d.shape === 'square' ? 'square' : 'round',
      referenceAssetIds: Array.isArray(d.referenceAssetIds)
        ? d.referenceAssetIds.filter((x): x is string => typeof x === 'string' && !!x).slice(0, 4)
        : [],
    }
  } catch {
    return null
  }
}

export function saveDraft(d: LabelDraft): void {
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify(d)) } catch { /* ignore */ }
}

export function clearDraft(): void {
  try { localStorage.removeItem(DRAFT_KEY) } catch { /* ignore */ }
}


/* ── 场景 / 应用载体 历史输入标签（本地记忆，自动更新） ── */
const HISTORY_KEYS = {
  scenePrompt: 'canvasx.label.history.scenePrompts',
  applyScene: 'canvasx.label.history.applyScenes',
} as const

export type SceneHistoryKind = keyof typeof HISTORY_KEYS

export function loadSceneHistory(kind: SceneHistoryKind): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEYS[kind])
    if (!raw) return []
    const arr = JSON.parse(raw) as unknown
    if (!Array.isArray(arr)) return []
    return arr.filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 12)
  } catch {
    return []
  }
}

export function pushSceneHistory(kind: SceneHistoryKind, value: string): string[] {
  const text = value.trim()
  const prev = loadSceneHistory(kind)
  if (!text) return prev
  const next = [text, ...prev.filter(x => x !== text)].slice(0, 12)
  try { localStorage.setItem(HISTORY_KEYS[kind], JSON.stringify(next)) } catch { /* ignore */ }
  return next
}

export function removeSceneHistory(kind: SceneHistoryKind, value: string): string[] {
  const next = loadSceneHistory(kind).filter(x => x !== value)
  try { localStorage.setItem(HISTORY_KEYS[kind], JSON.stringify(next)) } catch { /* ignore */ }
  return next
}


/* ── 装饰元素库（默认 10 个，支持用户自定义增删，本地持久化） ── */
const MOTIF_LIB_KEY = 'canvasx.label.motifLibrary.v1'

export function defaultMotifLibrary(meta: LabelMeta): LabelMotifItem[] {
  return (meta.motifs || []).map(m => ({ id: m.id, name: m.name, builtin: true }))
}

export function loadMotifLibrary(meta: LabelMeta): LabelMotifItem[] {
  try {
    const raw = localStorage.getItem(MOTIF_LIB_KEY)
    if (raw !== null) {
      const arr = JSON.parse(raw) as unknown
      if (Array.isArray(arr)) {
        const out: LabelMotifItem[] = []
        const seen = new Set<string>()
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue
          const obj = item as { id?: unknown; name?: unknown; builtin?: unknown }
          const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 60) : ''
          const id = typeof obj.id === 'string' ? obj.id.trim().slice(0, 80) : ''
          if (!name || !id || seen.has(id)) continue
          seen.add(id)
          out.push({ id, name, builtin: !!obj.builtin })
        }
        return out.slice(0, 40)
      }
    }
  } catch { /* ignore */ }
  return defaultMotifLibrary(meta)
}

export function saveMotifLibrary(items: LabelMotifItem[]): void {
  try { localStorage.setItem(MOTIF_LIB_KEY, JSON.stringify(items)) } catch { /* ignore */ }
}

export function motifToken(m: LabelMotifItem): string {
  return m.builtin ? m.id : m.name
}
