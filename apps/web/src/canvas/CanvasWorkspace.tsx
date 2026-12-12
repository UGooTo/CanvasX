import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant, Controls, MiniMap,
  Handle, Position, addEdge, useEdgesState, useNodesState, useReactFlow,
  type Connection, type NodeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './canvas.css'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { toPng } from 'html-to-image'
import { api } from '../api/client'
import {
  HANDLE, NODE_REGISTRY, nodePorts, parseRow, pickImages, pickText, portsCompatible,
  renderTpl, topoOrder, upstream,
  type AnyData, type CardData, type FlowEdge, type FlowNode, type JunctionData,
  type ImageData, type OutputData, type PortType, type PromptData, type SkuData, type TextData,
} from './graph'

/* ── 节点数据更新通道（避免把函数塞进 node.data 导致无法序列化）── */
type Ctx = { update: (id: string, patch: Record<string, unknown>) => void; runOne: (id: string) => void; flip: (id: string, dir: number) => void }
const CanvasCtx = createContext<Ctx>({ update: () => {}, runOne: () => {}, flip: () => {} })

const MODELS_CACHE = 'canvasx.models.image'

/* React Flow 会把 defaultEdgeOptions 加入 props 同步依赖列表（fieldsToTrack），
   每次渲染都新建对象会让 StoreUpdater 无限 setState → React #185。
   必须模块级常量保持引用稳定。 */
const DEFAULT_EDGE_OPTIONS = { animated: false } as const
const PRO_OPTIONS = { hideAttribution: true } as const

function NodeShell({ title, kind, selected, children, right }: {
  title: string; kind: string; selected?: boolean; children: React.ReactNode; right?: React.ReactNode
}) {
  return (
    <div className={`cx-node kind-${kind} ${selected ? 'sel' : ''}`}>
      <div className="cx-node-head">
        <span className="cx-dot" />{title}
        {right && <span className="cx-node-right">{right}</span>}
      </div>
      <div className="cx-node-body">{children}</div>
    </div>
  )
}

/* ── 提示词节点 ─────────────────────────────────────────────── */
function PromptNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as PromptData
  const { update } = useContext(CanvasCtx)
  return (
    <NodeShell title="提示词" kind="prompt" selected={selected}>
      <textarea
        className="cx-ta nodrag"
        rows={4}
        value={d.text}
        placeholder="描述你要的画面，可换行"
        onChange={e => update(id, { text: e.target.value })}
      />
      <Handle type="source" position={Position.Right} id={HANDLE.text} className="cx-handle" />
    </NodeShell>
  )
}


/* ── 纯文本便签节点 ───────────────────────────────────────── */
function TextNoteNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as TextData
  const { update } = useContext(CanvasCtx)
  return (
    <NodeShell title={d.title || '文本'} kind="text" selected={selected}>
      <textarea
        className="cx-ta nodrag"
        rows={5}
        value={d.text}
        placeholder="便签 / 纯文本，连到生成节点左侧即可当提示词"
        onChange={e => update(id, { text: e.target.value })}
      />
      <Handle type="source" position={Position.Right} id={HANDLE.text} className="cx-handle" />
    </NodeShell>
  )
}

/* ── SKU 循环节点 ───────────────────────────────────────────── */
function SkuNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as SkuData
  const { update } = useContext(CanvasCtx)
  const n = d.rows.split('\n').filter(s => s.trim()).length
  return (
    <NodeShell title="SKU 循环" kind="sku" selected={selected} right={<span className="cx-tag">{n} 项</span>}>
      <textarea
        className="cx-ta nodrag"
        rows={4}
        value={d.rows}
        placeholder="SKU-001|黑色保温杯 500ml"
        onChange={e => update(id, { rows: e.target.value })}
      />
      <input
        className="cx-in nodrag"
        value={d.template}
        placeholder="{{product}} 电商主图"
        onChange={e => update(id, { template: e.target.value })}
      />
      <Handle type="source" position={Position.Right} id={HANDLE.items} className="cx-handle" />
    </NodeShell>
  )
}

/* ── 生图节点 ───────────────────────────────────────────────── */
function ImageNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as ImageData
  const { update, runOne } = useContext(CanvasCtx)
  const badge = d.state === 'running' ? <span className="cx-tag run">生成中</span>
    : d.state === 'ok' ? <span className="cx-tag ok">{d.images.length} 张</span>
      : d.state === 'error' ? <span className="cx-tag err">失败</span>
        : <span className="cx-tag">待运行</span>
  return (
    <NodeShell title="生成图片" kind="image" selected={selected} right={badge}>
      <Handle type="target" position={Position.Left} id={HANDLE.text} className="cx-handle" style={{ top: 34 }} />
      <Handle type="target" position={Position.Left} id={HANDLE.items} className="cx-handle" style={{ top: 64 }} />
      <div className="cx-hint">左：提示词 / 循环项</div>
      <textarea
        className="cx-ta nodrag"
        rows={2}
        value={d.text}
        placeholder="未连提示词节点时用这里的文案"
        onChange={e => update(id, { text: e.target.value })}
      />
      <div className="cx-row">
        <input className="cx-in nodrag" value={d.model} onChange={e => update(id, { model: e.target.value })} placeholder="模型 ID" />
        <input className="cx-in narrow nodrag" value={d.size} onChange={e => update(id, { size: e.target.value })} placeholder="1024x1024" />
      </div>
      {!!d.images.length && (
        <div className="cx-thumbs">
          {d.images.slice(0, 6).map((u, i) => <img key={i} src={u} alt="" />)}
        </div>
      )}
      {d.error && <div className="cx-err" title={d.error}>{d.error.slice(0, 120)}</div>}
      <button className="cx-run nodrag" onClick={() => runOne(id)} disabled={d.state === 'running'}>
        {d.state === 'running' ? '生成中…' : '运行'}
      </button>
      <Handle type="source" position={Position.Right} id={HANDLE.images} className="cx-handle" />
    </NodeShell>
  )
}

/* ── 输出节点 ───────────────────────────────────────────────── */
function OutputNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as OutputData
  const { update } = useContext(CanvasCtx)
  return (
    <NodeShell title="输出 / 导出" kind="output" selected={selected} right={<span className="cx-tag">{d.images.length}</span>}>
      <Handle type="target" position={Position.Left} id={HANDLE.images} className="cx-handle" />
      <input className="cx-in nodrag" value={d.title} onChange={e => update(id, { title: e.target.value })} />
      <div className="cx-thumbs">
        {d.images.slice(0, 8).map((u, i) => (
          <a key={i} href={u} download={`${d.title || 'canvasx'}-${i + 1}.png`} target="_blank" rel="noreferrer">
            <img src={u} alt="" />
          </a>
        ))}
      </div>
      {!d.images.length && <div className="cx-hint">把「生成图片」连到这里，运行后自动收集</div>}
    </NodeShell>
  )
}

/* ── 素材预览（按 mime 分流渲染 + 懒加载 + 音频波形）────────── */
function useInViewport<T extends HTMLElement>(margin = '120px') {
  const ref = useRef<T>(null)
  const [inView, setInView] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (!('IntersectionObserver' in window)) { setInView(true); return }
    const ob = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) { setInView(true); ob.disconnect() }
    }, { rootMargin: margin })
    ob.observe(el)
    return () => ob.disconnect()
  }, [margin])
  return { ref, inView }
}

function Waveform({ src }: { src: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [peaks, setPeaks] = useState<number[] | null>(null)
  useEffect(() => {
    let alive = true
    const ac = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)()
    fetch(src).then(r => r.arrayBuffer())
      .then(buf => ac.decodeAudioData(buf))
      .then(audio => {
        if (!alive) return
        const ch = audio.getChannelData(0)
        const n = 96
        const out: number[] = []
        const step = Math.floor(ch.length / n)
        for (let i = 0; i < n; i++) {
          let max = 0
          const s = i * step, e = Math.min(ch.length, s + step)
          for (let j = s; j < e; j += 4) { const v = Math.abs(ch[j]); if (v > max) max = v }
          out.push(max)
        }
        setPeaks(out)
        void ac.close()
      })
      .catch(() => { if (alive) setPeaks([]) })
    return () => { alive = false }
  }, [src])
  useEffect(() => {
    const cv = canvasRef.current
    if (!cv || !peaks) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    const W = cv.width, H = cv.height
    ctx.clearRect(0, 0, W, H)
    ctx.fillStyle = 'var(--accent)'
    const bw = W / peaks.length
    peaks.forEach((p, i) => {
      const h = Math.max(2, p * H)
      ctx.fillRect(i * bw + 1, (H - h) / 2, Math.max(1, bw - 2), h)
    })
  }, [peaks])
  if (peaks === null) return <div className="thumb-miss">波形生成中…</div>
  if (!peaks.length) return <div className="thumb-miss">无法解析音频</div>
  return <canvas ref={canvasRef} width={300} height={80} className="card-wave" />
}

function AssetView({ assetId }: { assetId: string }) {
  const { ref, inView } = useInViewport<HTMLDivElement>()
  const [d, setD] = useState<{ mime: string; base64: string } | null>(null)
  useEffect(() => {
    if (!inView) return
    void api.get<{ mime: string; base64: string }>(`/assets/${assetId}/data`).then(setD).catch(() => setD(null))
  }, [assetId, inView])
  if (!inView) return <div ref={ref} className="thumb-miss">…</div>
  if (!d) return <div ref={ref} className="thumb-miss">…</div>
  const src = `data:${d.mime};base64,${d.base64}`
  if (d.mime.startsWith('image')) return <img ref={ref as never} src={src} alt="" loading="lazy" decoding="async" className="card-media" />
  if (d.mime.startsWith('video')) return <video ref={ref as never} src={src} className="card-media" controls preload="metadata" />
  if (d.mime.startsWith('audio')) return (
    <div ref={ref} className="card-audio">
      <audio src={src} controls style={{ width: '100%' }} preload="metadata" />
      <Waveform src={src} />
    </div>
  )
  return <div ref={ref} className="cx-hint">文件已上传</div>
}

/* ── 通用卡片节点（生成/AI/数据/素材）──────────────────────── */
function CardNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as CardData
  const { update, runOne } = useContext(CanvasCtx)
  const spec = NODE_REGISTRY.find(n => n.nodeType === d.nodeType)
  const isGen = !!spec?.cap
  const isAsset = ['image-asset', 'video-asset', 'audio-asset', 'file-asset'].includes(d.nodeType)
  const fileRef = useRef<HTMLInputElement>(null)

  const onPick = async (f: File) => {
    const buf = new Uint8Array(await f.arrayBuffer())
    let bin = ''; const CH = 0x8000
    for (let i = 0; i < buf.length; i += CH) bin += String.fromCharCode(...buf.subarray(i, i + CH))
    try {
      const r = await api.post<{ asset: { id: string } }>('/assets', { name: f.name, data_base64: btoa(bin), mime: f.type || 'application/octet-stream' })
      update(id, { assetId: r.asset.id, mime: f.type || 'application/octet-stream' })
    } catch (e) { update(id, { error: String((e as Error).message || e) }) }
  }
  const badge = d.state === 'running' ? <span className="cx-tag run">运行中</span>
    : d.state === 'ok' ? <span className="cx-tag ok">完成</span>
    : d.state === 'error' ? <span className="cx-tag err">失败</span> : null
  const ports = nodePorts({ id, data, type: 'card' } as FlowNode)
  const inPorts = ports.ins
  const outPort = ports.out
  return (
    <NodeShell title={d.title || spec?.title || d.nodeType} kind="card" selected={selected} right={badge}>
      {inPorts.map((p, i) => (
        <Handle key={`in-${p.type}`} type="target" position={Position.Left} id={p.type}
          className="cx-handle" style={{ top: 34 + i * 22 }}
          title={p.label ? `${p.label} (${p.type}${p.multiple ? '[] 多值' : ''})` : p.type} />
      ))}
      {d.nodeType === 'sticky' && <textarea className="cx-ta nodrag" rows={4} value={d.prompt} onChange={e => update(id, { prompt: e.target.value })} placeholder="便签备注" />}
      {d.nodeType === 'table' && <textarea className="cx-ta nodrag" rows={5} value={d.text} onChange={e => update(id, { text: e.target.value })} placeholder="逗号/换行分隔的表格数据" />}
      {isGen && (
        <>
          <textarea className="cx-ta nodrag" rows={3} value={d.prompt} onChange={e => update(id, { prompt: e.target.value })} placeholder="提示词" />
          <div className="cx-row">
            <input className="cx-in nodrag" value={d.model} onChange={e => update(id, { model: e.target.value })} placeholder="模型" />
            <input className="cx-in narrow nodrag" value={d.size} onChange={e => update(id, { size: e.target.value })} placeholder="尺寸" />
          </div>
          <button className="cx-run nodrag" onClick={() => runOne(id)} disabled={d.state === 'running'}>{d.state === 'running' ? '运行中…' : '运行'}</button>
        </>
      )}
      {isAsset && (
        <>
          <button className="cx-run nodrag" onClick={() => fileRef.current?.click()}>{d.assetId ? '替换素材' : '上传素材'}</button>
          <input ref={fileRef} type="file" style={{ display: 'none' }}
            onChange={e => { const f = e.target.files?.[0]; if (f) void onPick(f); e.target.value = '' }} />
          {d.assetId && <AssetView assetId={d.assetId} />}
        </>
      )}
      {['image-compare', 'mosaic', 'color-restore'].includes(d.nodeType) && <div className="cx-hint">图片处理节点：后续接媒体链路</div>}
      {!!d.images.length && <div className="cx-thumbs">{d.images.slice(0, 6).map((u, i) => <img key={i} src={u} alt="" />)}</div>}
      {!!d.text && d.nodeType !== 'table' && <div className="cx-textout">{d.text}</div>}
      {d.error && <div className="cx-err">{d.error.slice(0, 140)}</div>}
      {outPort && <Handle type="source" position={Position.Right} id={outPort} className="cx-handle" title={outPort} />}
    </NodeShell>
  )
}

/* ── 转接点节点 ───────────────────────────────────────────── */
function JunctionNode({ selected }: NodeProps) {
  return (
    <NodeShell title="转接" kind="junction" selected={selected}>
      <Handle type="target" position={Position.Left} id="artifact" className="cx-handle" />
      <Handle type="source" position={Position.Right} id="artifact" className="cx-handle" />
    </NodeShell>
  )
}

/* ── 分组节点 ─────────────────────────────────────────────── */
function GroupNode({ data, selected }: NodeProps) {
  const d = data as unknown as { title?: string }
  return (
    <div className={`cx-group ${selected ? 'sel' : ''}`}>
      <div className="cx-group-head">{d.title || '分组'}</div>
    </div>
  )
}

const nodeTypes = { prompt: PromptNode, text: TextNoteNode, sku: SkuNode, image: ImageNode, output: OutputNode, group: GroupNode, card: CardNode, junction: JunctionNode }

/* 快捷键面板静态内容（复刻总纲 3.2 四组，文案照抄） */
const SHORTCUT_GROUPS = [
  {
    title: '编辑与分组',
    items: [
      ['撤销画布操作', 'Ctrl/⌘ + Z'],
      ['重做画布操作', 'Ctrl/⌘ + Shift + Z'],
      ['复制选中节点；单张图片复制到系统剪贴板', 'Ctrl/⌘ + C'],
      ['粘贴节点或剪贴板图片', 'Ctrl/⌘ + V'],
      ['删除选中节点', 'Delete / Backspace'],
      ['将选中节点编组', 'Ctrl/⌘ + G'],
      ['解除选中分组', 'Ctrl/⌘ + Shift + G'],
      ['复制并拖动节点', 'Alt + 拖动节点'],
    ],
  },
  {
    title: '选择与连线',
    items: [
      ['添加或移除选择', 'Ctrl/⌘ + 单击节点'],
      ['框选节点', '框选工具 + 拖动空白处'],
      ['临时框选（含 Mac）', '抓手工具：Ctrl + 拖动'],
      ['切断划过的连线', 'Shift + 左键拖划'],
      ['删除该连线', '双击连线'],
    ],
  },
  {
    title: '视图与导航',
    items: [
      ['适应全部节点', 'F'],
      ['以鼠标位置为中心缩放', '滚轮 / 触控板缩放手势'],
      ['临时平移画布', '按住空格 + 拖动'],
      ['平移画布', '鼠标中键拖动'],
      ['关闭面板，或取消正在放置的节点', 'Esc'],
    ],
  },
  {
    title: '预览与文字输入',
    items: [
      ['图片历史预览：上一张 / 下一张', '← / →'],
      ['退出历史预览或表格全屏（非编辑时）', 'Esc'],
      ['对话输入：发送 / 换行', 'Enter / Shift + Enter'],
      ['文本框内撤销 / 重做', 'Ctrl/⌘ + Z / Shift + Z'],
    ],
  },
]

/* ── 默认图 ─────────────────────────────────────────────────── */
function defaultGraph(): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes: FlowNode[] = [
    { id: 'n-prompt', type: 'prompt', position: { x: 40, y: 80 }, data: { kind: 'prompt', text: '白色背景，柔和顶光，商品居中，细节清晰，商业摄影质感' } },
    { id: 'n-sku', type: 'sku', position: { x: 40, y: 280 }, data: { kind: 'sku', rows: 'SKU-001|黑色保温杯 500ml 不锈钢\nSKU-002|奶油色陶瓷马克杯 带盖', template: '{{product}}，电商主图' } },
    {
      id: 'n-image', type: 'image', position: { x: 360, y: 160 },
      data: { kind: 'image', model: '', size: '1024x1024', count: 1, text: '', state: 'idle', images: [], history: [], idx: 0 },
    },
    { id: 'n-out', type: 'output', position: { x: 700, y: 160 }, data: { kind: 'output', images: [], title: '画布导出' } },
  ]
  const edges: FlowEdge[] = [
    { id: 'e1', source: 'n-prompt', sourceHandle: HANDLE.text, target: 'n-image', targetHandle: HANDLE.text },
    { id: 'e2', source: 'n-sku', sourceHandle: HANDLE.items, target: 'n-image', targetHandle: HANDLE.items },
    { id: 'e3', source: 'n-image', sourceHandle: HANDLE.images, target: 'n-out', targetHandle: HANDLE.images },
  ]
  return { nodes, edges }
}

/* ── 画布主体 ───────────────────────────────────────────────── */
function Workspace({ docId, title, onBack, onRename }: {
  docId: string; title?: string; onBack?: () => void; onRename?: (t: string) => void
}) {
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>([])
  const [selId, setSelId] = useState('')
  const [models, setModels] = useState<string[]>([])
  const [sizes, setSizes] = useState<string[]>(['1024x1024'])
  const [modelErr, setModelErr] = useState('')
  const [banner, setBanner] = useState('')
  const [libOpen, setLibOpen] = useState(false)
  const [nodeMenuOpen, setNodeMenuOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(false)
  const [shortcutOpen, setShortcutOpen] = useState(false)
  const [lib, setLib] = useState<{ id: string; title: string; prompt: string; promptRole?: string }[]>([])
  const [selIds, setSelIds] = useState<string[]>([])
  const hist = useRef<{ nodes: FlowNode[]; edges: FlowEdge[] }[]>([])
  const histIdx = useRef(-1)
  const lastCommit = useRef(0)
  const { screenToFlowPosition, fitView, setCenter } = useReactFlow()
  const running = useRef(false)
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes
  const edgesRef = useRef(edges)
  edgesRef.current = edges
  /** 异步任务取消标记：nodeId → {cancelled, taskId} */
  const abortRef = useRef<Map<string, { cancelled: boolean; taskId?: string }>>(new Map())

  /* 持久化：后端 /api/canvas（version 乐观锁）。初次加载后每 400ms 防抖保存。 */
  const versionRef = useRef(0)
  const loadedRef = useRef(false)

  useEffect(() => {
    const load = async () => {
      try {
        const d = await api.get<{ version: number; nodes: FlowNode[]; edges: FlowEdge[] }>(`/canvas/${docId}`)
        if (d.nodes && d.nodes.length) {
          setNodes(d.nodes); setEdges(d.edges)
        } else {
          const dg = defaultGraph(); setNodes(dg.nodes); setEdges(dg.edges)
        }
        versionRef.current = d.version || 0
      } catch {
        const dg = defaultGraph(); setNodes(dg.nodes); setEdges(dg.edges)
      } finally {
        loadedRef.current = true
        setTimeout(() => { try { void fitView({ padding: 0.2 }) } catch { /* ignore */ } }, 120)
      }
    }
    void load()
  }, [setNodes, setEdges])

  useEffect(() => {
    if (!loadedRef.current) return
    const t = window.setTimeout(async () => {
      try {
        const d = await api.put<{ version: number }>(`/canvas/${docId}`, { version: versionRef.current, nodes, edges, viewport: {} })
        versionRef.current = d.version
      } catch (e) {
        const m = String((e as Error).message || e)
        if (m.includes('冲突')) {
          try {
            const d = await api.get<{ version: number; nodes: FlowNode[]; edges: FlowEdge[] }>(`/canvas/${docId}`)
            setNodes(d.nodes); setEdges(d.edges); versionRef.current = d.version || 0
            setBanner('画布已在别处更新，已刷新为最新版本')
          } catch { /* ignore */ }
        }
      }
    }, 400)
    return () => window.clearTimeout(t)
  }, [nodes, edges, setNodes, setEdges])

  /* 模型 + 规格 */
  useEffect(() => {
    const cached = localStorage.getItem(MODELS_CACHE)
    if (cached) { try { setModels(JSON.parse(cached) as string[]) } catch { /* ignore */ } }
    api.get<{ models: { model_id: string }[] }>('/models?capability=image_sync')
      .then(r => {
        const ids = r.models.map(m => m.model_id).slice(0, 80)
        if (ids.length) { setModels(ids); localStorage.setItem(MODELS_CACHE, JSON.stringify(ids)) }
        setModelErr('')
        setNodes(ns => ns.map(n => n.data.kind === 'image' && !(n.data as ImageData).model
          ? { ...n, data: { ...(n.data as ImageData), model: ids[0] || '' } } : n))
      })
      .catch(e => setModelErr(String((e as Error).message || e)))
    api.get<{ presets: { width: number; height: number }[] }>('/platform-presets')
      .then(r => {
        const s = Array.from(new Set(r.presets.map(p => `${p.width}x${p.height}`)))
        if (s.length) setSizes(['1024x1024', ...s.filter(x => x !== '1024x1024')])
      })
      .catch(() => { /* 用默认 */ })
  }, [setNodes])

  /* OS 拖文件到画布：读文件 → 上传 → 建 image-asset 节点 */
  useEffect(() => {
    let un: (() => void) | undefined
    getCurrentWebview().onDragDropEvent(async (event) => {
      if (event.payload.type !== 'drop') return
      const paths = event.payload.paths
      if (!paths?.length) return
      try {
        const fd = await invoke<{ base64: string; mime: string; name: string }>('cx_read_file', { path: paths[0] })
        const up = await api.post<{ asset: { id: string } }>('/assets', { name: fd.name, data_base64: fd.base64, mime: fd.mime })
        const pos = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 - 40 })
        const id = `n-image-asset-${Date.now().toString(36)}`
        setNodes(ns => [...ns, { id, type: 'card', position: pos,
          data: { kind: 'card', nodeType: fd.mime.startsWith('image') ? 'image-asset' : fd.mime.startsWith('video') ? 'video-asset' : fd.mime.startsWith('audio') ? 'audio-asset' : 'file-asset',
            title: fd.name, prompt: '', model: '', size: '', count: 1, state: 'idle', images: [], text: '', history: [], idx: 0,
            assetId: up.asset.id, mime: fd.mime } as AnyData, style: { width: 500 } }])
        setBanner(`已拖入 ${fd.name}`)
      } catch (e) { setBanner(`拖入失败：${(e as Error).message || e}`) }
    }).then(fn => { un = fn })
    return () => { un?.() }
  }, [screenToFlowPosition, setNodes])

  /* 资产库（提示词预设，dx-canvas-asset-library/v1） */
  useEffect(() => {
    api.get<{ items: { id: string; kind: string; title: string; prompt: string; promptRole?: string }[] }>('/asset-library')
      .then(r => setLib((r.items || []).filter(i => i.kind === 'prompt' || i.kind === 'workflow')))
      .catch(() => setLib([]))
  }, [])

  /* 撤销/重做：快照栈深度 100，连续操作 300ms 内合并为一条 */
  const applySnap = useCallback((snap: { nodes: FlowNode[]; edges: FlowEdge[] }) => {
    setNodes(snap.nodes); setEdges(snap.edges)
  }, [setNodes, setEdges])

  const commit = useCallback((merge = false) => {
    const snap = { nodes: nodesRef.current, edges: edgesRef.current }
    const now = Date.now()
    if (merge && histIdx.current >= 0 && now - lastCommit.current < 300) {
      hist.current[histIdx.current] = snap
    } else {
      hist.current = hist.current.slice(0, histIdx.current + 1)
      hist.current.push(snap)
      if (hist.current.length > 100) hist.current.shift()
      histIdx.current = hist.current.length - 1
    }
    lastCommit.current = now
  }, [])

  const undo = useCallback(() => {
    if (histIdx.current <= 0) return
    histIdx.current -= 1
    applySnap(hist.current[histIdx.current])
  }, [applySnap])

  const redo = useCallback(() => {
    if (histIdx.current >= hist.current.length - 1) return
    histIdx.current += 1
    applySnap(hist.current[histIdx.current])
  }, [applySnap])

  const groupSelected = useCallback(() => {
    const ids = selIds.filter(id => {
      const n = nodesRef.current.find(x => x.id === id)
      return n && n.type !== 'group'
    })
    if (ids.length < 2) { setBanner('选中至少 2 个节点才能分组（Ctrl+G）'); return }
    const ns = nodesRef.current.filter(n => ids.includes(n.id))
    const minX = Math.min(...ns.map(n => n.position.x))
    const minY = Math.min(...ns.map(n => n.position.y))
    const maxX = Math.max(...ns.map(n => n.position.x + (n.measured?.width || 240)))
    const maxY = Math.max(...ns.map(n => n.position.y + (n.measured?.height || 120)))
    const gx = minX - 24, gy = minY - 40
    const gid = `g-${Date.now().toString(36)}`
    commit()
    setNodes(prev => {
      const moved = prev.filter(n => ids.includes(n.id)).map(n => ({
        ...n, parentId: gid, position: { x: n.position.x - gx, y: n.position.y - gy }, extent: 'parent' as const,
      }))
      const gnode: FlowNode = {
        id: gid, type: 'group', position: { x: gx, y: gy }, data: { title: '分组' } as unknown as AnyData,
        style: { width: maxX - minX + 48, height: maxY - minY + 80 }, selectable: true,
      }
      return [...prev.filter(n => !ids.includes(n.id)), gnode, ...moved]
    })
    setSelId(gid)
  }, [selIds, commit, setNodes])

  /* 解组：Ctrl+Shift+G —— 成员保留在原位，删除 group 节点 */
  const ungroupSelected = useCallback(() => {
    const target = nodesRef.current.find(n => n.id === selId && n.type === 'group')
    if (!target) { setBanner('先选中一个分组才能解组（Ctrl+Shift+G）'); return }
    commit()
    const gpos = target.position
    setNodes(prev => prev.filter(n => n.id !== selId).map(n =>
      n.parentId === selId ? { ...n, parentId: undefined, position: { x: n.position.x + gpos.x, y: n.position.y + gpos.y } } : n))
    setSelId('')
  }, [selId, commit, setNodes])

  /* 端口类型匹配表：14 种端口，同类型/artifact 兜底/media→file/table→json/数组→单值需 multiple */
  const checkPorts = useCallback((c: Connection): { ok: boolean; reason?: string } => {
    const srcNode = nodesRef.current.find(n => n.id === c.source)
    const dstNode = nodesRef.current.find(n => n.id === c.target)
    if (!srcNode || !dstNode) return { ok: false, reason: '节点不存在' }
    const srcSpec = nodePorts(srcNode)
    const dstSpec = nodePorts(dstNode)
    const srcType = (c.sourceHandle as PortType) || srcSpec.out || undefined
    const dstType = (c.targetHandle as PortType) || undefined
    if (!srcType) return { ok: false, reason: '源节点没有输出端口' }
    // 目标 handle 为空说明目标节点没声明该输入端口
    if (!dstType) return { ok: false, reason: '目标节点没有该输入端口' }
    const dstPort = dstSpec.ins.find(p => p.type === dstType)
    return portsCompatible(srcType, dstType, dstPort?.multiple)
  }, [])

  const onConnect = useCallback((c: Connection) => {
    const chk = checkPorts(c)
    if (!chk.ok) { setBanner(chk.reason || '端口类型不匹配，无法连接'); return }
    commit()
    setEdges(es => addEdge({ ...c, id: `e-${Date.now().toString(36)}` }, es))
  }, [setEdges, commit, checkPorts])

  const update = useCallback((id: string, patch: Record<string, unknown>) => {
    setNodes(ns => ns.map(n => n.id === id ? { ...n, data: { ...n.data, ...patch } as AnyData } : n))
  }, [setNodes])

  const setImageState = useCallback((id: string, patch: Partial<ImageData>) => {
    setNodes(ns => ns.map(n => n.id === id ? { ...n, data: { ...n.data, ...patch } as AnyData } : n))
  }, [setNodes])

  /* 生成一个节点（可展开 SKU 循环） */
  const runImageNode = useCallback(async (id: string) => {
    const ns = nodesRef.current
    const es = edgesRef.current
    const node = ns.find(n => n.id === id)
    if (!node || node.data.kind !== 'image') return
    const d = node.data as ImageData
    if (!d.model) { setImageState(id, { state: 'error', error: '未选择模型：先在设置里配置算力凭据' }); return }

    const { promptText, rows } = upstream(ns, es, id)
    const basePrompt = promptText || d.text || ''
    const skuNode = es.filter(e => e.target === id && e.targetHandle === HANDLE.items)
      .map(e => ns.find(n => n.id === e.source))
      .find(n => n?.data.kind === 'sku')?.data as SkuData | undefined

    const jobs = rows.length
      ? rows.map((row, i) => {
        const { sku, product } = parseRow(row, i)
        const prompt = renderTpl(skuNode?.template || '{{product}}', { sku, product, index: i + 1 })
        return { label: sku, prompt: `${basePrompt}${basePrompt ? '，' : ''}${prompt}` }
      })
      : [{ label: '', prompt: basePrompt }]

    setImageState(id, { state: 'running', error: undefined, images: [] })
    const got: string[] = []
    let lastErr = ''
    for (const job of jobs) {
      try {
        const r = await api.post<{ ok: boolean; data: unknown; error?: string }>('/invoke', {
          model: d.model, capability: 'image_sync', prompt: job.prompt,
          params: { size: d.size, n: Math.max(1, d.count || 1) },
        })
        if (!r.ok) { lastErr = r.error || '上游返回失败'; continue }
        const imgs = pickImages(r.data)
        if (!imgs.length) { lastErr = '返回里没有找到图片地址'; continue }
        got.push(...imgs)
        setImageState(id, { images: [...got] })
      } catch (e) {
        lastErr = String((e as Error).message || e)
      }
    }
    const cur = nodesRef.current.find(n => n.id === id)?.data as ImageData | undefined
    const prev = cur?.history || []
    const nextHistory = [...prev, ...got]
    setImageState(id, { state: got.length ? 'ok' : 'error', images: got, history: nextHistory,
      idx: nextHistory.length - 1, error: got.length ? undefined : lastErr })

    /* 向下游输出节点汇总 */
    setNodes(ns2 => ns2.map(n => {
      if (n.data.kind !== 'output') return n
      const fed = es.some(e => e.source === id && e.target === n.id)
      if (!fed) return n
      const all = es.filter(e => e.target === n.id).flatMap(e => {
        const src = ns2.find(x => x.id === e.source)
        return src?.data.kind === 'image' ? (src.data as ImageData).images : []
      })
      return { ...n, data: { ...(n.data as OutputData), images: [...new Set([...all, ...got])] } as AnyData }
    }))
  }, [setImageState, setNodes])

  const runCardNode = useCallback(async (id: string) => {
    const node = nodesRef.current.find(n => n.id === id)
    if (!node || node.data.kind !== 'card') return
    const d = node.data as CardData
    const spec = NODE_REGISTRY.find(n => n.nodeType === d.nodeType)
    if (!spec?.cap) { update(id, { state: 'error', error: '该节点无需运行' }); return }
    if (!d.model) { update(id, { state: 'error', error: '未选择模型：在右侧检查器里选模型' }); return }

    const isAsync = spec.cap === 'video_async' || spec.cap === 'audio' || spec.cap === 'image_async'
    update(id, { state: 'running', error: undefined, images: [], text: '', taskId: undefined })

    /* 异步任务：提交 → 真轮询，可取消 */
    if (isAsync) {
      const ctl = { cancelled: false, taskId: '' }
      abortRef.current.set(id, ctl)
      try {
        const sub = await api.post<{ ok: boolean; task_id?: string; error?: string }>('/invoke/async', {
          model: d.model, capability: spec.cap, prompt: d.prompt, params: { size: d.size, n: 1 },
        })
        if (ctl.cancelled) { update(id, { state: 'error', error: '已取消' }); return }
        if (!sub.ok || !sub.task_id) { update(id, { state: 'error', error: sub.error || '上游未返回 task_id' }); return }
        ctl.taskId = sub.task_id
        update(id, { taskId: sub.task_id })
        const t0 = Date.now()
        while (true) {
          await new Promise(r => setTimeout(r, 3000))
          if (ctl.cancelled) { update(id, { state: 'error', error: '已取消' }); return }
          const st = await api.get<{ ok: boolean; status: string; data: unknown; error?: string }>(`/invoke/async/${sub.task_id}?model=${encodeURIComponent(d.model)}`)
          if (!st.ok) { update(id, { state: 'error', error: st.error || '轮询失败' }); return }
          const s = st.status
          if (s === 'succeeded' || s === 'success' || s === 'ready' || s === 'completed' || s === 'done') {
            const imgs = pickImages(st.data)
            if (imgs.length) {
              const cur = nodesRef.current.find(n => n.id === id)?.data as CardData | undefined
              const nextHistory = [...(cur?.history || []), ...imgs]
              update(id, { state: 'ok', images: imgs, history: nextHistory, idx: nextHistory.length - 1 })
            } else update(id, { state: 'ok', text: pickText(st.data) || JSON.stringify(st.data).slice(0, 400) })
            return
          }
          if (s === 'failed' || s === 'error' || s === 'cancelled') { update(id, { state: 'error', error: `上游任务 ${s}` }); return }
          if (Date.now() - t0 > 10 * 60 * 1000) { update(id, { state: 'error', error: '轮询超时（10 分钟）' }); return }
          // 其余状态（pending/queued/running/processing）继续轮询
        }
      } catch (e) { update(id, { state: 'error', error: String((e as Error).message || e) }) }
      finally { abortRef.current.delete(id) }
      return
    }

    /* 同步任务（chat / image_sync） */
    try {
      const r = await api.post<{ ok: boolean; data: unknown; error?: string }>('/invoke', {
        model: d.model, capability: spec.cap, prompt: d.prompt, params: { size: d.size, n: 1 },
      })
      if (!r.ok) { update(id, { state: 'error', error: r.error || '上游失败' }); return }
      const imgs = pickImages(r.data)
      if (imgs.length) {
        const cur = nodesRef.current.find(n => n.id === id)?.data as CardData | undefined
        const prev = cur?.history || []
        const nextHistory = [...prev, ...imgs]
        update(id, { state: 'ok', images: imgs, history: nextHistory, idx: nextHistory.length - 1 })
      } else update(id, { state: 'ok', text: pickText(r.data) || JSON.stringify(r.data).slice(0, 400) })
    } catch (e) { update(id, { state: 'error', error: String((e as Error).message || e) }) }
  }, [update])

  const runOne = useCallback((id: string) => {
    const n = nodesRef.current.find(x => x.id === id)
    if (!n) return
    if (n.data.kind === 'image') void runImageNode(id)
    else if (n.data.kind === 'card') void runCardNode(id)
  }, [runImageNode, runCardNode])

  /* 取消：本地标记 + 尽力取消上游 task */
  const cancelNode = useCallback(async (id: string) => {
    const n = nodesRef.current.find(x => x.id === id)
    const ctl = abortRef.current.get(id)
    if (ctl) {
      ctl.cancelled = true
      if (ctl.taskId) {
        const model = n?.data.kind === 'card' ? (n.data as CardData).model : ''
        await api.post(`/invoke/async/${ctl.taskId}/cancel`, { model }).catch(() => {})
      }
    }
    // 同步任务无 task，直接标记取消
    if (!ctl) update(id, { state: 'error', error: '已取消' })
  }, [update])

  const flip = useCallback((id: string, dir: number) => {
    const n = nodesRef.current.find(x => x.id === id)
    if (!n) return
    const d = n.data as { history?: string[]; idx?: number; images?: string[] }
    const hist = d.history || []
    if (!hist.length) return
    const idx = Math.max(0, Math.min(hist.length - 1, (d.idx ?? hist.length - 1) + dir))
    const patch: Record<string, unknown> = { idx }
    if (n.data.kind === 'image' || n.data.kind === 'card') patch.images = [hist[idx]]
    update(id, patch)
  }, [update])

  const runAll = useCallback(async () => {
    if (running.current) return
    running.current = true
    setBanner('')
    const order = topoOrder(nodesRef.current, edgesRef.current)
    const targets = order.filter(id => nodesRef.current.find(n => n.id === id)?.data.kind === 'image')
    try {
      for (const id of targets) {
        // 串行执行：批量任务本身已在内部逐条跑，避免把上游限流打满
        await runImageNode(id)
      }
      setBanner(targets.length ? `已运行 ${targets.length} 个生成节点` : '画布上没有「生成图片」节点')
    } finally { running.current = false }
  }, [runImageNode])

  const addNode = useCallback((kind: AnyData['kind']) => {
    const pos = screenToFlowPosition({ x: window.innerWidth / 2 - 60, y: window.innerHeight / 2 - 40 })
    const id = `n-${kind}-${Date.now().toString(36)}`
    const base: Record<string, AnyData> = {
      prompt: { kind: 'prompt', text: '' } as PromptData,
      text: { kind: 'text', text: '', title: '文本' } as TextData,
      sku: { kind: 'sku', rows: '', template: '{{product}}' } as SkuData,
      image: { kind: 'image', model: models[0] || '', size: '1024x1024', count: 1, text: '', state: 'idle', images: [], history: [], idx: 0 } as ImageData,
      output: { kind: 'output', images: [], title: '画布导出' } as OutputData,
    }
    commit()
    setNodes(ns => [...ns, { id, type: kind, position: pos, data: base[kind] } as FlowNode])
    setSelId(id)
  }, [models, screenToFlowPosition, setNodes, commit])

  const addSpecNode = useCallback((key: string) => {
    const spec = NODE_REGISTRY.find(n => n.key === key)
    if (!spec) return
    const pos = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 - 40 })
    const id = `n-${key}-${Date.now().toString(36)}`
    commit()
    if (spec.flowType === 'prompt') { setNodes(ns => [...ns, { id, type: 'prompt', position: pos, data: { kind: 'prompt', text: '' } as AnyData }]); setSelId(id); return }
    if (spec.flowType === 'group') { setNodes(ns => [...ns, { id, type: 'group', position: pos, data: { title: '分组' } as unknown as AnyData, style: { width: spec.w, height: spec.h } }]); setSelId(id); return }
    if (spec.flowType === 'sku') { setNodes(ns => [...ns, { id, type: 'sku', position: pos, data: { kind: 'sku', rows: '', template: '{{product}}' } as AnyData }]); setSelId(id); return }
    if (spec.flowType === 'junction') { setNodes(ns => [...ns, { id, type: 'junction', position: pos, data: { kind: 'junction', title: '转接' } as AnyData, style: { width: spec.w, height: spec.h } }]); setSelId(id); return }
    const cd: CardData = { kind: 'card', nodeType: spec.nodeType!, title: spec.title, prompt: '', model: models[0] || '', size: '1024x1024', count: 1, state: 'idle', images: [], text: '', history: [], idx: 0 }
    setNodes(ns => [...ns, { id, type: 'card', position: pos, data: cd as AnyData, style: { width: spec.w } }])
    setSelId(id)
  }, [models, screenToFlowPosition, setNodes, commit])

  const delSelected = useCallback(() => {
    if (!selId) return
    commit()
    const target = nodesRef.current.find(n => n.id === selId)
    if (target?.type === 'group') {
      const gpos = target.position
      setNodes(prev => prev.filter(n => n.id !== selId).map(n =>
        n.parentId === selId ? { ...n, parentId: undefined, position: { x: n.position.x + gpos.x, y: n.position.y + gpos.y } } : n))
    } else {
      setNodes(ns => ns.filter(n => n.id !== selId))
    }
    setEdges(es => es.filter(e => e.source !== selId && e.target !== selId))
    setSelId('')
  }, [selId, commit, setEdges, setNodes])

  const genNodes = nodes.filter(n =>
    n.data.kind === 'image' || (n.data.kind === 'card' && !!NODE_REGISTRY.find(x => x.nodeType === (n.data as CardData).nodeType)?.cap))
  const runningCount = genNodes.filter(n => (n.data as { state?: string }).state === 'running').length

  const exportPng = useCallback(async () => {
    const el = document.querySelector('.react-flow__viewport') as HTMLElement | null
    if (!el) { setBanner('画布未就绪'); return }
    try {
      const dataUrl = await toPng(el, { backgroundColor: '#0e1117' })
      const b64 = dataUrl.replace(/^data:image\/png;base64,/, '')
      const path = await invoke<string>('cx_export_file', { name: 'canvasx.png', contentBase64: b64 })
      setBanner(`已导出到：${path}`)
    } catch (e) { setBanner(`导出失败：${(e as Error).message || e}`) }
  }, [])

  const exportJson = useCallback(() => {
    const blob = new Blob([JSON.stringify({ version: 1, nodes, edges }, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'canvasx-workflow.json'
    a.click()
    URL.revokeObjectURL(a.href)
  }, [nodes, edges])

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable)) return
      const k = e.key.toLowerCase()
      if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo() }
      else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo() }
      else if ((e.ctrlKey || e.metaKey) && k === 'g') { e.preventDefault(); if (e.shiftKey) ungroupSelected(); else groupSelected() }
      else if (k === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); void fitView({ padding: 0.2 }) }
      else if (k === 'escape') { e.preventDefault(); setNodeMenuOpen(false); setLibOpen(false); setQueueOpen(false); setShortcutOpen(false) }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [undo, redo, groupSelected, fitView])

  const onNodeDragStop = useCallback(() => commit(true), [commit])

  const saveNow = useCallback(async () => {
    try {
      const d = await api.put<{ version: number }>(`/canvas/${docId}`, { version: versionRef.current, nodes: nodesRef.current, edges: edgesRef.current, viewport: {} })
      versionRef.current = d.version
      setBanner('已保存')
    } catch (e) {
      setBanner(`保存失败：${(e as Error).message || e}`)
    }
  }, [docId])

  const ctxValue = useMemo(() => ({ update, runOne, flip }), [update, runOne, flip])

  const selected = nodes.find(n => n.id === selId)
  const selData = selected?.data

  return (
    <CanvasCtx.Provider value={ctxValue}>
      <div className="cx-wrap">
        <div className="cx-topbar">
          {onBack && <button className="btn" onClick={onBack}>← 返回</button>}
          <input className="cx-title" value={title || ''} onChange={e => onRename?.(e.target.value)} placeholder="画布名称" />
          <button className="btn btn-primary" onClick={() => void saveNow()}>保存</button>
        </div>
        <div className="cx-toolbar">
          <button className="btn btn-primary" onClick={() => setNodeMenuOpen(v => !v)}>＋ 添加节点</button>
          <button className="btn" onClick={() => addNode('output')}>+ 输出</button>
          <span className="cx-sep" />
          <button className="btn btn-primary" onClick={() => void runAll()}>▶ 运行全部</button>
          <button className="btn" onClick={delSelected} disabled={!selId}>删除选中</button>
          <span className="cx-sep" />
          <button className="btn" onClick={() => void fitView({ padding: 0.2 })}>适配视图</button>
          <button className="btn" onClick={() => setQueueOpen(v => !v)}>队列{runningCount ? `(${runningCount})` : ''}</button>
          <button className="btn" onClick={() => setShortcutOpen(v => !v)}>快捷键</button>
          <button className="btn" onClick={() => void exportPng()}>导出 PNG</button>
          <button className="btn" onClick={() => setLibOpen(v => !v)}>📚 资产库{lib.length ? `(${lib.length})` : ''}</button>
          <button className="btn" onClick={exportJson}>导出 JSON</button>
          <span className="cx-spacer" />
          {modelErr && <span className="cx-tag warn" title={modelErr}>模型目录未就绪</span>}
        </div>
        {banner && <div className="cx-banner">{banner}</div>}
        {modelErr && (
          <div className="cx-banner warn">
            模型目录拉取失败：{modelErr} —— 到「设置」里填你的中转站 Key（BYOK）后回到画布重试。
          </div>
        )}

        {queueOpen && (
          <div className="cx-panel">
            <div className="cx-panel-head">任务队列 <span className="cx-tag">{runningCount} 运行中</span>
              <button className="btn" style={{ marginLeft: 'auto', padding: '2px 8px' }} onClick={() => setQueueOpen(false)}>×</button></div>
            {!genNodes.length && <div className="cx-empty">暂无生成节点</div>}
            {genNodes.map(n => {
              const st = (n.data as { state?: string }).state || 'idle'
              return (
                <div className="cx-queue-item" key={n.id}>
                  <span className={`cx-tag ${st === 'running' ? 'run' : st === 'error' ? 'err' : ''}`}>{st}</span>
                  <b>{(n.data as { title?: string }).title || (n.data.kind === 'image' ? '生成图片' : (n.data as CardData).nodeType)}</b>
                  <button className="btn" style={{ padding: '2px 8px' }} onClick={() => setCenter(n.position.x, n.position.y, { zoom: 1 })}>定位</button>
                  {st === 'running' && <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void cancelNode(n.id)}>取消</button>}
                </div>
              )
            })}
          </div>
        )}
        {shortcutOpen && (
          <div className="cx-panel cx-shortcuts">
            <div className="cx-panel-head">快捷键
              <button className="btn" style={{ marginLeft: 'auto', padding: '2px 8px' }} onClick={() => setShortcutOpen(false)}>×</button></div>
            {SHORTCUT_GROUPS.map(g => (
              <div className="cx-sc-sec" key={g.title}>
                <div className="cx-sc-title">{g.title}</div>
                {g.items.map(([name, key], i) => (
                  <div className="cx-sc-row" key={i}>
                    <span>{name}</span>
                    <kbd>{key}</kbd>
                  </div>
                ))}
              </div>
            ))}
            <div className="cx-sc-foot">列表按当前画布实现整理；不同工具、选中状态与权限会影响可用操作。</div>
          </div>
        )}
        {nodeMenuOpen && (
          <div className="cx-menu" onMouseLeave={() => setNodeMenuOpen(false)}>
            {(['素材', '生成', 'AI', '数据', '布局', '流程', '文本'] as const).map(cat => (
              <div className="cx-menu-sec" key={cat}>
                <div className="cx-menu-title">{cat}</div>
                {NODE_REGISTRY.filter(n => n.cat === cat).map(n => (
                  <button key={n.key} className="cx-menu-item" onClick={() => { addSpecNode(n.key); setNodeMenuOpen(false) }}>
                    <b>{n.title}</b><small>{n.w}×{n.h}</small>
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}
        {libOpen && (
          <div className="cx-drawer">
            <div className="cx-drawer-head">提示词资产库</div>
            {!lib.length && <div className="cx-empty">暂无资产（resources/asset-library.json）</div>}
            {lib.map(a => (
              <button key={a.id} className="cx-lib-item" onClick={() => {
                const id = `n-prompt-${Date.now().toString(36)}`
                const pos = screenToFlowPosition({ x: window.innerWidth / 2 - 100, y: window.innerHeight / 2 - 60 })
                setNodes(ns => [...ns, { id, type: 'prompt', position: pos, data: { kind: 'prompt', text: a.prompt } } as FlowNode])
                setSelId(id); setLibOpen(false)
              }}>
                <b>{a.title}</b>
                <small>{a.promptRole || 'prompt'}</small>
              </button>
            ))}
          </div>
        )}
        <div className="cx-body">
          <div className="cx-flow">
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              onNodeClick={(_e, n) => setSelId(n.id)}
              onPaneClick={() => setSelId('')}
              onSelectionChange={({ nodes: sel }) => setSelIds(sel.map(n => n.id))}
              onNodeDragStop={onNodeDragStop}
              deleteKeyCode={['Delete', 'Backspace']}
              minZoom={0.2}
              maxZoom={2.5}
              proOptions={PRO_OPTIONS}
              defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
            >
              <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="#243044" />
              <Controls showInteractive={false} />
              <MiniMap pannable zoomable nodeColor="#2a3242" maskColor="rgba(10,14,20,.7)" />
            </ReactFlow>
          </div>

          <aside className="cx-inspector">
            {!selected && <div className="cx-empty">选中一个节点查看 / 编辑参数</div>}
            {selected && selData?.kind === 'prompt' && (
              <>
                <h3>提示词节点</h3>
                <label className="label">画面描述</label>
                <textarea className="textarea" rows={8} value={(selData as PromptData).text}
                  onChange={e => update(selected.id, { text: e.target.value })} />
                <p className="muted small">连到「生成图片」左侧 text 接口即可作为提示词。</p>
              </>
            )}
            {selected && selData?.kind === 'sku' && (
              <>
                <h3>SKU 循环节点</h3>
                <label className="label">每行一个：SKU|商品描述</label>
                <textarea className="textarea" rows={8} value={(selData as SkuData).rows}
                  onChange={e => update(selected.id, { rows: e.target.value })} />
                <label className="label" style={{ marginTop: 12 }}>模板（支持 {'{{sku}} {{product}} {{index}}'}）</label>
                <input className="input" value={(selData as SkuData).template}
                  onChange={e => update(selected.id, { template: e.target.value })} />
              </>
            )}
            {selected && selData?.kind === 'image' && (
              <>
                <h3>生成图片节点</h3>
                <label className="label">模型</label>
                <select className="select" value={(selData as ImageData).model}
                  onChange={e => update(selected.id, { model: e.target.value })}>
                  {!models.length && <option value="">（未加载，请先配置 Key）</option>}
                  {models.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
                <label className="label" style={{ marginTop: 12 }}>尺寸</label>
                <select className="select" value={(selData as ImageData).size}
                  onChange={e => update(selected.id, { size: e.target.value })}>
                  {sizes.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
                <label className="label" style={{ marginTop: 12 }}>每项张数</label>
                <input className="input" type="number" min={1} max={4} value={(selData as ImageData).count}
                  onChange={e => update(selected.id, { count: Math.max(1, Math.min(4, Number(e.target.value) || 1)) })} />
                <label className="label" style={{ marginTop: 12 }}>无上游提示词时的文案</label>
                <textarea className="textarea" rows={3} value={(selData as ImageData).text}
                  onChange={e => update(selected.id, { text: e.target.value })} />
                <button className="btn btn-primary" style={{ marginTop: 14, width: '100%' }}
                  onClick={() => runOne(selected.id)}>运行此节点</button>
                {((selData as ImageData).history || []).length > 1 && (
                  <div className="row tight" style={{ marginTop: 10 }}>
                    <button className="btn" onClick={() => flip(selected.id, -1)}>←</button>
                    <span className="muted small">{((selData as ImageData).idx ?? 0) + 1}/{((selData as ImageData).history || []).length}</span>
                    <button className="btn" onClick={() => flip(selected.id, 1)}>→</button>
                  </div>
                )}
                {(selData as ImageData).error && <div className="cx-err" style={{ marginTop: 10 }}>{(selData as ImageData).error}</div>}
              </>
            )}
            {selected && selData?.kind === 'card' && (
              <>
                <h3>{(selData as CardData).title} 节点</h3>
                <label className="label">提示词</label>
                <textarea className="textarea" rows={4} value={(selData as CardData).prompt}
                  onChange={e => update(selected.id, { prompt: e.target.value })} />
                <label className="label" style={{ marginTop: 12 }}>模型</label>
                <select className="select" value={(selData as CardData).model}
                  onChange={e => update(selected.id, { model: e.target.value })}>
                  {!models.length && <option value="">（未加载，先配 Key）</option>}
                  {models.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
                <label className="label" style={{ marginTop: 12 }}>尺寸</label>
                <input className="input" value={(selData as CardData).size}
                  onChange={e => update(selected.id, { size: e.target.value })} />
                <button className="btn btn-primary" style={{ marginTop: 14, width: '100%' }}
                  onClick={() => runOne(selected.id)}>运行此节点</button>
                {((selData as CardData).history || []).length > 1 && (
                  <div className="row tight" style={{ marginTop: 10 }}>
                    <button className="btn" onClick={() => flip(selected.id, -1)}>←</button>
                    <span className="muted small">{((selData as CardData).idx ?? 0) + 1}/{((selData as CardData).history || []).length}</span>
                    <button className="btn" onClick={() => flip(selected.id, 1)}>→</button>
                  </div>
                )}
                {(selData as CardData).error && <div className="cx-err" style={{ marginTop: 10 }}>{(selData as CardData).error}</div>}
              </>
            )}
            {selected && selData?.kind === 'output' && (
              <>
                <h3>输出节点</h3>
                <label className="label">文件名前缀</label>
                <input className="input" value={(selData as OutputData).title}
                  onChange={e => update(selected.id, { title: e.target.value })} />
                <p className="muted small">点击缩略图另存为 PNG。生成结果同时写入本地素材库。</p>
              </>
            )}
          </aside>
        </div>
      </div>
    </CanvasCtx.Provider>
  )
}

export default function CanvasWorkspace(props: { docId: string; title?: string; onBack?: () => void; onRename?: (t: string) => void }) {
  return (
    <ReactFlowProvider>
      <Workspace {...props} />
    </ReactFlowProvider>
  )
}
