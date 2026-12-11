import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant, Controls, MiniMap,
  Handle, Position, addEdge, useEdgesState, useNodesState, useReactFlow,
  type Connection, type NodeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './canvas.css'
import { api } from '../api/client'
import {
  HANDLE, parseRow, pickImages, renderTpl, topoOrder, upstream,
  type AnyData, type FlowEdge, type FlowNode, type GraphFile,
  type ImageData, type OutputData, type PromptData, type SkuData, type TextData,
} from './graph'

/* ── 节点数据更新通道（避免把函数塞进 node.data 导致无法序列化）── */
type Ctx = { update: (id: string, patch: Record<string, unknown>) => void; runOne: (id: string) => void }
const CanvasCtx = createContext<Ctx>({ update: () => {}, runOne: () => {} })

const STORE = 'canvasx.graph.v2'

const MODELS_CACHE = 'canvasx.models.image'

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

const nodeTypes = { prompt: PromptNode, text: TextNoteNode, sku: SkuNode, image: ImageNode, output: OutputNode }

/* ── 默认图 ─────────────────────────────────────────────────── */
function defaultGraph(): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes: FlowNode[] = [
    { id: 'n-prompt', type: 'prompt', position: { x: 40, y: 80 }, data: { kind: 'prompt', text: '白色背景，柔和顶光，商品居中，细节清晰，商业摄影质感' } },
    { id: 'n-sku', type: 'sku', position: { x: 40, y: 280 }, data: { kind: 'sku', rows: 'SKU-001|黑色保温杯 500ml 不锈钢\nSKU-002|奶油色陶瓷马克杯 带盖', template: '{{product}}，电商主图' } },
    {
      id: 'n-image', type: 'image', position: { x: 360, y: 160 },
      data: { kind: 'image', model: '', size: '1024x1024', count: 1, text: '', state: 'idle', images: [] },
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

function loadGraph(): { nodes: FlowNode[]; edges: FlowEdge[] } {
  try {
    const raw = localStorage.getItem(STORE)
    if (!raw) return defaultGraph()
    const g = JSON.parse(raw) as GraphFile
    if (!Array.isArray(g.nodes) || !g.nodes.length) return defaultGraph()
    return { nodes: g.nodes, edges: g.edges || [] }
  } catch { return defaultGraph() }
}

/* ── 画布主体 ───────────────────────────────────────────────── */
function Workspace() {
  const initial = useMemo(loadGraph, [])
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(initial.nodes)
  const [edges, setEdges, onEdgesChange] = useEdgesState<FlowEdge>(initial.edges)
  const [selId, setSelId] = useState('')
  const [models, setModels] = useState<string[]>([])
  const [sizes, setSizes] = useState<string[]>(['1024x1024'])
  const [modelErr, setModelErr] = useState('')
  const [banner, setBanner] = useState('')
  const [libOpen, setLibOpen] = useState(false)
  const [lib, setLib] = useState<{ id: string; title: string; prompt: string; promptRole?: string }[]>([])
  const { screenToFlowPosition, fitView } = useReactFlow()
  const running = useRef(false)
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes
  const edgesRef = useRef(edges)
  edgesRef.current = edges

  /* 持久化 */
  useEffect(() => {
    const t = window.setTimeout(() => {
      try { localStorage.setItem(STORE, JSON.stringify({ version: 1, nodes, edges })) } catch { /* 配额忽略 */ }
    }, 300)
    return () => window.clearTimeout(t)
  }, [nodes, edges])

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

  /* 资产库（提示词预设，dx-canvas-asset-library/v1） */
  useEffect(() => {
    api.get<{ items: { id: string; kind: string; title: string; prompt: string; promptRole?: string }[] }>('/asset-library')
      .then(r => setLib((r.items || []).filter(i => i.kind === 'prompt' || i.kind === 'workflow')))
      .catch(() => setLib([]))
  }, [])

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
    setImageState(id, { state: got.length ? 'ok' : 'error', images: got, error: got.length ? undefined : lastErr })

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

  const runOne = useCallback((id: string) => { void runImageNode(id) }, [runImageNode])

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
    const base: Record<AnyData['kind'], AnyData> = {
      prompt: { kind: 'prompt', text: '' } as PromptData,
      text: { kind: 'text', text: '', title: '文本' } as TextData,
      sku: { kind: 'sku', rows: '', template: '{{product}}' } as SkuData,
      image: { kind: 'image', model: models[0] || '', size: '1024x1024', count: 1, text: '', state: 'idle', images: [] } as ImageData,
      output: { kind: 'output', images: [], title: '画布导出' } as OutputData,
    }
    setNodes(ns => [...ns, { id, type: kind, position: pos, data: base[kind] } as FlowNode])
    setSelId(id)
  }, [models, screenToFlowPosition, setNodes])

  const delSelected = useCallback(() => {
    if (!selId) return
    setNodes(ns => ns.filter(n => n.id !== selId))
    setEdges(es => es.filter(e => e.source !== selId && e.target !== selId))
    setSelId('')
  }, [selId, setEdges, setNodes])

  const exportJson = useCallback(() => {
    const blob = new Blob([JSON.stringify({ version: 1, nodes, edges }, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'canvasx-workflow.json'
    a.click()
    URL.revokeObjectURL(a.href)
  }, [nodes, edges])

  const onConnect = useCallback((c: Connection) => {
    setEdges(es => addEdge({ ...c, id: `e-${Date.now().toString(36)}` }, es))
  }, [setEdges])

  const selected = nodes.find(n => n.id === selId)
  const selData = selected?.data

  return (
    <CanvasCtx.Provider value={{ update, runOne }}>
      <div className="cx-wrap">
        <div className="cx-toolbar">
          <button className="btn" onClick={() => addNode('prompt')}>+ 提示词</button>
          <button className="btn" onClick={() => addNode('sku')}>+ SKU 循环</button>
          <button className="btn" onClick={() => addNode('text')}>+ 文本</button>
          <button className="btn" onClick={() => addNode('image')}>+ 生成图片</button>
          <button className="btn" onClick={() => addNode('output')}>+ 输出</button>
          <span className="cx-sep" />
          <button className="btn btn-primary" onClick={() => void runAll()}>▶ 运行全部</button>
          <button className="btn" onClick={delSelected} disabled={!selId}>删除选中</button>
          <span className="cx-sep" />
          <button className="btn" onClick={() => void fitView({ padding: 0.2 })}>适配视图</button>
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
              fitView
              minZoom={0.2}
              maxZoom={2.5}
              proOptions={{ hideAttribution: true }}
              defaultEdgeOptions={{ animated: false }}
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
                {(selData as ImageData).error && <div className="cx-err" style={{ marginTop: 10 }}>{(selData as ImageData).error}</div>}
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

export default function CanvasWorkspace() {
  return (
    <ReactFlowProvider>
      <Workspace />
    </ReactFlowProvider>
  )
}
