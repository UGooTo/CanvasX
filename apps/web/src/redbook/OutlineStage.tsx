/** 红绿书 · 阶段 2：确认 / 编辑大纲（自动保存、增删页、设为封面、配图建议）。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { errText, redbookApi } from './api'
import type {
  RedbookMeta, RedbookOutline, RedbookOutlinePage, RedbookPageType, RedbookSession,
} from './types'

interface Props {
  session: RedbookSession
  meta: RedbookMeta | null
  onPatched: (s: RedbookSession) => void
  onStartGenerate: () => Promise<void>
  onRegenerateOutline: () => Promise<void>
}

/** 后端会话 → 本地可编辑大纲（封面固定第 0 位，其余页不允许为封面）。 */
function toDraft(s: RedbookSession): RedbookOutline {
  const src = (s.pages?.length ? s.pages : (s.outline?.pages || [])) as {
    idx?: number; type?: string; title?: string; subtitle?: string; content?: string; visual?: string
  }[]
  const pages: RedbookOutlinePage[] = src.map((p, i) => ({
    idx: i,
    type: (i === 0 ? 'cover' : (p.type === 'summary' ? 'summary' : 'content')) as RedbookPageType,
    title: p.title || '',
    subtitle: p.subtitle || '',
    content: p.content || '',
    visual: p.visual || '',
  }))
  if (!pages.length) {
    pages.push({ idx: 0, type: 'cover', title: '', subtitle: '', content: '', visual: '' })
  }
  return {
    title: s.outline?.title || '',
    subtitle: s.outline?.subtitle || '',
    keywords: [...(s.outline?.keywords || [])].slice(0, 10),
    pages: pages.map((p, i) => ({ ...p, idx: i })),
  }
}

function normalizeLocal(d: RedbookOutline): RedbookOutline {
  return {
    ...d,
    pages: d.pages.map((p, i) => ({
      ...p,
      idx: i,
      type: (i === 0 ? 'cover' : (p.type === 'cover' ? 'content' : p.type)) as RedbookPageType,
    })),
  }
}

function keywordsToText(keys: string[]): string {
  return keys.join('，')
}

function textToKeywords(text: string): string[] {
  return text
    .split(/[,，、;；\s#]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 10)
}

function sameOutline(a: RedbookOutline, b: RedbookOutline): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

export default function OutlineStage({ session, meta, onPatched, onStartGenerate, onRegenerateOutline }: Props) {
  const sessionId = session.id
  const minPages = meta?.pageCount.min ?? 2
  const maxPages = meta?.pageCount.max ?? 18

  const [draft, setDraft] = useState<RedbookOutline>(() => toDraft(session))
  const draftRef = useRef(draft)
  const dirtyRef = useRef(false)
  const timerRef = useRef<number | null>(null)
  const savingRef = useRef<Promise<RedbookSession | null> | null>(null)
  const saveRef = useRef<() => Promise<void>>(async () => {})
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('saved')
  const [saveError, setSaveError] = useState('')
  const [kwText, setKwText] = useState(() => keywordsToText(draft.keywords))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const saveSnapshot = useCallback(async (snapshot: RedbookOutline): Promise<RedbookSession> => {
    setSaveState('saving')
    setSaveError('')
    try {
      const saved = await redbookApi.patchSession(sessionId, { outline: snapshot })
      onPatched(saved)
      return saved
    } catch (e) {
      setSaveError(errText(e))
      setSaveState('error')
      throw e
    }
  }, [sessionId, onPatched])

  const schedule = useCallback((delay = 700) => {
    if (timerRef.current) window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      void saveRef.current()
    }, delay)
  }, [])

  const doSave = useCallback(async () => {
    if (savingRef.current) {
      schedule(300)
      return
    }
    const snapshot = draftRef.current
    const p = saveSnapshot(snapshot)
    savingRef.current = p
    try {
      await p
      if (sameOutline(draftRef.current, snapshot)) {
        dirtyRef.current = false
        setSaveState('saved')
      } else {
        schedule(250)
      }
    } catch {
      /* 保存失败状态已记录，保留 dirty 允许重试 */
    } finally {
      if (savingRef.current === p) savingRef.current = null
    }
  }, [saveSnapshot, schedule])
  saveRef.current = doSave

  const flush = useCallback(async (): Promise<RedbookSession | null> => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    let last: RedbookSession | null = null
    for (let i = 0; i < 4; i++) {
      if (savingRef.current) {
        try { last = await savingRef.current } catch { /* 继续重试 */ }
      }
      if (!dirtyRef.current) return last
      const snapshot = draftRef.current
      const p = saveSnapshot(snapshot)
      savingRef.current = p
      try {
        last = await p
      } finally {
        if (savingRef.current === p) savingRef.current = null
      }
      if (sameOutline(draftRef.current, snapshot)) {
        dirtyRef.current = false
        setSaveState('saved')
        return last
      }
    }
    return last
  }, [saveSnapshot])

  const update = useCallback((mutator: (d: RedbookOutline) => RedbookOutline) => {
    const next = normalizeLocal(mutator(draftRef.current))
    draftRef.current = next
    setDraft(next)
    dirtyRef.current = true
    setSaveState('idle')
    schedule(700)
  }, [schedule])

  /* 卸载兜底：还有未保存修改时直接落库（如切换历史/新建时） */
  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current)
      if (dirtyRef.current) {
        const snap = draftRef.current
        void redbookApi.patchSession(sessionId, { outline: snap }).catch(() => {})
      }
    }
  }, [sessionId])

  const patchPage = (idx: number, patch: Partial<RedbookOutlinePage>) => {
    update(d => ({ ...d, pages: d.pages.map(p => (p.idx === idx ? { ...p, ...patch } : p)) }))
  }

  const movePage = (idx: number, dir: -1 | 1) => {
    const target = idx + dir
    if (idx <= 0 || target <= 0 || target >= draftRef.current.pages.length) return
    update(d => {
      const pages = [...d.pages]
      const tmp = pages[idx]
      pages[idx] = pages[target]
      pages[target] = tmp
      return { ...d, pages }
    })
  }

  const removePage = (idx: number) => {
    if (idx <= 0 || draftRef.current.pages.length <= minPages) return
    update(d => ({ ...d, pages: d.pages.filter((_, i) => i !== idx) }))
  }

  const addPage = () => {
    if (draftRef.current.pages.length >= maxPages) return
    update(d => ({
      ...d,
      pages: [...d.pages, { idx: d.pages.length, type: 'content' as RedbookPageType, title: '', subtitle: '', content: '', visual: '' }],
    }))
  }

  const setCover = (idx: number) => {
    if (idx <= 0) return
    update(d => {
      if (idx >= d.pages.length) return d
      const chosen = d.pages[idx]
      const rest = d.pages
        .filter((_, i) => i !== idx)
        .map((p, i) => ({ ...p, type: (i === 0 ? 'content' : p.type === 'cover' ? 'content' : p.type) as RedbookPageType }))
      return { ...d, pages: [{ ...chosen, type: 'cover' as RedbookPageType }, ...rest] }
    })
  }

  const onKeywords = (val: string) => {
    setKwText(val)
    update(d => ({ ...d, keywords: textToKeywords(val) }))
  }

  const validate = (): string => {
    const d = draftRef.current
    if (d.pages.length < minPages) return `至少需要 ${minPages} 页`
    if (d.pages.length > maxPages) return `最多 ${maxPages} 页`
    for (const p of d.pages) {
      if (!p.title.trim() && !p.content.trim() && !p.visual.trim()) {
        return `第 ${p.idx + 1} 页还没有内容，请补充标题或要点`
      }
    }
    return ''
  }

  const saveNow = async () => {
    if (busy) return
    setErr('')
    try {
      await flush()
    } catch (e) {
      setErr(errText(e))
    }
  }

  const generate = async () => {
    if (busy) return
    const msg = validate()
    if (msg) {
      setErr(msg)
      return
    }
    setBusy(true)
    setErr('')
    try {
      await flush()
      await onStartGenerate()
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }

  const regenOutline = async () => {
    if (busy) return
    if (!window.confirm('将丢弃当前大纲修改并重新策划（消耗一次对话模型调用），继续？')) return
    if (timerRef.current) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    dirtyRef.current = false
    setBusy(true)
    setErr('')
    try {
      await onRegenerateOutline()
    } catch (e) {
      setErr(errText(e))
      dirtyRef.current = true
      schedule(600)
    } finally {
      setBusy(false)
    }
  }

  const styleName = meta?.styles.find(s => s.id === session.stylePreset)?.name || session.stylePreset
  const statusText = saveState === 'saving'
    ? '保存中…'
    : saveState === 'error'
      ? `保存失败：${saveError}`
      : saveState === 'saved'
        ? '已自动保存'
        : dirtyRef.current ? '有未保存的修改…' : '已是最新'

  return (
    <>
      <div className="rb-card rb-outline-top">
        {session.status === 'cancelled' && (
          <div className="rb-alert warn">上次生成已取消，已有图片会保留；可直接点击「开始生成图文」继续生成未完成页。</div>
        )}
        <div className="rb-outline-meta">
          <span className="rb-pill">主题</span>
          <span>{session.topic}</span>
          <span className="rb-dot">·</span>
          <span>{styleName}</span>
          <span className="rb-dot">·</span>
          <span>{draft.pages.length} 页</span>
        </div>
        <div className="rb-outline-fields">
          <div>
            <label className="label">总标题</label>
            <input
              className="input rb-inline-input"
              value={draft.title}
              maxLength={60}
              placeholder="整组图文的主题标题"
              onChange={e => update(d => ({ ...d, title: e.target.value }))}
            />
          </div>
          <div>
            <label className="label">副标题</label>
            <input
              className="input rb-inline-input"
              value={draft.subtitle}
              maxLength={120}
              placeholder="一句补充说明"
              onChange={e => update(d => ({ ...d, subtitle: e.target.value }))}
            />
          </div>
          <div className="rb-span-2">
            <label className="label">关键词（逗号分隔，最多 10 个）</label>
            <input
              className="input rb-inline-input"
              value={kwText}
              placeholder="显高穿搭，通勤，小个子"
              onChange={e => onKeywords(e.target.value)}
            />
          </div>
        </div>
      </div>

      <div className="rb-pages">
        {draft.pages.map((p, i) => (
          <div key={i} className={`rb-pg ${i === 0 ? 'rb-pg-cover' : ''}`}>
            <div className="rb-pg-head">
              <span className="rb-pg-no">{i + 1}</span>
              {i === 0 ? (
                <span className="rb-pg-type cover">封面</span>
              ) : (
                <select
                  className="select rb-pg-type-select"
                  value={p.type === 'summary' ? 'summary' : 'content'}
                  onChange={e => patchPage(i, { type: e.target.value === 'summary' ? 'summary' : 'content' })}
                >
                  <option value="content">内容页</option>
                  <option value="summary">总结页</option>
                </select>
              )}
              {i === 0 && <span className="muted small">封面会先生成，并作为其余页的风格参考</span>}
              <div className="rb-pg-actions">
                {i > 0 && (
                  <button type="button" className="rb-mini-btn" title="把本页移到第 1 页作为封面" onClick={() => setCover(i)}>
                    设为封面
                  </button>
                )}
                <button
                  type="button"
                  className="rb-icon-btn"
                  title="上移"
                  disabled={i <= 1}
                  onClick={() => movePage(i, -1)}
                >↑</button>
                <button
                  type="button"
                  className="rb-icon-btn"
                  title="下移"
                  disabled={i === 0 || i >= draft.pages.length - 1}
                  onClick={() => movePage(i, 1)}
                >↓</button>
                <button
                  type="button"
                  className="rb-icon-btn"
                  title={i === 0 ? '封面不可删除（可用「设为封面」替换）' : '删除本页'}
                  disabled={i === 0 || draft.pages.length <= minPages}
                  onClick={() => removePage(i)}
                >✕</button>
              </div>
            </div>
            <div className="rb-pg-grid">
              <div>
                <label>页面标题</label>
                <input
                  className="input"
                  value={p.title}
                  maxLength={40}
                  placeholder={i === 0 ? '封面大标题，例：155 小个子通勤显高公式' : '本页小标题'}
                  onChange={e => patchPage(i, { title: e.target.value })}
                />
              </div>
              <div>
                <label>副标题 / 一句话卖点</label>
                <input
                  className="input"
                  value={p.subtitle}
                  maxLength={80}
                  placeholder="可选"
                  onChange={e => patchPage(i, { subtitle: e.target.value })}
                />
              </div>
              <div className="full">
                <label>页面文案 / 要点</label>
                <textarea
                  className="rb-pg-textarea"
                  rows={3}
                  value={p.content}
                  maxLength={600}
                  placeholder="这页图上要出现的文字要点，建议 2–4 条短句"
                  onChange={e => patchPage(i, { content: e.target.value })}
                />
              </div>
              <div className="full">
                <label>配图建议</label>
                <input
                  className="input"
                  value={p.visual}
                  maxLength={200}
                  placeholder="画面主体、构图、道具、色调等"
                  onChange={e => patchPage(i, { visual: e.target.value })}
                />
              </div>
            </div>
          </div>
        ))}
      </div>

      {draft.pages.length < maxPages && (
        <button type="button" className="rb-add-page" onClick={addPage}>＋ 添加一页（最多 {maxPages} 页）</button>
      )}

      {err && <div className="alert err" style={{ marginTop: 12 }}>{err}</div>}

      <div className="rb-footbar">
        <div className={`rb-save-status ${saveState}`}>{statusText}</div>
        <div className="rb-actions">
          <button type="button" className="btn" disabled={busy} onClick={() => void regenOutline()}>↻ 重新生成大纲</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void saveNow()}>保存大纲</button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void generate()}>
            {busy ? '处理中…' : `开始生成图文（${draft.pages.length} 页）`}
          </button>
        </div>
      </div>
    </>
  )
}
