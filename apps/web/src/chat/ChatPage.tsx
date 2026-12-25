/** AI 对话中心 · 对话主视窗（P3–P5：文本流式 + 附件 + 专家技能 + 图片生成 + 批量生图）。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  chatApi, stopStream, streamMessage, generateImage, generateBatch, analyzeAttachment,
  listExperts, listSkills, listBatchModules, getActiveAutoTask, createAutoTask,
  attachAutoTaskFile, type AutoTask,
} from './api'
import { api } from '../api/client'
import type { ChatAttachment, ChatMessage, ChatMode, Conversation, Expert, Skill } from '../types'
import MessageBubble from './MessageBubble'
import { AttachmentBar, ExpertPicker, PlusMenu, SkillPicker, useAttachmentState } from './PlusMenu'
import './chat.css'

const MODES: { id: ChatMode; label: string }[] = [
  { id: 'text', label: '文本对话' },
  { id: 'image', label: '图片生成' },
  { id: 'batch', label: '批量生图' },
]

/** 专家 ID → 中文名兜底（与 resources/experts.json 一致，接口未返回时也不显示英文 ID） */
const EXPERT_NAME_FALLBACK: Record<string, string> = {
  'sticker-expert': '贴纸设计专家',
  'ecom-expert': '电商运营专家',
  'global-expert': '跨境外贸专家',
}

/** 打字机渲染节流间隔：合并高频 delta，防高频 setState（沿用画布 #185 教训）。 */
const FLUSH_MS = 50

/* ── 历史分组工具 ── */
function groupOf(ts: string): string {
  const d = new Date(ts)
  const now = new Date()
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.floor((startOfDay(now) - startOfDay(d)) / 86400000)
  if (diff <= 0) return '今天'
  if (diff === 1) return '昨天'
  if (diff < 7) return '近 7 天'
  return '更早'
}

/** 从输入文本解析 SKU 清单（batch 模式：每行 SKU|描述 或 逗号/制表符分隔）。 */
function parseSkus(text: string): { sku: string; desc: string }[] {
  return text.split('\n').map(s => s.trim()).filter(Boolean).map((line, i) => {
    const parts = line.split(/[|,，\t]/).map(s => s.trim()).filter(Boolean)
    const sku = parts[0] || `SKU-${String(i + 1).padStart(3, '0')}`
    const desc = parts.slice(1).join(' ') || sku
    return { sku, desc }
  })
}

export default function ChatPage({ onJumpBatch }: { onJumpBatch?: (batchId: string) => void }) {
  const [convId, setConvId] = useState('')
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [mode, setMode] = useState<ChatMode>('text')
  const [expert, setExpert] = useState('')
  const [skills, setSkills] = useState<string[]>([])
  const [imgCount, setImgCount] = useState(1)
  const [refAssetId, setRefAssetId] = useState('')  // P4 参考图（套图变体）
  const [histOpen, setHistOpen] = useState(false)
  const [plusOpen, setPlusOpen] = useState(false)
  const [expertOpen, setExpertOpen] = useState(false)
  const [skillOpen, setSkillOpen] = useState(false)
  const [convs, setConvs] = useState<Conversation[]>([])
  const [experts, setExperts] = useState<Expert[]>([])
  const [skillList, setSkillList] = useState<Skill[]>([])  /* 名称映射 & + 菜单二级列表 */
  const bottomRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  /* 流式状态：占位消息 id + 节流缓冲（不直接进 React state，50ms 合并 flush 一次） */
  const streamIdRef = useRef('')
  const bufRef = useRef('')
  const timerRef = useRef<number | null>(null)
  /* 对话批量任务（docs/17）：活跃自动任务 / 可选模块 / 卡片刷新 */
  const [autoTask, setAutoTask] = useState<AutoTask | null>(null)
  const [batchSupported, setBatchSupported] = useState<string[]>(['label'])
  const [cardTick, setCardTick] = useState(0)
  const [batchNote, setBatchNote] = useState('')
  const convIdRef = useRef('')
  const autoTaskRef = useRef<AutoTask | null>(null)
  const refreshMessagesRef = useRef<(() => Promise<void>) | null>(null)
  const refreshAutoRef = useRef<(() => Promise<void>) | null>(null)
  useEffect(() => { convIdRef.current = convId }, [convId])
  useEffect(() => { autoTaskRef.current = autoTask }, [autoTask])

  const refreshAutoTask = useCallback(async () => {
    const cid = convIdRef.current
    if (!cid) { setAutoTask(null); return }
    try {
      const t = await getActiveAutoTask(cid)
      if (convIdRef.current === cid) {
        autoTaskRef.current = t
        setAutoTask(t)
        if (!t) setBatchNote('')
      }
    } catch { /* 后端未就绪时忽略 */ }
  }, [])
  refreshAutoRef.current = refreshAutoTask

  const refreshMessages = useCallback(async () => {
    const cid = convIdRef.current
    if (!cid) return
    try {
      const ms = await chatApi.listMessages(cid)
      if (convIdRef.current === cid) setMessages(ms)
    } catch { /* ignore */ }
  }, [])
  refreshMessagesRef.current = refreshMessages

  /* 上传附件后：若已绑定批量任务且是 txt/md，自动解析清单 */
  const handleUploaded = useCallback(async (a: ChatAttachment) => {
    setBatchNote('')
    const t = autoTaskRef.current
    if (!t || !['await_file', 'collecting', 'confirming'].includes(t.stage)) return
    const ext = (a.name.split('.').pop() || '').toLowerCase()
    if (ext !== 'txt' && ext !== 'md') {
      setBatchNote(`批量任务需要 .txt / .md 清单文件（一行一个主题）；「${a.name}」未用于批量生成`)
      return
    }
    try {
      const updated = await attachAutoTaskFile(t.id, a.id)
      if (convIdRef.current !== updated.convId) return
      setErr('')
      setAutoTask(updated)
      autoTaskRef.current = updated
      setCardTick(x => x + 1)
    } catch (e) {
      setErr(String((e as Error).message || e))
      setCardTick(x => x + 1)
    }
  }, [])

  /* 附件状态（P3） */
  const att = useAttachmentState(convId, handleUploaded)

  const loadConvs = useCallback(async () => {
    try { setConvs(await chatApi.listConversations()) } catch { setConvs([]) }
  }, [])

  /* 打开会话：拉消息 */
  const openConv = useCallback(async (id: string) => {
    setConvId(id); setHistOpen(false); setErr('')
    try {
      const ms = await chatApi.listMessages(id)
      setMessages(ms)
      const c = convs.find(x => x.id === id)
      if (c) {
        setMode(c.mode === 'text' || c.mode === 'image' || c.mode === 'batch' ? c.mode : 'text')
        setExpert(c.expert)
        try { setSkills(JSON.parse(c.skills || '[]')) } catch { setSkills([]) }
      }
    } catch { setMessages([]) }
  }, [convs])

  /* 首次进入：无会话则自动新建，有则开最近一个 */
  useEffect(() => {
    void (async () => {
      try {
        const cs = await chatApi.listConversations()
        setConvs(cs)
        if (cs.length) await openConv(cs[0].id)
        else {
          const c = await chatApi.createConversation('text')
          setConvs([c]); setConvId(c.id); setMessages([])
        }
      } catch { /* 后端未就绪 */ }
    })()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { void loadConvs() }, [loadConvs])
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }) }, [messages, busy])
  /* 专家 / 技能元数据：徽章显示中文名、＋ 菜单二级列表共用 */
  useEffect(() => {
    void listExperts().then(setExperts).catch(() => {})
    void listSkills().then(setSkillList).catch(() => {})
    void listBatchModules()
      .then(mods => setBatchSupported(mods.filter(m => m.supported).map(m => m.id)))
      .catch(() => { /* 回退内置 label */ })
  }, [])

  /* 切换会话 / 打开会话后：同步活跃批量任务 */
  useEffect(() => {
    if (convId) void refreshAutoTask()
    else setAutoTask(null)
  }, [convId, refreshAutoTask])

  const expertName = useMemo(
    () => experts.find(e => e.id === expert)?.name || EXPERT_NAME_FALLBACK[expert] || '',
    [experts, expert],
  )
  const skillNames = useMemo(() => {
    if (!skillList.length) return []
    const map = new Map(skillList.map(s => [s.id, s.name]))
    return skills.map(id => map.get(id)).filter((n): n is string => !!n)
  }, [skillList, skills])

  /* 流式 flush：把缓冲增量合并进占位消息（函数式更新，只改一个 key） */
  const flushStream = useCallback((final = false) => {
    if (timerRef.current !== null) { window.clearTimeout(timerRef.current); timerRef.current = null }
    const id = streamIdRef.current
    const text = bufRef.current
    if (!id) return
    if (!text && !final) return
    bufRef.current = ''
    setMessages(prev => prev.map(m => (m.id === id ? { ...m, content: m.content + text, kind: 'text' } : m)))
  }, [])

  const pushDelta = useCallback((d: string) => {
    bufRef.current += d
    if (timerRef.current === null) {
      timerRef.current = window.setTimeout(() => flushStream(), FLUSH_MS)
    }
  }, [flushStream])

  const finishStream = useCallback((errorMsg?: string) => {
    flushStream(true)
    streamIdRef.current = ''
    if (errorMsg) setErr(errorMsg)
    void loadConvs()
    setBusy(false)
    /* 自动批量任务：后端可能追加了文字 / 运行卡消息，刷新消息与任务状态 */
    if (autoTaskRef.current) {
      const sync = () => {
        void refreshMessagesRef.current?.()
        void refreshAutoRef.current?.()
        setCardTick(x => x + 1)
      }
      window.setTimeout(sync, 260)
      window.setTimeout(sync, 820)
    }
  }, [flushStream, loadConvs])

  /* 文本对话：SSE 流式 */
  const sendText = useCallback(async (text: string) => {
    const nowIso = new Date().toISOString()
    const tmp: ChatMessage = { id: `tmp-${Date.now()}`, role: 'user', kind: 'text', content: text, usage: null, created_at: nowIso }
    const streamMsgId = `stream-${Date.now() + 1}`
    setMessages(prev => [...prev, tmp, { id: streamMsgId, role: 'assistant', kind: 'text', content: '', usage: null, created_at: nowIso }])
    setBusy(true)
    streamIdRef.current = streamMsgId
    bufRef.current = ''
    try {
      await streamMessage(convId, text, '', {
        onDelta: pushDelta,
        onDone: () => finishStream(),
        onError: m => finishStream(m),
      })
    } catch (e) {
      const m = String((e as Error).message || e)
      if (m.includes('未配置算力凭据')) finishStream('未配置算力凭据，请先在「设置 → API 设置」填写 API Key')
      else if (m.includes('未绑定聊天模型')) finishStream('未绑定聊天模型，请先在「设置 → API 设置」绑定')
      else finishStream(m)
    }
  }, [convId, pushDelta, finishStream])

  /* 图片生成模式 */
  const sendImage = useCallback(async (text: string) => {
    const nowIso = new Date().toISOString()
    const tmp: ChatMessage = { id: `tmp-${Date.now()}`, role: 'user', kind: 'text', content: text, usage: null, created_at: nowIso }
    const placeholderId = `stream-${Date.now() + 1}`
    setMessages(prev => [...prev, tmp, { id: placeholderId, role: 'assistant', kind: 'text', content: '正在生成图片…', usage: null, created_at: nowIso }])
    setBusy(true)
    try {
      // 参考图（套图变体）：选中的 asset 读 base64 传给后端 images
      const refs: string[] = []
      if (refAssetId) {
        try {
          const d = await api.get<{ base64: string }>(`/assets/${refAssetId}/data`)
          if (d.base64) refs.push(d.base64)
        } catch { /* 参考图读取失败则忽略，按文生图处理 */ }
      }
      await generateImage(convId, text, imgCount, '1024x1024', refs)
      // 生成成功：重新拉消息列表（拿到 image_gen 消息卡片）
      const ms = await chatApi.listMessages(convId)
      setMessages(ms)
      void loadConvs()
    } catch (e) {
      const m = String((e as Error).message || e)
      if (m.includes('未配置算力凭据')) setErr('未配置算力凭据，请先在「设置 → API 设置」填写 API Key')
      else if (m.includes('未绑定生图模型')) setErr('未绑定生图模型，请先在「设置 → API 设置」绑定')
      else setErr(m)
      setMessages(prev => prev.filter(m => m.id !== placeholderId))
    } finally {
      setBusy(false)
      streamIdRef.current = ''
    }
  }, [convId, imgCount, refAssetId, loadConvs])

  /* 批量生图模式 */
  const sendBatch = useCallback(async (text: string) => {
    const nowIso = new Date().toISOString()
    const tmp: ChatMessage = { id: `tmp-${Date.now()}`, role: 'user', kind: 'text', content: text, usage: null, created_at: nowIso }
    const placeholderId = `stream-${Date.now() + 1}`
    setMessages(prev => [...prev, tmp, { id: placeholderId, role: 'assistant', kind: 'text', content: '正在提交批量任务…', usage: null, created_at: nowIso }])
    setBusy(true)
    try {
      const skus = parseSkus(text)
      await generateBatch(convId, '', skus)
      const ms = await chatApi.listMessages(convId)
      setMessages(ms)
      void loadConvs()
    } catch (e) {
      const m = String((e as Error).message || e)
      if (m.includes('未配置算力凭据')) setErr('未配置算力凭据，请先在「设置 → API 设置」填写 API Key')
      else if (m.includes('未绑定生图模型')) setErr('未绑定生图模型，请先在「设置 → API 设置」绑定')
      else setErr(m)
      setMessages(prev => prev.filter(m => m.id !== placeholderId))
    } finally {
      setBusy(false)
      streamIdRef.current = ''
    }
  }, [convId, loadConvs])

  const send = useCallback(async () => {
    const text = input.trim()
    if (!text || busy || !convId) return
    setErr(''); setInput('')
    if (mode === 'image') await sendImage(text)
    else if (mode === 'batch') await sendBatch(text)
    else await sendText(text)
  }, [input, busy, convId, mode, sendText, sendImage, sendBatch])

  const stop = useCallback(async () => {
    if (!busy) return
    try { await stopStream() } catch { /* 后端可能已结束 */ }
    finishStream()
  }, [busy, finishStream])

  const newConv = useCallback(async () => {
    if (busy) return
    try {
      const c = await chatApi.createConversation(mode)
      setConvs(prev => [c, ...prev])
      setConvId(c.id); setMessages([]); setErr(''); setExpert(''); setSkills([])
      att.setAttachments([])
    } catch { /* ignore */ }
  }, [busy, mode, att])

  const delConv = useCallback(async (id: string) => {
    try { await chatApi.deleteConversation(id) } catch { /* ignore */ }
    setConvs(prev => prev.filter(c => c.id !== id))
    if (id === convId) {
      setConvId(''); setMessages([])
      try {
        const c = await chatApi.createConversation(mode)
        setConvs(prev => [c, ...prev]); setConvId(c.id)
      } catch { /* ignore */ }
    }
  }, [convId, mode])

  const switchMode = useCallback((m: ChatMode) => {
    setMode(m)
    if (convId) void chatApi.patchConversation(convId, { mode: m }).catch(() => {})
  }, [convId])

  const pickBatchModule = useCallback(async (moduleId: string) => {
    const cid = convIdRef.current
    if (!cid) return
    setErr(''); setBatchNote('')
    setMode('text')
    try {
      const res = await createAutoTask(cid, moduleId)
      if (convIdRef.current !== cid) return
      setAutoTask(res.task)
      autoTaskRef.current = res.task
      setCardTick(x => x + 1)
      await refreshMessagesRef.current?.()
      setPlusOpen(false)
    } catch (e) {
      setErr(String((e as Error).message || e))
    }
  }, [])

  const handleTaskChanged = useCallback((t: AutoTask | null) => {
    if (t === null) {
      setAutoTask(prev => (prev ? null : prev))
      setBatchNote('')
      return
    }
    const activeNow = ['await_file', 'collecting', 'confirming', 'running'].includes(t.stage)
    setAutoTask(prev => {
      if (activeNow) return t
      if (prev && prev.id === t.id) return null
      return prev
    })
  }, [])

  const handleBatchStarted = useCallback(() => {
    void refreshMessagesRef.current?.()
    void refreshAutoRef.current?.()
    setCardTick(x => x + 1)
  }, [])

  const pickExpert = useCallback((id: string) => {
    setExpert(id)
    if (convId) void chatApi.patchConversation(convId, { expert: id }).catch(() => {})
  }, [convId])

  const toggleSkill = useCallback((id: string) => {
    setSkills(prev => {
      const next = prev.includes(id) ? prev.filter(s => s !== id) : [...prev, id]
      if (convId) void chatApi.patchConversation(convId, { skills: next }).catch(() => {})
      return next
    })
  }, [convId])

  /* 附件点击分析（图片视觉 / 文档问答）——简化：上传时文档已抽文本；图片可点卡片触发视觉 */
  const [analyzingId, setAnalyzingId] = useState('')
  const analyze = useCallback(async (assetId: string, kind: string) => {
    if (analyzingId) return
    setAnalyzingId(assetId)
    setErr('')
    try {
      const q = kind === 'image' ? '请描述这张图片的内容' : '请概括这份文档的要点'
      const answer = await analyzeAttachment(convId, assetId, q)
      const nowIso = new Date().toISOString()
      setMessages(prev => [...prev, { id: `tmp-${Date.now()}`, role: 'assistant', kind: 'text', content: answer, usage: null, created_at: nowIso }])
    } catch (e) {
      const m = String((e as Error).message || e)
      setErr(m.includes('未配置') || m.includes('未绑定') ? m : `分析失败：${m}`)
    } finally { setAnalyzingId('') }
  }, [analyzingId, convId])

  const autoStage = autoTask?.stage || ''
  const autoPlaceholder = autoTask
    ? autoStage === 'await_file'
      ? '请先用「＋ → 添加本地文件」上传 .txt / .md 清单（一行一个主题），再回来确认参数'
      : autoStage === 'collecting' || autoStage === 'confirming'
        ? '用一句话修改参数（如：场景图改成 5 张，适用场景客厅和书房），或回复「确认开始」'
        : autoStage === 'running' ? '可询问生成进度，或回复「取消」停止当前批量任务' : ''
    : ''
  const placeholder = autoPlaceholder || (mode === 'image' ? '描述你想生成的图片…'
    : mode === 'batch' ? '描述需求，或粘贴 SKU 清单（每行：SKU|描述）' : '输入消息，Enter 发送，Shift+Enter 换行')

  const helloSub = mode === 'text' ? '文字问答 · 文案生成 · 专家咨询'
    : mode === 'image' ? '文生图 · 参考套图（1–4 张）' : 'SKU 批量出图 · 提交后到任务台跑批'

  /* P4 参考图候选：历史生成图 + 附件图片 */
  const refOptions = useMemo(() => {
    const opts: { id: string; label: string }[] = []
    for (const m of [...messages].reverse()) {
      if (m.kind !== 'image_gen') continue
      try {
        const p = JSON.parse(m.content) as { asset_ids?: string[] }
        for (const aid of p.asset_ids || []) opts.push({ id: aid, label: `历史生成图 ${aid.slice(-4)}` })
      } catch { /* ignore */ }
    }
    for (const a of att.attachments) if (a.kind === 'image') opts.push({ id: a.id, label: `附件 ${a.name}` })
    return opts
  }, [messages, att.attachments])

  /* 省钱助手预估（算力最小化 #10） */
  const costHint = mode === 'image'
    ? `本次生成 ${imgCount} 张 · 建议标准档生图模型`
    : mode === 'batch'
      ? `预计 ${parseSkus(input).length || 0} 个 SKU · 将提交到批量任务台`
      : ''

  return (
    <div className="chat-page">
      <div className="chat-main">
        <div className="chat-stream" ref={listRef}>
          {messages.length === 0 && !busy && (
            <div className="chat-hello">
              <div className="chat-hello-big">发消息给我，帮你解决问题</div>
              <div className="chat-hello-sub">{helloSub}</div>
            </div>
          )}
          {messages.map(m => (
            <MessageBubble key={m.id} m={m} busy={busy} isStreaming={m.id === streamIdRef.current}
              onJumpBatch={id => onJumpBatch?.(id)} cardTick={cardTick}
              onTaskChanged={handleTaskChanged} onBatchStarted={handleBatchStarted}
              onRunStatus={() => { void refreshAutoRef.current?.(); setCardTick(x => x + 1) }} />
          ))}
          {err && <div className="msg msg-ai"><div className="msg-bubble msg-error">发送失败：{err}</div></div>}
          <div ref={bottomRef} />
        </div>

        <div className="chat-composer">
          <AttachmentBar attachments={att.attachments} onRemove={att.remove} onAnalyze={analyze} />
          {/* 附件分析提示条 */}
          {att.attachments.length > 0 && (
            <div className="attach-hint">
              {att.attachments.filter(a => !a.summary).length > 0 && (
                <span className="muted small">点击附件可让 AI 看图分析（图片需在「API 设置」绑定视觉模型）</span>
              )}
            </div>
          )}
          {batchNote && <div className="attach-hint batch-note">{batchNote}</div>}
          <textarea
            className="chat-input"
            rows={mode === 'batch' ? 4 : 2}
            placeholder={placeholder}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() }
            }}
          />
          <div className="chat-toolbar">
            <button className="chat-tool chat-plus" title="添加（文件 / 专家 / 技能 / 历史）" onClick={() => setPlusOpen(true)}>＋</button>
            <button className="chat-tool" title="历史对话" onClick={() => { void loadConvs(); setHistOpen(true) }}>🕘</button>
            <div className="chat-mode-group">
              {MODES.map(m => (
                <button key={m.id} className={`chat-tool ${mode === m.id ? 'on' : ''}`} onClick={() => switchMode(m.id)}>{m.label}</button>
              ))}
            </div>
            {mode === 'image' && (
              <>
                <select className="chat-count" value={imgCount} onChange={e => setImgCount(Number(e.target.value))}>
                  {[1, 2, 3, 4].map(n => <option key={n} value={n}>{n} 张</option>)}
                </select>
                <select className="chat-count" value={refAssetId} onChange={e => setRefAssetId(e.target.value)} title="参考图（套图变体）">
                  <option value="">无参考图</option>
                  {refOptions.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
              </>
            )}
            {busy
              ? <button className="chat-send chat-stop" onClick={() => void stop()}>停止</button>
              : <button className="chat-send" disabled={!input.trim()} onClick={() => void send()}>发送</button>}
          </div>
          {costHint && <div className="chat-cost-hint">💡 {costHint}</div>}
          {(expert || skills.length > 0 || autoTask) && (
            <div className="chat-badges">
              {autoTask && (
                <span className="chat-badge batch-badge" title="当前会话已绑定对话批量任务">
                  📦 批量任务 · 贴纸图定制
                  {autoTask.topicsCount > 0 ? ` · ${autoTask.topicsCount} 个主题` : ''}
                  {autoTask.stage === 'await_file' ? ' · 待上传清单'
                    : autoTask.stage === 'collecting' || autoTask.stage === 'confirming' ? ' · 待确认参数'
                      : autoTask.stage === 'running' && autoTask.run?.progress
                        ? ` · 生成中 ${autoTask.run.progress.ok + autoTask.run.progress.failed}/${autoTask.run.progress.total}`
                        : autoTask.stage === 'running' ? ' · 生成中' : ''}
                </span>
              )}
              {expert && <button className="chat-badge" onClick={() => setExpertOpen(true)} title="点击更换专家">
                {expertName || '已选专家'}</button>}
              {skills.length > 0 && <button className="chat-badge" onClick={() => setSkillOpen(true)} title="点击更换技能">
                🧩 {skillNames.length ? skillNames.join('、') : `${skills.length} 个技能`}</button>}
            </div>
          )}
        </div>
      </div>

      {/* ＋ 菜单（专家 / 技能为右侧二级菜单） */}
      {plusOpen && (
        <PlusMenu
          onClose={() => setPlusOpen(false)}
          onAddFile={att.addFile}
          onAddFolder={att.addFolder}
          onOpenHistory={() => { void loadConvs(); setHistOpen(true) }}
          experts={experts}
          skills={skillList}
          activeExpert={expert}
          activeSkills={skills}
          onPickExpert={pickExpert}
          onToggleSkill={toggleSkill}
          batchSupported={batchSupported}
          activeBatchModule={autoTask && ['await_file', 'collecting', 'confirming', 'running'].includes(autoTask.stage) ? autoTask.moduleId : undefined}
          onPickBatchModule={id => { void pickBatchModule(id) }}
        />
      )}

      {/* 专家 / 技能选择 */}
      {expertOpen && <ExpertPicker active={expert} onPick={pickExpert} onClose={() => setExpertOpen(false)} />}
      {skillOpen && <SkillPicker active={skills} onToggle={toggleSkill} onClose={() => setSkillOpen(false)} />}

      {/* 历史抽屉 */}
      {histOpen && (
        <div className="chat-hist-mask" onClick={() => setHistOpen(false)}>
          <div className="chat-hist" onClick={e => e.stopPropagation()}>
            <div className="chat-hist-head">
              <b>历史对话</b>
              <button className="btn" onClick={newConv}>＋ 新对话</button>
            </div>
            {convs.length === 0 && <div className="chat-hist-empty">还没有对话，点击「＋ 新对话」开始</div>}
            {(['今天', '昨天', '近 7 天', '更早'] as const).map(g => {
              const items = convs.filter(c => groupOf(c.updated_at) === g)
              if (!items.length) return null
              return (
                <div key={g} className="chat-hist-group">
                  <div className="chat-hist-title">{g}</div>
                  {items.map(c => (
                    <div key={c.id} className={`chat-hist-item ${c.id === convId ? 'on' : ''}`} onClick={() => void openConv(c.id)}>
                      <span className="chat-hist-name">{c.title}</span>
                      <span className="chat-hist-mode">{c.mode === 'batch' ? '批量' : c.mode === 'image' ? '图片' : '文本'}</span>
                      <button className="chat-hist-del" title="删除" onClick={e => { e.stopPropagation(); void delConv(c.id) }}>🗑</button>
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {att.filePicker}
    </div>
  )
}
