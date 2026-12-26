/** 对话批量任务 · 参数确认卡（清单预览 / 工作台自定义项 / 保存位置 / 确认开始）。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import {
  confirmAutoTask, detachAutoTask, getAutoTask, patchAutoTask,
  type AutoTask, type LabelBatchDraft,
} from './api'

const STAGE_TEXT: Record<string, string> = {
  await_file: '待上传清单',
  collecting: '待确认参数',
  confirming: '待确认参数',
  running: '已开始 · 生成中',
  done: '已完成',
  failed: '已结束',
  cancelled: '已取消',
}
const SHAPE_TEXT: Record<string, string> = { round: '圆形', square: '方形' }
const LANG_TEXT: Record<string, string> = { en: 'English', zh: '中文', bilingual: '中英' }

function errText(e: unknown): string {
  const s = String((e as Error)?.message || e || '操作失败')
  try {
    const parsed = JSON.parse(s.replace(/^.*?\{/, '{'))
    if (parsed && typeof parsed.detail === 'string') return parsed.detail
  } catch { /* ignore */ }
  return s.startsWith('Error:') ? s.slice(6).trim() : s
}

interface Props {
  taskId: string
  refreshTick?: number
  onChanged?: (t: AutoTask | null) => void
  onStarted?: () => void
}

export default function AutoTaskCard({ taskId, refreshTick = 0, onChanged, onStarted }: Props) {
  const [task, setTask] = useState<AutoTask | null>(null)
  const [draft, setDraft] = useState<LabelBatchDraft | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [expandTopics, setExpandTopics] = useState(false)
  const [customCat, setCustomCat] = useState('')
  const [customMotif, setCustomMotif] = useState('')
  const editingRef = useRef(false)
  const aliveRef = useRef(true)

  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const t = await getAutoTask(taskId)
      if (!aliveRef.current) return
      setTask(t)
      if (!editingRef.current) setDraft(t.draft)
      if (!silent) setErr('')
    } catch (e) {
      if (aliveRef.current && !silent) setErr(errText(e))
    } finally {
      if (aliveRef.current && !silent) setLoading(false)
    }
  }, [taskId])

  useEffect(() => { void load() }, [load, refreshTick])

  const active = !!task && ['await_file', 'collecting', 'confirming'].includes(task.stage)
  useEffect(() => {
    if (!active) return
    const timer = window.setInterval(() => {
      if (document.hidden || editingRef.current) return
      void load(true)
    }, 2600)
    return () => window.clearInterval(timer)
  }, [active, load])

  useEffect(() => { if (task) onChanged?.(task) }, [task]) // eslint-disable-line react-hooks/exhaustive-deps

  const patch = useCallback(async (partial: Partial<LabelBatchDraft>): Promise<boolean> => {
    if (!task || !draft) return false
    setBusy(true); setErr('')
    try {
      const updated = await patchAutoTask(task.id, partial)
      if (!aliveRef.current) return false
      setTask(updated)
      setDraft(updated.draft)
      return true
    } catch (e) {
      if (aliveRef.current) setErr(errText(e))
      return false
    } finally {
      if (aliveRef.current) setBusy(false)
    }
  }, [task, draft])

  const setLocal = (key: keyof LabelBatchDraft, value: string | number) => {
    setDraft(prev => (prev ? { ...prev, [key]: value } as LabelBatchDraft : prev))
  }

  const commitText = (key: keyof LabelBatchDraft) => {
    if (!task || !draft) return
    if (draft[key] === task.draft[key]) return
    void patch({ [key]: draft[key] } as Partial<LabelBatchDraft>)
  }

  const commitNumber = (key: 'sceneCount' | 'designCount' | 'concurrency', raw: string) => {
    if (!task || !draft) return
    if (raw.trim() === '') { setDraft(task.draft); return }
    const n = Number(raw)
    if (!Number.isFinite(n)) { setDraft(task.draft); return }
    const min = key === 'sceneCount' ? 0 : 1
    const max = key === 'sceneCount' ? 30 : 3
    const next = Math.max(min, Math.min(max, Math.round(n)))
    if (next === task.draft[key]) { setDraft(task.draft); return }
    setDraft(prev => (prev ? { ...prev, [key]: next } as LabelBatchDraft : prev))
    void patch({ [key]: next } as Partial<LabelBatchDraft>)
  }

  const toggleList = (key: 'categories' | 'motifs', token: string) => {
    if (!draft) return
    const cur = draft[key] || []
    const next = cur.includes(token) ? cur.filter(x => x !== token) : [...cur, token]
    setDraft(prev => (prev ? { ...prev, [key]: next } as LabelBatchDraft : prev))
    void patch({ [key]: next } as Partial<LabelBatchDraft>)
  }

  const addCustom = (key: 'categories' | 'motifs', raw: string) => {
    const token = raw.trim().slice(0, key === 'categories' ? 40 : 60)
    if (!token || !draft) return
    if ((draft[key] || []).includes(token)) return
    if ((draft[key] || []).length >= (key === 'categories' ? 12 : 24)) {
      setErr(key === 'categories' ? '目标品类最多 12 个' : '装饰元素最多 24 个')
      return
    }
    if (key === 'categories') setCustomCat(''); else setCustomMotif('')
    const next = [...(draft[key] || []), token]
    setDraft(prev => (prev ? { ...prev, [key]: next } as LabelBatchDraft : prev))
    void patch({ [key]: next } as Partial<LabelBatchDraft>)
  }

  const pickFolder = async () => {
    try {
      const picked = await openDialog({
        title: '选择批量生成图片保存文件夹',
        directory: true,
        multiple: false,
      })
      const dir = Array.isArray(picked) ? picked[0] : picked
      if (dir) await patch({ outputDir: dir })
    } catch {
      setErr('当前环境无法打开文件夹选择框，请直接填写绝对路径')
    }
  }

  const confirm = async () => {
    if (!task || !draft) return
    setBusy(true); setErr('')
    try {
      const res = await confirmAutoTask(task.id, draft.outputDir || undefined)
      if (!aliveRef.current) return
      setTask(res.task)
      onStarted?.()
    } catch (e) {
      if (aliveRef.current) setErr(errText(e))
    } finally {
      if (aliveRef.current) setBusy(false)
    }
  }

  const detach = async () => {
    if (!task) return
    if (!window.confirm('解除当前批量任务？清单与已填参数会被清除，不会生成任何图片。')) return
    setBusy(true); setErr('')
    try {
      await detachAutoTask(task.id)
      if (!aliveRef.current) return
      setTask(prev => (prev ? { ...prev, stage: 'cancelled' } : prev))
      onChanged?.(null)
      onStarted?.()
    } catch (e) {
      if (aliveRef.current) setErr(errText(e))
    } finally {
      if (aliveRef.current) setBusy(false)
    }
  }

  const categoryOptions = useMemo(() => {
    const base = (task?.meta?.categories || []).map(c => ({ token: c.id, name: c.name }))
    const seen = new Set(base.map(x => x.token))
    for (const t of draft?.categories || []) {
      if (!seen.has(t)) { seen.add(t); base.push({ token: t, name: t }) }
    }
    return base
  }, [task?.meta, draft?.categories])

  const motifOptions = useMemo(() => {
    const base = (task?.meta?.motifs || []).map(m => ({ token: m.id, name: m.name }))
    const seen = new Set(base.map(x => x.token))
    for (const t of draft?.motifs || []) {
      if (!seen.has(t)) { seen.add(t); base.push({ token: t, name: t }) }
    }
    return base
  }, [task?.meta, draft?.motifs])

  if (loading && !task) {
    return (
      <div className="msg msg-ai"><div className="msg-bubble msg-card auto-card">
        <div className="auto-card-head"><b>📦 对话批量任务 · 贴纸图定制</b><span className="auto-badge">加载中…</span></div>
      </div></div>
    )
  }
  if (!task || !draft) {
    return (
      <div className="msg msg-ai"><div className="msg-bubble msg-card auto-card">
        <div className="auto-card-head"><b>📦 对话批量任务</b><span className="auto-badge">已解除</span></div>
        {err && <div className="auto-card-err">{err}</div>}
      </div></div>
    )
  }

  const stageText = STAGE_TEXT[task.stage] || task.stage
  const inactive = !active
  const headOnly = Number(draft.sceneCount) === 0
  const designN = Math.max(1, Number(draft.designCount) || 1)
  const sceneEffective = headOnly ? 0 : Math.max(2, Number(draft.sceneCount) || 5)
  const perTopic = designN * (headOnly ? 1 : 1 + sceneEffective)
  const estCalls = task.topicsCount * perTopic
  const topics = task.topics || []
  const sceneLocked = busy || headOnly

  if (inactive) {
    const doneLike = ['done', 'running'].includes(task.stage)
    return (
      <div className="msg msg-ai"><div className="msg-bubble msg-card auto-card auto-card-done">
        <div className="auto-card-head">
          <b>📦 对话批量任务 · 贴纸图定制</b>
          <span className={`auto-badge ${doneLike ? 'ok' : task.stage === 'cancelled' ? 'muted' : 'warn'}`}>
            {doneLike ? '已开始生成' : task.stage === 'cancelled' ? '已解除/取消' : '已中断/结束'}
          </span>
        </div>
        <div className="auto-card-summary">
          {task.sourceName ? `${task.sourceName} · ` : ''}{task.topicsCount} 个主题 · 每主题 {designN} 款
          {headOnly ? '贴纸头图（仅头图，不生成场景图）' : `设计图 + ${sceneEffective} 张场景/标注图`}
        </div>
        <div className="muted small">
          {task.stage === 'running' || task.stage === 'done'
            ? '生成进度、取消/重试与导出目录见下方运行卡片。'
            : '运行卡片中可查看结果，或点「继续生成 / 重试失败项」补跑。'}
        </div>
      </div></div>
    )
  }

  return (
    <div className="msg msg-ai"><div className="msg-bubble msg-card auto-card">
      <div className="auto-card-head">
        <b>📦 对话批量任务 · 贴纸图定制</b>
        <span className={`auto-badge ${active ? '' : 'ok'}`}>{stageText}</span>
      </div>

      {/* 清单区 */}
      <div className="auto-section">
        <div className="auto-sec-title">1. 主题清单（一行一个主题）</div>
        {task.topicsCount === 0 ? (
          <div className="auto-upload-hint">
            还未上传清单。点输入框「＋ → 添加本地文件」上传 <b>.txt</b> 或 <b>.md</b> 文件（一行一个主题，最多 500 行，单行 ≤120 字）。
          </div>
        ) : (
          <>
            <div className="auto-file-row">
              <span className="auto-file-name" title={task.sourceName}>📄 {task.sourceName || '清单文件'}</span>
              <span className="auto-file-count">共 {task.topicsCount} 个主题</span>
            </div>
            <ol className={`auto-topic-list ${expandTopics ? 'open' : ''}`}>
              {(expandTopics ? topics : topics.slice(0, 6)).map((t, i) => (
                <li key={`${i}-${t}`}><span className="auto-topic-seq">{i + 1}.</span>{t}</li>
              ))}
            </ol>
            {topics.length > 6 && (
              <button type="button" className="auto-link" onClick={() => setExpandTopics(v => !v)}>
                {expandTopics ? '收起清单' : `展开全部 ${topics.length} 条`}
              </button>
            )}
          </>
        )}
      </div>

      {err && <div className="auto-card-err">{err}</div>}

      {/* 参数区 */}
      <div className="auto-section">
        <div className="auto-sec-title">2. 生成参数（可卡片编辑，也可直接对话让我改）</div>
        <div className="auto-grid">
          <label className="auto-field">
            <span>每主题设计稿数量</span>
            <select className="select" value={draft.designCount} disabled={busy}
              onChange={e => void patch({ designCount: Number(e.target.value) })}>
              {[1, 2, 3].map(n => <option key={n} value={n}>{n} 款</option>)}
            </select>
          </label>
          <label className="auto-field">
            <span>场景图数量（0 = 仅生成头图）</span>
            <input className="input" type="number" min={0} max={30} value={draft.sceneCount} disabled={busy}
              onFocus={() => { editingRef.current = true }}
              onBlur={e => { editingRef.current = false; commitNumber('sceneCount', e.target.value) }}
              onChange={e => setLocal('sceneCount', e.target.value === '' ? ('' as unknown as number) : Number(e.target.value))}
            />
            <small className="muted">
              {headOnly
                ? '填 0 = 仅批量生成贴纸头图；不生成场景图 / 图3 / 图4，下方场景参数已停用'
                : `生效张数 = max(2, ${draft.sceneCount || 0})；图3/图4 必备且最先完成。填 0 可只生成头图`}
            </small>
          </label>
          <label className={`auto-field ${headOnly ? 'off' : ''}`}>
            <span>适用场景</span>
            <input className="input" maxLength={300} value={draft.scenePrompt} placeholder={headOnly ? '仅生成头图，无需填写' : '例如：客厅、书房、办公室、厨房台面…'}
              disabled={sceneLocked}
              onFocus={() => { editingRef.current = true }}
              onBlur={() => { editingRef.current = false; if (!sceneLocked) commitText('scenePrompt') }}
              onChange={e => setLocal('scenePrompt', e.target.value)}
            />
          </label>
          <label className={`auto-field ${headOnly ? 'off' : ''}`}>
            <span>应用物料 / 材质 / 材料</span>
            <input className="input" maxLength={300} value={draft.applyScene} placeholder={headOnly ? '仅生成头图，无需填写' : '例如：贴杯子、书本、牛皮纸袋、礼品盒…'}
              disabled={sceneLocked}
              onFocus={() => { editingRef.current = true }}
              onBlur={() => { editingRef.current = false; if (!sceneLocked) commitText('applyScene') }}
              onChange={e => setLocal('applyScene', e.target.value)}
            />
          </label>
          <label className={`auto-field ${headOnly ? 'off' : ''}`}>
            <span>图3规格尺寸</span>
            <input className="input" maxLength={160} value={draft.fig3Spec}
              disabled={sceneLocked}
              onFocus={() => { editingRef.current = true }}
              onBlur={() => { editingRef.current = false; if (!sceneLocked) commitText('fig3Spec') }}
              onChange={e => setLocal('fig3Spec', e.target.value)}
            />
          </label>
          <label className={`auto-field ${headOnly ? 'off' : ''}`}>
            <span>图4规格尺寸</span>
            <input className="input" maxLength={160} value={draft.fig4Spec}
              disabled={sceneLocked}
              onFocus={() => { editingRef.current = true }}
              onBlur={() => { editingRef.current = false; if (!sceneLocked) commitText('fig4Spec') }}
              onChange={e => setLocal('fig4Spec', e.target.value)}
            />
          </label>
          <label className="auto-field">
            <span>贴纸形状</span>
            <select className="select" value={draft.shape} disabled={busy}
              onChange={e => void patch({ shape: e.target.value as 'round' | 'square' })}>
              <option value="round">{SHAPE_TEXT.round}</option>
              <option value="square">{SHAPE_TEXT.square}</option>
            </select>
          </label>
          <label className="auto-field">
            <span>文字语言</span>
            <select className="select" value={draft.language} disabled={busy}
              onChange={e => void patch({ language: e.target.value as 'en' | 'zh' | 'bilingual' })}>
              {Object.entries(LANG_TEXT).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label className="auto-field auto-span-2">
            <span>补充要求（每主题共用，可留空）</span>
            <input className="input" maxLength={2000} value={draft.promptExtra} placeholder="例如：西式复古、暖色、突出手工感…"
              disabled={busy}
              onFocus={() => { editingRef.current = true }}
              onBlur={() => { editingRef.current = false; commitText('promptExtra') }}
              onChange={e => setLocal('promptExtra', e.target.value)}
            />
          </label>
          <label className="auto-field">
            <span>同时处理主题数（并发）</span>
            <select className="select" value={draft.concurrency} disabled={busy}
              onChange={e => void patch({ concurrency: Number(e.target.value) })}>
              {[1, 2, 3].map(n => <option key={n} value={n}>{n} 个{n === 1 ? '（默认最稳）' : ''}</option>)}
            </select>
          </label>
        </div>

        <div className="auto-chip-block">
          <div className="auto-chip-title">目标品类（可多选，可自定义）</div>
          <div className="auto-chips">
            {categoryOptions.map(c => {
              const on = (draft.categories || []).includes(c.token)
              return (
                <button key={c.token} type="button" disabled={busy}
                  className={`auto-chip ${on ? 'on' : ''}`}
                  onClick={() => toggleList('categories', c.token)}>
                  {on ? '✓ ' : ''}{c.name}
                </button>
              )
            })}
          </div>
          <div className="auto-chip-add">
            <input className="input" maxLength={40} value={customCat} placeholder="自定义品类，如：宠物用品"
              onChange={e => setCustomCat(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustom('categories', customCat) } }} />
            <button type="button" className="btn" disabled={busy || !customCat.trim()}
              onClick={() => addCustom('categories', customCat)}>＋ 添加</button>
          </div>
        </div>

        <div className="auto-chip-block">
          <div className="auto-chip-title">装饰元素（可多选，可自定义）</div>
          <div className="auto-chips">
            {motifOptions.map(m => {
              const on = (draft.motifs || []).includes(m.token)
              return (
                <button key={m.token} type="button" disabled={busy}
                  className={`auto-chip ${on ? 'on' : ''}`}
                  onClick={() => toggleList('motifs', m.token)}>
                  {on ? '✓ ' : ''}{m.name}
                </button>
              )
            })}
          </div>
          <div className="auto-chip-add">
            <input className="input" maxLength={60} value={customMotif} placeholder="自定义装饰元素，如：麦穗边框"
              onChange={e => setCustomMotif(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustom('motifs', customMotif) } }} />
            <button type="button" className="btn" disabled={busy || !customMotif.trim()}
              onClick={() => addCustom('motifs', customMotif)}>＋ 添加</button>
          </div>
        </div>
      </div>

      {/* 保存位置 + 确认 */}
      <div className="auto-section">
        <div className="auto-sec-title">3. 保存位置</div>
        <div className="auto-output-row">
          <input className="input" readOnly value={draft.outputDir} placeholder="尚未选择保存文件夹" title={draft.outputDir} />
          <button type="button" className="btn" disabled={busy} onClick={() => void pickFolder()}>选择文件夹…</button>
          {task.meta?.defaultOutputDir && (
            <button type="button" className="btn" disabled={busy || draft.outputDir === task.meta.defaultOutputDir}
              title={task.meta.defaultOutputDir}
              onClick={() => void patch({ outputDir: task.meta?.defaultOutputDir || '' })}>用默认下载文件夹</button>
          )}
        </div>
        <div className="muted small">
          默认保存到本机「下载」文件夹；确认后会在其中创建 <span className="mono">CanvasX-贴纸图批量-日期-编号</span> 文件夹，每个主题一个子目录（图片 + manifest）+ 汇总文件。
        </div>
      </div>

      {headOnly ? (
        <div className="auto-estimate">
          共 <b>{task.topicsCount}</b> 个主题 · 每主题 <b>{designN}</b> 款贴纸头图（仅头图：不生成模糊背景主图副本 / 图3 / 图4 / 场景图，导出目录只保存头图 + manifest）· 预计生图调用约 <b>{estCalls}</b> 次
          {estCalls > 1000 && <div className="auto-warn">调用量较大（{estCalls} 次），建议先用少量主题试跑，确认效果后再全量生成。</div>}
        </div>
      ) : (
        <div className="auto-estimate">
          共 <b>{task.topicsCount}</b> 个主题 · 每主题 1 张模糊背景主图 + <b>{designN}</b> 款设计稿 + <b>{sceneEffective}</b> 张场景图（含图3/图4 必备标注图）· 预计生图调用约 <b>{estCalls}</b> 次
          {estCalls > 1000 && <div className="auto-warn">调用量较大（{estCalls} 次），建议先用少量主题试跑，确认效果后再全量生成。</div>}
        </div>
      )}

      <div className="auto-actions">
        <button type="button" className="btn" disabled={busy} onClick={() => void detach()}>解除任务</button>
        <button type="button" className="btn btn-primary"
          disabled={busy || task.topicsCount === 0 || !draft.outputDir.trim()}
          title={task.topicsCount === 0 ? '请先上传 txt / md 清单' : (!draft.outputDir.trim() ? '请先选择保存文件夹或使用默认下载文件夹' : '')}
          onClick={() => void confirm()}>
          {busy ? '处理中…' : `确认并开始批量生成（${task.topicsCount} 个主题）`}
        </button>
      </div>
      <div className="muted small auto-tip">
        💡 也可以直接在上方输入框用一句话改参数，例如：「场景图改成 5 张，适用场景客厅和书房，物料贴杯子和纸袋」；只需要头图就说「只要头图，不要场景图」（等价于场景图数量填 0）。确认无误后回复「确认开始」。
      </div>
    </div></div>
  )
}
