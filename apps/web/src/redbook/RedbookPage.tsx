/** 红绿书爆款图文生成器（docs/15）· 工作台主页面：输入 → 大纲 → 生成 → 结果 → 历史。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { clearAssetUrlCache } from './assetCache'
import { emitPagesToCanvas, errText, redbookApi } from './api'
import { clearLastSessionId, loadDraft, loadLastSessionId, saveLastSessionId } from './store'
import GeneratingStage from './GeneratingStage'
import HistoryDrawer from './HistoryDrawer'
import InputStage from './InputStage'
import OutlineStage from './OutlineStage'
import ResultStage from './ResultStage'
import StageBar from './StageBar'
import type { RedbookDraft, RedbookMeta, RedbookSession } from './types'
import './redbook.css'

function makeDefaultDraft(meta: RedbookMeta | null): RedbookDraft {
  return {
    topic: '',
    pageCount: meta?.pageCount.default ?? 5,
    stylePreset: meta?.defaultStyle || meta?.styles?.[0]?.id || 'fresh',
    referenceAssetIds: [],
  }
}

function eventAtOrAfter(createdAt: string, startedMs: number): boolean {
  const ts = Date.parse(createdAt)
  if (Number.isNaN(ts)) return true
  return ts >= startedMs - 3000
}

export default function RedbookPage() {
  const [meta, setMeta] = useState<RedbookMeta | null>(null)
  const metaRef = useRef<RedbookMeta | null>(null)
  metaRef.current = meta

  const [session, setSession] = useState<RedbookSession | null>(null)
  const sessionRef = useRef<RedbookSession | null>(null)
  const [booted, setBooted] = useState(false)
  const [showInput, setShowInput] = useState(false)
  const [inputSeed, setInputSeed] = useState(0)
  const [inputInitial, setInputInitial] = useState<RedbookDraft>(() => loadDraft() || makeDefaultDraft(null))

  const [err, setErr] = useState('')
  const [notice, setNotice] = useState('')
  const noticeTimer = useRef<number | null>(null)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const actionBusyRef = useRef(false)
  const [cancelling, setCancelling] = useState(false)
  const cancellingRef = useRef(false)

  const [contentBusy, setContentBusy] = useState(false)
  const contentBusyRef = useRef(false)
  const contentStartRef = useRef(0)
  const [contentError, setContentError] = useState('')

  const pollUntilRef = useRef(0)

  const markContentBusy = useCallback((v: boolean) => {
    contentBusyRef.current = v
    setContentBusy(v)
  }, [])

  const notify = useCallback((msg: string) => {
    setNotice(msg)
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(''), 3200)
  }, [])

  /* 启动：加载元数据 + 恢复上次会话 */
  useEffect(() => {
    let alive = true
    const boot = async () => {
      try {
        const m = await redbookApi.meta()
        if (alive) setMeta(m)
      } catch {
        /* 元数据失败时前端按默认风格（fresh）继续 */
      }
      const lastId = loadLastSessionId()
      if (lastId) {
        try {
          const s = await redbookApi.getSession(lastId)
          if (alive) {
            sessionRef.current = s
            setSession(s)
            setShowInput(false)
            pollUntilRef.current = Date.now() + 2500
          }
        } catch {
          clearLastSessionId()
        }
      }
      if (alive) setBooted(true)
    }
    void boot()
    return () => { alive = false }
  }, [])

  /* 离开工作台清理图片缓存与定时器 */
  useEffect(() => {
    return () => {
      clearAssetUrlCache()
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    }
  }, [])

  const refresh = useCallback(async (id?: string): Promise<RedbookSession | null> => {
    const sid = id || sessionRef.current?.id
    if (!sid) return null
    try {
      const fresh = await redbookApi.getSession(sid)
      if (sessionRef.current?.id === sid) {
        sessionRef.current = fresh
        setSession(fresh)
      }
      return fresh
    } catch {
      return null
    }
  }, [])

  /* 轮询：仅在运行态或本地触发后的短时间内请求 */
  useEffect(() => {
    const id = session?.id
    if (!id) return
    const tick = async () => {
      const s = sessionRef.current
      if (!s || s.id !== id) return
      const busy = s.stage === 'planning'
        || s.stage === 'generating'
        || s.status === 'running'
        || s.generating === true
        || s.contentRunning === true
        || contentBusyRef.current
        || s.pages.some(p => p.status === 'generating' || p.status === 'qa')
        || Date.now() < pollUntilRef.current
      if (!busy) return
      const fresh = await refresh(id)
      if (!fresh) return
      if (contentBusyRef.current && !fresh.contentRunning) {
        try {
          const ev = await redbookApi.events(id, 200)
          const started = contentStartRef.current
          const terminal = [...ev.events].reverse().find(e =>
            (e.event === 'content_done' || e.event === 'content_failed')
            && eventAtOrAfter(e.createdAt, started))
          if (terminal) {
            markContentBusy(false)
            if (terminal.event === 'content_failed') {
              const msg = String((terminal.data as { error?: string } | undefined)?.error || '文案生成失败')
              setContentError(msg)
            } else {
              setContentError('')
              void refresh(id)
            }
          } else if (Date.now() - started > 150000) {
            markContentBusy(false)
            setContentError('文案生成超时，请重试')
          }
        } catch {
          /* 网络抖动：下次轮询继续 */
        }
      }
    }
    const timer = window.setInterval(() => { void tick() }, 1500)
    return () => window.clearInterval(timer)
  }, [session?.id, refresh, markContentBusy])

  const handleCreated = useCallback((s: RedbookSession) => {
    sessionRef.current = s
    setSession(s)
    saveLastSessionId(s.id)
    setShowInput(false)
    setErr('')
    setNotice('')
    markContentBusy(false)
    setContentError('')
    pollUntilRef.current = Date.now() + 5000
  }, [markContentBusy])

  const openSession = useCallback(async (id: string) => {
    const s = await redbookApi.getSession(id)
    sessionRef.current = s
    setSession(s)
    saveLastSessionId(id)
    markContentBusy(false)
    setContentError('')
    setErr('')
    setShowInput(false)
    setHistoryOpen(false)
    pollUntilRef.current = Date.now() + 2500
  }, [markContentBusy])

  const handleNew = useCallback(() => {
    setErr('')
    setNotice('')
    setInputInitial(loadDraft() || makeDefaultDraft(metaRef.current))
    setInputSeed(n => n + 1)
    setShowInput(true)
  }, [])

  const handleEditInput = useCallback(() => {
    const s = sessionRef.current
    if (!s) return
    setInputInitial({
      topic: s.topic,
      pageCount: s.pageCount,
      stylePreset: s.stylePreset,
      referenceAssetIds: [...(s.referenceAssetIds || [])].slice(0, 4),
    })
    setInputSeed(n => n + 1)
    setShowInput(true)
  }, [])

  const handleDeleted = useCallback((id: string) => {
    if (sessionRef.current?.id !== id) return
    sessionRef.current = null
    setSession(null)
    clearLastSessionId()
    setShowInput(true)
    setInputInitial(makeDefaultDraft(metaRef.current))
    setInputSeed(n => n + 1)
  }, [])

  const handlePatched = useCallback((s: RedbookSession) => {
    if (sessionRef.current?.id !== s.id) return
    sessionRef.current = s
    setSession(s)
  }, [])

  /* 大纲页 → 开始生成（错误抛回 OutlineStage 展示） */
  const startGenerate = useCallback(async () => {
    const s = sessionRef.current
    if (!s || actionBusyRef.current) return
    actionBusyRef.current = true
    setActionBusy(true)
    try {
      await redbookApi.generate(s.id, { force: false })
      pollUntilRef.current = Date.now() + 7000
      await refresh(s.id)
    } finally {
      actionBusyRef.current = false
      setActionBusy(false)
    }
  }, [refresh])

  const regenerateOutline = useCallback(async () => {
    const s = sessionRef.current
    if (!s) return
    await redbookApi.retryOutline(s.id)
    const next: RedbookSession = { ...s, stage: 'planning', status: 'running', error: '', content: null }
    sessionRef.current = next
    setSession(next)
    setContentError('')
    pollUntilRef.current = Date.now() + 7000
  }, [])

  const retryOutline = useCallback(async () => {
    const s = sessionRef.current
    if (!s || actionBusyRef.current) return
    actionBusyRef.current = true
    setActionBusy(true)
    setErr('')
    try {
      await redbookApi.retryOutline(s.id)
      pollUntilRef.current = Date.now() + 7000
      await refresh(s.id)
    } catch (e) {
      setErr(errText(e))
    } finally {
      actionBusyRef.current = false
      setActionBusy(false)
    }
  }, [refresh])

  const runGeneration = useCallback(async (mode: 'missing' | 'all' | 'single', idx?: number) => {
    const s = sessionRef.current
    if (!s || actionBusyRef.current) return
    actionBusyRef.current = true
    setActionBusy(true)
    setErr('')
    try {
      if (mode === 'missing') await redbookApi.generate(s.id, { force: false })
      else if (mode === 'all') await redbookApi.generate(s.id, { force: true })
      else if (idx !== undefined) await redbookApi.regenerate(s.id, idx)
      pollUntilRef.current = Date.now() + 7000
      await refresh(s.id)
    } catch (e) {
      setErr(errText(e))
    } finally {
      actionBusyRef.current = false
      setActionBusy(false)
    }
  }, [refresh])

  const handleCancel = useCallback(async () => {
    const s = sessionRef.current
    if (!s || cancellingRef.current) return
    cancellingRef.current = true
    setCancelling(true)
    setErr('')
    try {
      await redbookApi.cancel(s.id)
      pollUntilRef.current = Date.now() + 5000
      await refresh(s.id)
    } catch (e) {
      setErr(errText(e))
    } finally {
      cancellingRef.current = false
      setCancelling(false)
    }
  }, [refresh])

  const startContent = useCallback(async () => {
    const s = sessionRef.current
    if (!s || contentBusyRef.current) return
    setContentError('')
    contentStartRef.current = Date.now()
    markContentBusy(true)
    pollUntilRef.current = Date.now() + 7000
    try {
      await redbookApi.generateContent(s.id)
    } catch (e) {
      markContentBusy(false)
      setContentError(errText(e))
    }
  }, [markContentBusy])

  const sendCanvas = useCallback(() => {
    const s = sessionRef.current
    if (!s) return
    const n = emitPagesToCanvas(s)
    if (!n) {
      notify('还没有可发射的页面，请先生成图片')
      return
    }
    notify(`已发射 ${n} 页到画布并全部选中，打开画布即可看到`)
  }, [notify])

  const pages = session?.pages || []

  const view = useMemo(() => {
    if (!booted) return 'boot' as const
    if (showInput || !session) return 'input' as const
    if (session.stage === 'planning') return 'planning' as const
    if (session.stage === 'outline') return 'outline' as const
    if (session.stage === 'generating') return 'generating' as const
    /* 大纲失败（含重试大纲失败）时旧页面可能仍在库中，统一走失败页，避免误入结果页 */
    if (session.stage === 'failed') return 'outline-failed' as const
    if (pages.length === 0) return 'outline-failed' as const
    return 'result' as const
  }, [booted, showInput, session, pages.length])

  const stageIndex = view === 'input' || view === 'planning' ? 0
    : view === 'outline' || view === 'outline-failed' ? 1
      : view === 'generating' ? 2
        : 3

  const contentBusyView = contentBusy || !!session?.contentRunning

  return (
    <div className="rb-page">
      <div className="rb-head">
        <div>
          <div className="rb-eyebrow">REDBOOK STUDIO</div>
          <h1>红绿书爆款图文</h1>
          <div className="rb-sub">一句话策划大纲 · 封面优先自动配图 · 一键发射到画布</div>
        </div>
        <div className="rb-actions">
          <button type="button" className="btn" onClick={() => setHistoryOpen(true)}>🕘 历史会话</button>
          <button type="button" className="btn btn-primary" onClick={handleNew}>＋ 新建</button>
        </div>
      </div>

      <StageBar active={stageIndex} />

      {err && (
        <div className="alert err rb-alert-row">
          <span>{err}</span>
          <button type="button" className="rb-mini-btn" onClick={() => setErr('')}>知道了</button>
        </div>
      )}
      {notice && <div className="rb-notice">{notice}</div>}

      {view === 'boot' && (
        <div className="rb-card rb-center">
          <div className="rb-spinner" />
          <div className="muted">正在加载红绿书工作台…</div>
        </div>
      )}

      {view === 'input' && (
        <InputStage
          key={`input-${inputSeed}`}
          meta={meta}
          initial={inputInitial}
          hasSession={!!session}
          onCreated={handleCreated}
          onCancel={() => setShowInput(false)}
        />
      )}

      {view === 'planning' && session && (
        <div className="rb-card rb-center">
          <div className="rb-spinner" />
          <div style={{ fontWeight: 600 }}>AI 正在策划爆款大纲…</div>
          <div className="muted small">主题：{session.topic}</div>
          <div className="muted small">通常 10–40 秒，完成后可编辑标题、页面顺序与配图建议</div>
        </div>
      )}

      {view === 'outline-failed' && session && (
        <div className="rb-card rb-center">
          <div style={{ fontSize: 28 }}>⚠</div>
          <div style={{ fontWeight: 600 }}>大纲生成失败</div>
          <div className="rb-err-text">{session.error || '未知错误'}</div>
          <div className="rb-actions" style={{ justifyContent: 'center', marginTop: 6 }}>
            <button type="button" className="btn btn-primary" disabled={actionBusy} onClick={() => void retryOutline()}>
              {actionBusy ? '重试中…' : '重试生成大纲'}
            </button>
            <button type="button" className="btn" onClick={handleEditInput}>修改输入</button>
          </div>
          <div className="muted small">也可点击右上角「＋ 新建」重新开始</div>
        </div>
      )}

      {view === 'outline' && session && (
        <OutlineStage
          key={`outline-${session.id}`}
          session={session}
          meta={meta}
          onPatched={handlePatched}
          onStartGenerate={startGenerate}
          onRegenerateOutline={regenerateOutline}
        />
      )}

      {view === 'generating' && session && (
        <GeneratingStage
          session={session}
          cancelling={cancelling}
          onCancel={() => void handleCancel()}
        />
      )}

      {view === 'result' && session && (
        <ResultStage
          session={session}
          meta={meta}
          contentBusy={contentBusyView}
          contentError={contentError}
          actionBusy={actionBusy}
          onRegenerate={idx => void runGeneration('single', idx)}
          onRegenerateAll={() => void runGeneration('all')}
          onGenerateMissing={() => void runGeneration('missing')}
          onGenerateContent={() => void startContent()}
          onSendCanvas={sendCanvas}
          onNotice={notify}
        />
      )}

      <HistoryDrawer
        open={historyOpen}
        currentId={session?.id || ''}
        meta={meta}
        onClose={() => setHistoryOpen(false)}
        onOpen={openSession}
        onNew={() => { setHistoryOpen(false); handleNew() }}
        onDeleted={handleDeleted}
      />
    </div>
  )
}
