/** 贴纸图定制工作台（docs/16）· 批量任务台工作区二：设计贴纸头图 → 选稿及套图规划 → 套图生成 → 审核导图。 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog'
import { emitLabelToCanvas, errText, labelApi } from './api'
import { clearLabelImageCache } from './LabelImage'
import { clearDraft, clearLastJobId, defaultDraft, loadDraft, loadLastJobId, saveLastJobId } from './store'
import DesignStage from './DesignStage'
import HistoryDrawer from './HistoryDrawer'
import InputStage from './InputStage'
import RenderStage from './RenderStage'
import ReviewStage from './ReviewStage'
import { FALLBACK_META } from './types'
import type {
  LabelDesign, LabelDraft, LabelEvent, LabelImageItem, LabelJob, LabelMeta, LabelRenderConfig,
} from './types'
import './label.css'

const STEPS = ['设计贴纸头图', '选稿及套图规划', '套图生成', '审核导图']

export default function LabelBoard() {
  const [meta, setMeta] = useState<LabelMeta>(FALLBACK_META)
  const metaRef = useRef<LabelMeta>(FALLBACK_META)
  metaRef.current = meta

  const [job, setJob] = useState<LabelJob | null>(null)
  const jobRef = useRef<LabelJob | null>(null)
  const [booted, setBooted] = useState(false)
  const [showInput, setShowInput] = useState(false)
  const [inputSeed, setInputSeed] = useState(0)
  const [inputInitial, setInputInitial] = useState<LabelDraft>(() => loadDraft(FALLBACK_META) || defaultDraft(FALLBACK_META))
  const [editingJobId, setEditingJobId] = useState<string | null>(null)
  const [navMode, setNavMode] = useState<'auto' | 'design' | 'result'>('auto')
  const [events, setEvents] = useState<LabelEvent[]>([])

  const [err, setErr] = useState('')
  const [notice, setNotice] = useState('')
  const noticeTimer = useRef<number | null>(null)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const actionBusyRef = useRef(false)
  const [cancelling, setCancelling] = useState(false)
  const cancellingRef = useRef(false)
  const pollUntilRef = useRef(0)

  const setJobBoth = useCallback((j: LabelJob | null) => {
    jobRef.current = j
    setJob(j)
  }, [])

  const notify = useCallback((msg: string) => {
    setNotice(msg)
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(''), 4200)
  }, [])

  const loadEvents = useCallback(async (id?: string) => {
    const jid = id || jobRef.current?.id
    if (!jid) return
    try {
      const r = await labelApi.events(jid, 160)
      if (jobRef.current?.id === jid) setEvents(r.events || [])
    } catch { /* ignore */ }
  }, [])

  /* 启动：加载元数据 + 恢复上次任务 */
  useEffect(() => {
    let alive = true
    const boot = async () => {
      try {
        const m = await labelApi.meta()
        if (alive) {
          setMeta(m)
          metaRef.current = m
        }
      } catch {
        /* 元数据失败时用内置默认值 */
      }
      const lastId = loadLastJobId()
      if (lastId) {
        try {
          const j = await labelApi.getJob(lastId)
          if (alive) {
            setJobBoth(j)
            setShowInput(false)
            setNavMode('auto')
            pollUntilRef.current = Date.now() + 2500
            labelApi.events(lastId, 160).then(r => { if (alive) setEvents(r.events || []) }).catch(() => {})
          }
        } catch {
          clearLastJobId()
        }
      }
      if (alive) setBooted(true)
    }
    void boot()
    return () => { alive = false }
  }, [setJobBoth])

  useEffect(() => {
    return () => {
      clearLabelImageCache()
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current)
    }
  }, [])

  const refresh = useCallback(async (id?: string): Promise<LabelJob | null> => {
    const jid = id || jobRef.current?.id
    if (!jid) return null
    try {
      const fresh = await labelApi.getJob(jid)
      if (jobRef.current?.id === jid) setJobBoth(fresh)
      return fresh
    } catch {
      return null
    }
  }, [setJobBoth])

  /* 轮询：仅运行态或本地触发后的短时间内请求；同步拉取过程事件 */
  useEffect(() => {
    const id = job?.id
    if (!id) return
    const tick = async () => {
      const s = jobRef.current
      if (!s || s.id !== id) return
      const busy = s.stage === 'designing'
        || s.stage === 'rendering'
        || s.status === 'running'
        || s.running === true
        || s.designs.some(d => d.status === 'pending' || d.status === 'generating')
        || s.designs.some(d => d.images.some(im => im.status === 'pending' || im.status === 'generating' || im.status === 'qa'))
        || Date.now() < pollUntilRef.current
      if (!busy) return
      await refresh(id)
      await loadEvents(id)
    }
    const timer = window.setInterval(() => { void tick() }, 1500)
    return () => window.clearInterval(timer)
  }, [job?.id, refresh, loadEvents])

  const handleCreated = useCallback((j: LabelJob) => {
    setNavMode('auto')
    setEditingJobId(null)
    setEvents([])
    setJobBoth(j)
    saveLastJobId(j.id)
    setShowInput(false)
    setErr('')
    setNotice('')
    pollUntilRef.current = Date.now() + 8000
    void loadEvents(j.id)
  }, [setJobBoth, loadEvents])

  const openJob = useCallback(async (id: string) => {
    const j = await labelApi.getJob(id)
    setNavMode('auto')
    setEditingJobId(null)
    setEvents([])
    setJobBoth(j)
    saveLastJobId(id)
    setShowInput(false)
    setHistoryOpen(false)
    setErr('')
    pollUntilRef.current = Date.now() + 2500
    void loadEvents(id)
  }, [setJobBoth, loadEvents])

  const handleNew = useCallback(() => {
    setErr('')
    setNotice('')
    setNavMode('auto')
    setEditingJobId(null)
    setEvents([])
    /* 「新建」= 开启空白任务：清掉旧草稿，不复用上一次输入（否则在输入页点击看起来没反应） */
    clearDraft()
    setInputInitial(defaultDraft(metaRef.current))
    setInputSeed(n => n + 1)
    setShowInput(true)
    notify('已新建空白任务，填写后即可开始生成')
  }, [notify])

  /** 回退到第一步：可修改输入；生成中先取消当前任务；提交时复用原任务 ID 重新生成（保留历史素材库） */
  const backToInput = useCallback(async () => {
    const s = jobRef.current
    if (!s) {
      setInputInitial(defaultDraft(metaRef.current))
      setEditingJobId(null)
      setShowInput(true)
      return
    }
    const active = s.stage === 'designing' || s.stage === 'rendering'
      || s.status === 'running' || s.running === true
    if (active) {
      if (!window.confirm('当前任务仍在生成，返回第一步修改输入会先取消本次生成（已生成素材仍保留在资产库）。继续？')) return
      try {
        await labelApi.cancelJob(s.id)
        await refresh(s.id)
      } catch { /* ignore */ }
    }
    const latest = jobRef.current || s
    setInputInitial({
      topic: latest.topic,
      promptExtra: latest.promptExtra || '',
      category: latest.category,
      language: latest.language,
      designCount: latest.designCount,
      sceneCount: latest.sceneCount,
      outputSize: latest.outputSize,
      motifs: [...(latest.motifs || [])],
      shape: latest.shape === 'square' ? 'square' : 'round',
      referenceAssetIds: [...(latest.referenceAssetIds || [])].slice(0, 4),
    })
    setEditingJobId(latest.id)
    setInputSeed(n => n + 1)
    setShowInput(true)
    setNavMode('auto')
  }, [refresh])

  /** 从生成页 / 审核页回退到第二步（选稿及套图规划）；生成中先取消并保留已完成图片 */
  const backToDesign = useCallback(async () => {
    const s = jobRef.current
    if (!s) return
    if (s.stage === 'rendering' || s.status === 'running' || s.running === true) {
      try {
        await labelApi.cancelJob(s.id)
        await refresh(s.id)
      } catch { /* ignore */ }
    }
    setShowInput(false)
    setNavMode('design')
  }, [refresh])

  const backToResult = useCallback(() => {
    setShowInput(false)
    setNavMode('result')
  }, [])

  const handleDeleted = useCallback((id: string) => {
    if (jobRef.current?.id !== id) return
    setJobBoth(null)
    clearLastJobId()
    clearDraft()
    setNavMode('auto')
    setEditingJobId(null)
    setEvents([])
    setInputInitial(defaultDraft(metaRef.current))
    setInputSeed(n => n + 1)
    setShowInput(true)
  }, [setJobBoth])

  const runBusy = useCallback(async (fn: () => Promise<void>) => {
    if (actionBusyRef.current) return
    actionBusyRef.current = true
    setActionBusy(true)
    setErr('')
    try {
      await fn()
    } catch (e) {
      setErr(errText(e))
    } finally {
      actionBusyRef.current = false
      setActionBusy(false)
    }
  }, [])

  const toggleSelect = useCallback((d: LabelDesign) => {
    void runBusy(async () => {
      const s = jobRef.current
      if (!s) return
      const updated = await labelApi.patchDesign(s.id, d.id, { selected: !d.selected })
      if (jobRef.current?.id === updated.id) setJobBoth(updated)
    })
  }, [runBusy, setJobBoth])

  const regenerateDesign = useCallback((d: LabelDesign) => {
    void runBusy(async () => {
      const s = jobRef.current
      if (!s) return
      await labelApi.regenerateDesign(s.id, d.id)
      pollUntilRef.current = Date.now() + 7000
      await refresh(s.id)
      await loadEvents(s.id)
    })
  }, [runBusy, refresh, loadEvents])

  const startRender = useCallback((cfg: LabelRenderConfig) => {
    void runBusy(async () => {
      const s = jobRef.current
      if (!s) return
      setNavMode('auto')
      await labelApi.render(s.id, cfg)
      pollUntilRef.current = Date.now() + 12000
      await refresh(s.id)
      await loadEvents(s.id)
    })
  }, [runBusy, refresh, loadEvents])

  const regenerateImage = useCallback((im: LabelImageItem) => {
    void runBusy(async () => {
      const s = jobRef.current
      if (!s) return
      await labelApi.regenerateImage(s.id, im.id)
      pollUntilRef.current = Date.now() + 8000
      await refresh(s.id)
      await loadEvents(s.id)
    })
  }, [runBusy, refresh, loadEvents])

  const handleCancel = useCallback(async () => {
    const s = jobRef.current
    if (!s || cancellingRef.current) return
    cancellingRef.current = true
    setCancelling(true)
    setErr('')
    try {
      await labelApi.cancelJob(s.id)
      pollUntilRef.current = Date.now() + 5000
      await refresh(s.id)
      await loadEvents(s.id)
    } catch (e) {
      setErr(errText(e))
    } finally {
      cancellingRef.current = false
      setCancelling(false)
    }
  }, [refresh, loadEvents])

  const sendCanvas = useCallback(() => {
    const s = jobRef.current
    if (!s) return
    const n = emitLabelToCanvas(s)
    if (!n) {
      notify('还没有可发射的图片，请先生成套图')
      return
    }
    notify(`已发射 ${n} 张套图到画布并全部选中，打开画布即可看到`)
  }, [notify])

  const exportZip = useCallback(() => {
    void runBusy(async () => {
      const s = jobRef.current
      if (!s) return
      const r = await labelApi.exportZip(s.id)
      const picked = await saveDialog({
        title: '保存套图 ZIP（文件名自动带日期）',
        defaultPath: r.filename,
        filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
      })
      if (!picked || typeof picked !== 'string') {
        notify('已取消下载 ZIP')
        return
      }
      const target = picked.toLowerCase().endsWith('.zip') ? picked : `${picked}.zip`
      const path = await invoke<string>('cx_write_file', { path: target, contentBase64: r.base64 })
      notify(`已下载 ZIP（${r.count} 张，文件名带日期）：${path}`)
    })
  }, [runBusy, notify])

  const exportFolder = useCallback(() => {
    void runBusy(async () => {
      const s = jobRef.current
      if (!s) return
      const picked = await openDialog({
        title: '选择套图保存文件夹（将在其中创建带日期的子文件夹）',
        directory: true,
        multiple: false,
      })
      const dir = Array.isArray(picked) ? picked[0] : picked
      if (!dir) {
        notify('已取消导出文件夹')
        return
      }
      const r = await labelApi.exportFolder(s.id)
      const path = await invoke<string>('cx_export_folder', {
        dir,
        folderName: r.folderName,
        files: r.files,
      })
      notify(`已导出文件夹（${r.count} 张 + manifest）：${path}`)
    })
  }, [runBusy, notify])

  const jobHasOkImages = !!job && job.designs.some(d => (d.images || []).some(im => im.status === 'ok' && im.assetId))
  const busyJob = !!job && (job.stage === 'designing' || job.stage === 'rendering'
    || job.status === 'running' || job.running === true)

  let view: 'boot' | 'input' | 'plan-failed' | 'design' | 'render' | 'result' = 'boot'
  if (booted) {
    if (showInput || !job) view = 'input'
    else if (job.stage === 'failed' && job.designs.length === 0) view = 'plan-failed'
    else if (!busyJob && navMode === 'result' && jobHasOkImages) view = 'result'
    else if (!busyJob && navMode === 'design' && job.designs.length > 0) view = 'design'
    else if (job.stage === 'designing' || job.stage === 'review' || job.stage === 'failed') view = 'design'
    else if (job.stage === 'rendering') view = 'render'
    else if (job.stage === 'completed') view = 'result'
    else view = 'design'
  }
  const stepIndex = view === 'input' || view === 'boot' || view === 'plan-failed' ? 0
    : view === 'design' ? 1
      : view === 'render' ? 2 : 3

  const stepEnabled = (i: number): boolean => {
    if (!job || showInput || busyJob) return false
    if (i === stepIndex) return false
    if (i === 0) return true
    if (i === 1) return job.designs.length > 0
    if (i === 3) return jobHasOkImages
    return false
  }

  const navigateStep = (i: number) => {
    if (!stepEnabled(i)) return
    if (i === 0) { void backToInput(); return }
    if (i === 1) { setShowInput(false); setNavMode('design'); return }
    if (i === 3 && jobHasOkImages) { setShowInput(false); setNavMode('result') }
  }

  return (
    <div className="lb-page">
      <div className="lb-head">
        <div>
          <div className="lb-eyebrow">STICKER STUDIO</div>
          <h1>贴纸图定制工作台</h1>
          <div className="lb-sub">参考标贴图 → 标准贴纸图（圆形/方形 · 1–10 或自定义）→ 手动确认 → 场景与材料 → 套图</div>
        </div>
        <div className="lb-actions">
          <button type="button" className="btn" onClick={() => setHistoryOpen(true)}>🕘 历史任务</button>
          <button type="button" className="btn btn-primary" onClick={handleNew}>＋ 新建</button>
        </div>
      </div>

      <div className="lb-stepbar">
        {STEPS.map((s, i) => (
          <button
            key={s}
            type="button"
            className={`lb-step ${i === stepIndex ? 'on' : ''} ${i < stepIndex ? 'done' : ''} ${stepEnabled(i) ? 'link' : ''}`}
            disabled={!stepEnabled(i)}
            onClick={() => navigateStep(i)}
            title={stepEnabled(i)
              ? i === 0 ? '回退到第一步修改输入' : i === 1 ? '回退到选稿及套图规划' : '查看审核导图'
              : s}
          >
            <b>{i < stepIndex ? '✓' : i + 1}</b><span>{s}</span>
          </button>
        ))}
      </div>

      {err && (
        <div className="alert err lb-alert-row">
          <span>{err}</span>
          <button type="button" className="lb-mini-btn" onClick={() => setErr('')}>知道了</button>
        </div>
      )}
      {notice && <div className="lb-notice">{notice}</div>}

      {view === 'boot' && (
        <div className="lb-card lb-center">
          <div className="lb-spinner" />
          <div className="muted">正在加载贴纸图定制工作台…</div>
        </div>
      )}

      {view === 'input' && (
        <InputStage
          key={`lb-input-${inputSeed}`}
          meta={meta}
          initial={inputInitial}
          hasJob={!!job}
          editJobId={editingJobId || undefined}
          onCreated={handleCreated}
          onCancel={() => { setShowInput(false); setEditingJobId(null) }}
        />
      )}

      {view === 'plan-failed' && job && (
        <div className="lb-card lb-center">
          <div style={{ fontSize: 28 }}>⚠</div>
          <div style={{ fontWeight: 600 }}>任务启动失败</div>
          <div className="lb-err-text">{job.error || '未知错误'}</div>
          <div className="lb-actions" style={{ justifyContent: 'center', marginTop: 6 }}>
            <button type="button" className="btn btn-primary" onClick={() => void backToInput()}>修改输入后重试</button>
            <button type="button" className="btn" onClick={handleNew}>新建任务</button>
          </div>
          <div className="muted small">常见原因：未配置 API Key、未绑定生图模型、上游不可用</div>
        </div>
      )}

      {view === 'design' && job && (
        <DesignStage
          key={`lb-design-${job.id}`}
          job={job}
          meta={meta}
          actionBusy={actionBusy}
          events={events}
          onToggleSelect={toggleSelect}
          onRegenerateDesign={regenerateDesign}
          onStartRender={startRender}
          onBackInput={() => void backToInput()}
          onShowResult={jobHasOkImages ? backToResult : undefined}
          onCancel={() => void handleCancel()}
          onNew={handleNew}
        />
      )}

      {view === 'render' && job && (
        <RenderStage
          job={job}
          cancelling={cancelling}
          events={events}
          onBack={() => void backToDesign()}
          onCancel={() => void handleCancel()}
        />
      )}

      {view === 'result' && job && (
        <ReviewStage
          job={job}
          meta={meta}
          actionBusy={actionBusy}
          onRegenerateImage={regenerateImage}
          onRegenerateDesign={regenerateDesign}
          onSendCanvas={sendCanvas}
          onExportZip={exportZip}
          onExportFolder={exportFolder}
          onBack={() => setNavMode('design')}
          onNotice={notify}
          onNew={handleNew}
        />
      )}

      <HistoryDrawer
        open={historyOpen}
        currentId={job?.id || ''}
        meta={meta}
        onClose={() => setHistoryOpen(false)}
        onOpen={openJob}
        onNew={() => { setHistoryOpen(false); handleNew() }}
        onDeleted={handleDeleted}
      />
    </div>
  )
}
