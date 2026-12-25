/** 对话批量任务 · 运行进度卡（实时进度 / 取消 / 重试失败项 / 打开输出文件夹）。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { cancelBatchRun, getBatchRun, retryBatchRun, type BatchRun, type BatchRunItem } from './api'

const RUN_STATUS: Record<string, { text: string; cls: string }> = {
  running: { text: '运行中', cls: '' },
  completed: { text: '已完成', cls: 'ok' },
  partial: { text: '部分完成', cls: 'warn' },
  failed: { text: '生成失败', cls: 'err' },
  cancelled: { text: '已取消', cls: 'muted' },
  paused: { text: '已暂停（应用重启中断）', cls: 'warn' },
}
const ITEM_STATUS: Record<string, { text: string; cls: string }> = {
  pending: { text: '等待中', cls: 'muted' },
  running: { text: '生成中', cls: '' },
  ok: { text: '已完成', cls: 'ok' },
  failed: { text: '失败', cls: 'err' },
  cancelled: { text: '已取消', cls: 'muted' },
}
const ITEM_ORDER = ['running', 'failed', 'ok', 'pending', 'cancelled']

function errText(e: unknown): string {
  const s = String((e as Error)?.message || e || '操作失败')
  try {
    const parsed = JSON.parse(s.replace(/^[\s\S]*?\{/, '{'))
    if (parsed && typeof parsed.detail === 'string') return parsed.detail
  } catch { /* ignore */ }
  return s.startsWith('Error:') ? s.slice(6).trim() : s
}

export default function AutoRunCard({ runId, onChanged, onStatus }: {
  runId: string
  onChanged?: (run: BatchRun | null) => void
  onStatus?: (status: string) => void
}) {
  const [run, setRun] = useState<BatchRun | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [expand, setExpand] = useState(false)
  const aliveRef = useRef(true)
  const lastStatusRef = useRef('')

  useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false } }, [])

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const r = await getBatchRun(runId)
      if (!aliveRef.current) return
      setRun(r)
    } catch (e) {
      if (aliveRef.current && !silent) setErr(errText(e))
    } finally {
      if (aliveRef.current && !silent) setLoading(false)
    }
  }, [runId])

  useEffect(() => { void load() }, [load])

  const running = run?.status === 'running'
  useEffect(() => {
    if (!running) return
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true)
    }, 1800)
    return () => window.clearInterval(timer)
  }, [running, load])

  useEffect(() => { onChanged?.(run) }, [run]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const st = run?.status || ''
    if (st && st !== lastStatusRef.current) {
      lastStatusRef.current = st
      onStatus?.(st)
    }
  }, [run?.status]) // eslint-disable-line react-hooks/exhaustive-deps

  const cancel = async () => {
    if (!run) return
    if (!window.confirm('取消当前批量生成？正在进行的主题会尽快中断，未开始的主题不会再生成。')) return
    setBusy(true); setErr('')
    try {
      const r = await cancelBatchRun(run.id)
      if (aliveRef.current) setRun(r)
    } catch (e) {
      if (aliveRef.current) setErr(errText(e))
    } finally {
      if (aliveRef.current) setBusy(false)
    }
  }

  const retry = async () => {
    if (!run) return
    setBusy(true); setErr('')
    try {
      const r = await retryBatchRun(run.id)
      if (!aliveRef.current) return
      setRun(r)
      setTimeout(() => { if (aliveRef.current) void load(true) }, 400)
    } catch (e) {
      if (aliveRef.current) setErr(errText(e))
    } finally {
      if (aliveRef.current) setBusy(false)
    }
  }

  const openFolder = async () => {
    if (!run?.outputRoot) return
    try {
      await invoke('cx_open_folder', { path: run.outputRoot })
    } catch (e) {
      setErr(errText(e) || '无法打开文件夹')
    }
  }

  const progress = run?.progress || { total: 0, pending: 0, running: 0, ok: 0, failed: 0, cancelled: 0 }
  const finishedCount = progress.ok + progress.failed + progress.cancelled
  const percent = progress.total > 0 ? Math.min(100, Math.round((finishedCount / progress.total) * 100)) : 0
  const retryable = progress.failed + progress.cancelled + (run?.status === 'paused' ? progress.pending : 0)

  const shownItems = useMemo<BatchRunItem[]>(() => {
    const items = run?.items || []
    if (expand) return items
    const picked = new Map<string, BatchRunItem>()
    for (const it of items) {
      if (it.status === 'running' || it.status === 'failed') picked.set(it.id, it)
    }
    for (const it of items.slice(-8)) picked.set(it.id, it)
    return Array.from(picked.values()).sort((a, b) => a.seq - b.seq)
  }, [run?.items, expand])

  if (loading && !run) {
    return (
      <div className="msg msg-ai"><div className="msg-bubble msg-card auto-card run-card">
        <div className="auto-card-head"><b>⚡ 贴纸图批量生成</b><span className="auto-badge">加载中…</span></div>
      </div></div>
    )
  }
  if (!run) {
    return (
      <div className="msg msg-ai"><div className="msg-bubble msg-card auto-card run-card">
        <div className="auto-card-head"><b>⚡ 贴纸图批量生成</b><span className="auto-badge err">加载失败</span></div>
        {err && <div className="auto-card-err">{err}</div>}
      </div></div>
    )
  }

  const st = RUN_STATUS[run.status] || { text: run.status, cls: '' }
  const orderedItems = [...shownItems].sort((a, b) => {
    const ra = ITEM_ORDER.indexOf(a.status), rb = ITEM_ORDER.indexOf(b.status)
    if (ra !== rb && !expand) return ra - rb
    return a.seq - b.seq
  })

  return (
    <div className="msg msg-ai"><div className="msg-bubble msg-card auto-card run-card">
      <div className="auto-card-head">
        <b>⚡ 贴纸图批量生成</b>
        <span className={`auto-badge ${st.cls}`}>{st.text}</span>
      </div>

      <div className="auto-progress-row">
        <div className="auto-progress-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <div className={`auto-progress-fill ${run.status === 'failed' ? 'err' : ''}`} style={{ width: `${percent}%` }} />
        </div>
        <span className="auto-progress-num">{finishedCount}/{progress.total}</span>
      </div>
      <div className="auto-stats">
        <span className="ok">成功 {progress.ok}</span>
        <span className={progress.failed ? 'err' : ''}>失败 {progress.failed}</span>
        <span>进行中 {progress.running}</span>
        <span>等待 {progress.pending}</span>
        {progress.cancelled > 0 && <span>已取消 {progress.cancelled}</span>}
        {run.usageSummary && run.usageSummary.calls > 0 && (
          <span className="muted">算力调用 {run.usageSummary.calls} 次 · ✧ {run.usageSummary.display}</span>
        )}
      </div>

      {run.outputRoot && (
        <div className="auto-output-line">
          <span className="auto-output-label">输出目录</span>
          <span className="auto-output-path" title={run.outputRoot}>{run.outputRoot}</span>
          <button type="button" className="btn" disabled={busy} onClick={() => void openFolder()}>打开输出文件夹</button>
        </div>
      )}

      {err && <div className="auto-card-err">{err}</div>}
      {run.status === 'paused' && (
        <div className="auto-warn">上次运行因应用重启中断，已完成的主题不会重复生成；点「继续生成」只补跑剩余与中断的主题。</div>
      )}
      {run.status === 'partial' && (
        <div className="auto-warn">有 {progress.failed} 个主题失败，其它主题已成功导出；可点「重试失败项」只补跑失败主题。</div>
      )}

      {run.items.length > 0 && (
        <div className="auto-run-items">
          <div className="auto-run-items-head">
            <span>主题进度</span>
            {run.items.length > 8 && (
              <button type="button" className="auto-link" onClick={() => setExpand(v => !v)}>
                {expand ? '收起（仅显示失败与最近）' : `展开全部 ${run.items.length} 个主题`}
              </button>
            )}
          </div>
          <div className="auto-run-list">
            {orderedItems.map(it => {
              const ist = ITEM_STATUS[it.status] || { text: it.status, cls: '' }
              return (
                <div key={it.id} className={`auto-run-item ${it.status}`}>
                  <span className="auto-run-seq">{String(it.seq).padStart(3, '0')}</span>
                  <span className="auto-run-topic" title={it.topic}>{it.topic}</span>
                  <span className={`auto-run-state ${ist.cls}`}>{ist.text}</span>
                  {it.status === 'ok' && <span className="auto-run-meta">{it.imagesOk} 张</span>}
                  {it.status === 'failed' && it.error && (
                    <span className="auto-run-err" title={it.error}>{it.error}</span>
                  )}
                </div>
              )
            })}
          </div>
          {!expand && run.items.length > 8 && (
            <div className="muted small">仅显示进行中 / 失败与最近 8 个主题。</div>
          )}
        </div>
      )}

      <div className="auto-actions">
        {run.status === 'running' && (
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void cancel()}>
            {busy ? '处理中…' : '取消生成'}
          </button>
        )}
        {run.status !== 'running' && retryable > 0 && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void retry()}>
            {busy ? '处理中…' : run.status === 'paused' ? '继续生成' : `重试失败/取消项（${retryable}）`}
          </button>
        )}
        {run.status === 'completed' && (
          <span className="auto-done-hint">全部主题已生成并写入本地目录，可直接打开输出文件夹查看。</span>
        )}
      </div>
    </div></div>
  )
}
