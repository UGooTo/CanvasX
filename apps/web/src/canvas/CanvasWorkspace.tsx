import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, ReactFlowProvider, Background, BackgroundVariant, Controls, MiniMap,
  Handle, Position, addEdge, useEdgesState, useNodesState, useReactFlow,
  NodeResizer, SelectionMode, ViewportPortal, useStoreApi, experimental_useOnNodesChangeMiddleware,
  ConnectionMode,
  type Connection, type NodeChange, type NodeProps, type EdgeChange,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './canvas.css'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { toPng } from 'html-to-image'
import { api } from '../api/client'
import {
  HANDLE, NODE_REGISTRY, nodePorts, parseRow, pickImages, pickText, portsCompatible,
  renderTpl, topoOrder, upstream, upstreamImages, stableNodeIds, computeAlignment,
  buildGenParams, makeRecord, newRequestId, validateGenCard, STICKY_COLORS, parseTable,
  specOf, pluginParamDefaults, renderPluginPrompt,
  type AlignLine, type AnyData, type CardData, type FlowEdge, type FlowNode, type GenParams,
  type GenRecord, type ImageData, type JunctionData, type OutputData, type PortType,
  type PromptData, type SkuData, type TextData,
} from './graph'
import { loadRegistry, invalidateRegistry, pluginSpecs, pluginSpec } from '../plugins/registry'
import PluginParams from '../plugins/PluginParams'
import { runAppBridge } from '../plugins/appBridge'

/* ── 节点数据更新通道（避免把函数塞进 node.data 导致无法序列化）── */
type Ctx = {
  update: (id: string, patch: Record<string, unknown>) => void
  runOne: (id: string) => void
  flip: (id: string, dir: number) => void
  /** 复现某条溯源记录：用记录的入参重跑 */
  reproduce: (id: string, record: GenRecord) => void
  /** 节点稳定编号（G-XXXXXXXX），同文档内唯一稳定 */
  stampOf: (id: string) => string
}
const CanvasCtx = createContext<Ctx>({ update: () => {}, runOne: () => {}, flip: () => {}, reproduce: () => {}, stampOf: () => '' })

const MODELS_CACHE = 'canvasx.models.image'

/* React Flow 会把 defaultEdgeOptions 加入 props 同步依赖列表（fieldsToTrack），
   每次渲染都新建对象会让 StoreUpdater 无限 setState → React #185。
   必须模块级常量保持引用稳定。 */
const DEFAULT_EDGE_OPTIONS = { animated: false } as const
const PRO_OPTIONS = { hideAttribution: true } as const
/* 同理：snapGrid / deleteKeyCode 是数组（StoreUpdater 跟踪字段 / GraphView 每次重建 props），
   内联数组引用不稳定，必须提为模块级常量。 */
const SNAP_GRID: [number, number] = [8, 8]

function NodeShell({ id, title, kind, selected, children, right, resizable = false, stickyColor }: {
  id: string; title: string; kind: string; selected?: boolean; children: React.ReactNode
  right?: React.ReactNode; resizable?: boolean; stickyColor?: string
}) {
  const { update, stampOf } = useContext(CanvasCtx)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const colorVars = stickyColor
    ? ({ '--sticky-bg': `var(--sticky-${stickyColor})`, '--sticky-bd': `var(--sticky-${stickyColor}-bd)` } as React.CSSProperties)
    : undefined
  return (
    <div className={`cx-node kind-${kind} ${selected ? 'sel' : ''} ${stickyColor ? 'is-sticky' : ''}`} style={colorVars}>
      {resizable && <NodeResizer minWidth={200} minHeight={120} color="var(--accent)" />}
      <div className="cx-node-head">
        <span className="cx-dot" />
        <span className="cx-node-title" title={stampOf(id) ? `编号 G-${stampOf(id)}` : ''}
          onDoubleClick={e => { e.stopPropagation(); setEditing(true); setDraft(title) }}>
          {editing ? (
            <input className="cx-title-in nodrag" autoFocus value={draft}
              onChange={e => setDraft(e.target.value)}
              onBlur={() => { setEditing(false); if (draft !== title) update(id, { title: draft }) }}
              onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(false) }} />
          ) : title}
        </span>
        {stampOf(id) && <span className="cx-stamp">G-{stampOf(id)}</span>}
        {right && <span className="cx-node-right">{right}</span>}
      </div>
      <div className="cx-node-body">{children}</div>
    </div>
  )
}

/** 带类型标签的端口：悬停/连线时浮出类型名（连接校验 UI 收尾） */
function PortHandle({ type, position, id, style, label }: {
  type: 'source' | 'target'; position: Position; id: string; style?: React.CSSProperties; label?: string
}) {
  return (
    <Handle type={type} position={position} id={id} className="cx-handle" style={style} data-label={label}>
      {label && <span className="cx-port-label">{label}</span>}
    </Handle>
  )
}

/* ── 提示词节点 ─────────────────────────────────────────────── */
function PromptNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as PromptData
  const { update } = useContext(CanvasCtx)
  return (
    <NodeShell id={id} title="提示词" kind="prompt" selected={selected}>
      <textarea
        className="cx-ta nodrag"
        rows={4}
        value={d.text}
        placeholder="描述你要的画面，可换行"
        onChange={e => update(id, { text: e.target.value })}
      />
      <PortHandle type="source" position={Position.Right} id={HANDLE.text} label="text" />
    </NodeShell>
  )
}


/* ── 纯文本便签节点 ───────────────────────────────────────── */
function TextNoteNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as TextData
  const { update } = useContext(CanvasCtx)
  return (
    <NodeShell id={id} title={d.title || '文本'} kind="text" selected={selected}>
      <textarea
        className="cx-ta nodrag"
        rows={5}
        value={d.text}
        placeholder="便签 / 纯文本，连到生成节点左侧即可当提示词"
        onChange={e => update(id, { text: e.target.value })}
      />
      <PortHandle type="source" position={Position.Right} id={HANDLE.text} label="text" />
    </NodeShell>
  )
}

/* ── SKU 循环节点 ───────────────────────────────────────────── */
function SkuNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as SkuData
  const { update } = useContext(CanvasCtx)
  const n = d.rows.split('\n').filter(s => s.trim()).length
  return (
    <NodeShell id={id} title="SKU 循环" kind="sku" selected={selected} right={<span className="cx-tag">{n} 项</span>}>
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
      <PortHandle type="source" position={Position.Right} id={HANDLE.items} label="text[]" />
    </NodeShell>
  )
}

/* ── 生图节点 ───────────────────────────────────────────────── */
function ImageNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as ImageData
  const { update, runOne, flip } = useContext(CanvasCtx)
  const badge = d.state === 'queued' ? <span className="cx-tag warn">排队中</span>
    : d.state === 'running' ? <span className="cx-tag run">生成中</span>
    : d.state === 'ok' ? <span className="cx-tag ok">{d.images.length} 张</span>
      : d.state === 'error' ? <span className="cx-tag err">失败</span>
        : <span className="cx-tag">待运行</span>
  const recs = d.records || []
  const hist = d.history || []
  return (
    <NodeShell id={id} title="生成图片" kind="image" selected={selected} right={badge}>
      <PortHandle type="target" position={Position.Left} id={HANDLE.text} style={{ top: 34 }} label="text" />
      <PortHandle type="target" position={Position.Left} id={HANDLE.items} style={{ top: 64 }} label="text[]（多值）" />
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
      {/* 历史缩略图条：所有 generation 结果，可点选回看（溯源） */}
      {hist.length > 0 && (
        <div className="cx-histbar">
          {hist.map((u, i) => (
            <button key={i} className={`cx-hist-item ${(d.idx ?? hist.length - 1) === i ? 'on' : ''}`}
              title={`第 ${i + 1} 次生成${recs[i] ? ` · ${recs[i].model} · ${recs[i].params?.size || ''}` : ''}`}
              onClick={() => flip(id, i - (d.idx ?? hist.length - 1))}>
              <img src={u} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {d.error && <div className="cx-err" title={d.error}>{d.error.slice(0, 120)}</div>}
      <button className="cx-run nodrag" onClick={() => runOne(id)} disabled={d.state === 'running' || d.state === 'queued'}>
        {d.state === 'running' ? '生成中…' : d.state === 'queued' ? '排队中…' : '运行'}
      </button>
      <PortHandle type="source" position={Position.Right} id={HANDLE.images} label="media.image[]" />
    </NodeShell>
  )
}

/* ── 输出节点 ───────────────────────────────────────────────── */
function OutputNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as OutputData
  const { update } = useContext(CanvasCtx)
  return (
    <NodeShell id={id} title="输出 / 导出" kind="output" selected={selected} right={<span className="cx-tag">{d.images.length}</span>}>
      <PortHandle type="target" position={Position.Left} id={HANDLE.images} label="media.image[]（多值）" />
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

/* ── 多维表格全屏编辑器（table 节点）───────────────────────── */
function MiniTable({ t }: { t: { columns: string[]; rows: string[][] } }) {
  return (
    <div className="cx-minitable">
      <table>
        <thead><tr>{t.columns.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
        <tbody>{t.rows.slice(0, 8).map((r, i) => <tr key={i}>{t.columns.map((_, c) => <td key={c}>{r[c]}</td>)}</tr>)}</tbody>
      </table>
      {t.rows.length > 8 && <div className="muted small" style={{ padding: '2px 6px' }}>… 共 {t.rows.length} 行</div>}
    </div>
  )
}

function TableEditor({ id, data, onClose }: { id: string; data: CardData; onClose: () => void }) {
  const { update } = useContext(CanvasCtx)
  const [table, setTable] = useState<{ columns: string[]; rows: string[][] }>(() => {
    if (data.table) return data.table
    return parseTable(data.text || '')
  })
  const setCell = (r: number, c: number, v: string) => {
    setTable(t => ({ columns: t.columns, rows: t.rows.map((row, ri) => ri === r ? row.map((cv, ci) => ci === c ? v : cv) : row) }))
  }
  const addCol = () => setTable(t => ({ columns: [...t.columns, `列${t.columns.length + 1}`], rows: t.rows.map(r => [...r, '']) }))
  const delCol = (c: number) => {
    if (table.columns.length <= 1) return
    setTable(t => ({ columns: t.columns.filter((_, i) => i !== c), rows: t.rows.map(r => r.filter((_, i) => i !== c)) }))
  }
  const addRow = () => setTable(t => ({ columns: t.columns, rows: [...t.rows, t.columns.map(() => '')] }))
  const delRow = (r: number) => setTable(t => ({ columns: t.columns, rows: t.rows.filter((_, i) => i !== r) }))
  const save = () => { update(id, { table, text: '' }); onClose() }
  return (
    <div className="cx-table-modal" onClick={onClose}>
      <div className="cx-table-modal-inner" onClick={e => e.stopPropagation()}>
        <div className="cx-table-modal-head">
          <b>多维表格 · 全屏编辑</b>
          <span className="spacer" />
          <button className="btn" onClick={addCol}>＋ 列</button>
          <button className="btn" onClick={addRow}>＋ 行</button>
          <button className="btn btn-primary" onClick={save}>完成</button>
        </div>
        <div className="cx-table-wrap">
          <table className="cx-table">
            <thead>
              <tr>
                {table.columns.map((col, c) => (
                  <th key={c}>
                    <input className="cx-table-in nodrag" value={col}
                      onChange={e => setTable(t => ({ columns: t.columns.map((cc, ci) => ci === c ? e.target.value : cc), rows: t.rows }))} />
                    <button className="cx-table-del" title="删除列" onClick={() => delCol(c)}>×</button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, r) => (
                <tr key={r}>
                  {table.columns.map((_, c) => (
                    <td key={c}><input className="cx-table-in nodrag" value={row[c] || ''} onChange={e => setCell(r, c, e.target.value)} /></td>
                  ))}
                  <td className="cx-table-rop"><button className="cx-table-del" title="删除行" onClick={() => delRow(r)}>×</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {!table.rows.length && <div className="muted small" style={{ padding: 20, textAlign: 'center' }}>空表，点「＋ 行」添加。</div>}
        </div>
      </div>
    </div>
  )
}

/* ── 通用卡片节点（生成/AI/数据/素材 + 插件）──────────────────────── */
function CardNode({ id, data, selected }: NodeProps) {
  const d = data as unknown as CardData
  const { update, runOne, flip } = useContext(CanvasCtx)
  const spec = specOf(d.nodeType)
  const isPlugin = !!spec?.plugin
  const isGen = !!spec?.cap
  const isAsset = ['image-asset', 'video-asset', 'audio-asset', 'file-asset'].includes(d.nodeType)
  const fileRef = useRef<HTMLInputElement>(null)
  const [tableOpen, setTableOpen] = useState(false)

  const onPick = async (f: File) => {
    const buf = new Uint8Array(await f.arrayBuffer())
    let bin = ''; const CH = 0x8000
    for (let i = 0; i < buf.length; i += CH) bin += String.fromCharCode(...buf.subarray(i, i + CH))
    try {
      const r = await api.post<{ asset: { id: string } }>('/assets', { name: f.name, data_base64: btoa(bin), mime: f.type || 'application/octet-stream' })
      update(id, { assetId: r.asset.id, mime: f.type || 'application/octet-stream' })
    } catch (e) { update(id, { error: String((e as Error).message || e) }) }
  }
  const badge = d.state === 'queued' ? <span className="cx-tag warn">排队中</span>
    : d.state === 'running' ? <span className="cx-tag run">运行中</span>
    : d.state === 'ok' ? <span className="cx-tag ok">完成</span>
    : d.state === 'error' ? <span className="cx-tag err">失败</span> : null
  const ports = nodePorts({ id, data, type: 'card' } as FlowNode)
  const inPorts = ports.ins
  const outPort = ports.out

  /* 插件节点缺失（已卸载/禁用）：只读占位，数据不丢 */
  if (d.plugin && !spec) {
    return (
      <NodeShell id={id} title={d.title || d.nodeType} kind="card" selected={selected} right={badge}>
        {inPorts.map((p, i) => (
          <PortHandle key={`in-${p.type}`} type="target" position={Position.Left} id={p.type}
            style={{ top: 34 + i * 22 }}
            label={`${p.label ? `${p.label} · ` : ''}${p.type}${p.multiple ? '（多值）' : ''}`} />
        ))}
        <div className="cx-hint">插件节点暂不可用（已卸载或停用），数据已保留。</div>
        {!!d.images.length && <div className="cx-thumbs">{d.images.slice(0, 6).map((u, i) => <img key={i} src={u} alt="" />)}</div>}
        {!!d.text && <div className="cx-textout">{d.text}</div>}
        {outPort && <PortHandle type="source" position={Position.Right} id={outPort} label={outPort} />}
      </NodeShell>
    )
  }

  return (
    <NodeShell id={id} title={d.title || spec?.title || d.nodeType} kind="card" selected={selected} right={badge} resizable
      stickyColor={d.nodeType === 'sticky' ? (d.stickyColor || 'yellow') : undefined}>
      {inPorts.map((p, i) => (
        <PortHandle key={`in-${p.type}`} type="target" position={Position.Left} id={p.type}
          style={{ top: 34 + i * 22 }}
          label={`${p.label ? `${p.label} · ` : ''}${p.type}${p.multiple ? '（多值）' : ''}`} />
      ))}
      {d.nodeType === 'sticky' && (
        <>
          <div className="cx-sticky-swatches nodrag">
            {STICKY_COLORS.map(s => (
              <button key={s.key} className={`cx-swatch ${s.key} ${(d.stickyColor || 'yellow') === s.key ? 'on' : ''}`}
                title={s.label} onClick={() => update(id, { stickyColor: s.key })} />
            ))}
          </div>
          <textarea className="cx-ta nodrag" rows={4} value={d.prompt} onChange={e => update(id, { prompt: e.target.value })} placeholder="便签备注" />
        </>
      )}
      {d.nodeType === 'table' && (
        <>
          <button className="cx-run nodrag" onClick={() => setTableOpen(true)}>▤ 全屏编辑表格</button>
          {tableOpen && <TableEditor id={id} data={d} onClose={() => setTableOpen(false)} />}
          {(() => { const t = d.table || parseTable(d.text || ''); return t.columns.length ? <MiniTable t={t} /> : null })()}
        </>
      )}
      {isPlugin && spec?.nodeDef && (
        <>
          <div className="cx-hint">{spec.nodeDef.description || spec.nodeDef.executor?.capability || ''}</div>
          <PluginParams nodeDef={spec.nodeDef} value={d.pluginParams || {}}
            onChange={patch => update(id, { pluginParams: { ...(d.pluginParams || {}), ...patch } })} />
          <button className="cx-run nodrag" onClick={() => runOne(id)} disabled={d.state === 'running' || d.state === 'queued'}>
            {d.state === 'running' ? '运行中…' : d.state === 'queued' ? '排队中…' : '运行'}
          </button>
        </>
      )}
      {!isPlugin && isGen && (
        <>
          <textarea className="cx-ta nodrag" rows={3} value={d.prompt} onChange={e => update(id, { prompt: e.target.value })} placeholder="提示词" />
          <div className="cx-row">
            <input className="cx-in nodrag" value={d.model} onChange={e => update(id, { model: e.target.value })} placeholder="模型" />
            <input className="cx-in narrow nodrag" value={d.size} onChange={e => update(id, { size: e.target.value })} placeholder="尺寸" />
          </div>
          <button className="cx-run nodrag" onClick={() => runOne(id)} disabled={d.state === 'running' || d.state === 'queued'}>{d.state === 'running' ? '运行中…' : d.state === 'queued' ? '排队中…' : '运行'}</button>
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
      {/* 历史缩略图条（generation 溯源） */}
      {(d.history || []).length > 0 && (
        <div className="cx-histbar">
          {d.history.map((u, i) => (
            <button key={i} className={`cx-hist-item ${(d.idx ?? d.history.length - 1) === i ? 'on' : ''}`}
              title={`第 ${i + 1} 次生成${(d.records || [])[i] ? ` · ${(d.records || [])[i].model} · ${(d.records || [])[i].params?.size || ''}` : ''}`}
              onClick={() => flip(id, i - (d.idx ?? d.history.length - 1))}>
              <img src={u} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {!!d.text && d.nodeType !== 'table' && d.outputMode === 'list'
        ? (() => { const t = parseTable(d.text); return t.columns.length ? <MiniTable t={t} /> : <div className="cx-textout">{d.text}</div> })()
        : !!d.text && d.nodeType !== 'table' && <div className="cx-textout">{d.text}</div>}
      {d.error && <div className="cx-err">{d.error.slice(0, 140)}</div>}
      {outPort && <PortHandle type="source" position={Position.Right} id={outPort} label={outPort} />}
    </NodeShell>
  )
}

/* ── 转接点节点 ───────────────────────────────────────────── */
function JunctionNode({ id, data, selected }: NodeProps) {
  const { update } = useContext(CanvasCtx)
  const d = data as unknown as JunctionData
  const mode = d.mode || 'merge'
  return (
    <NodeShell id={id} title="转接" kind="junction" selected={selected}
      right={<button className="cx-mode-btn nodrag" title={mode === 'merge' ? '汇聚：多入一出，点击切换为分支' : '分支：一入多出，点击切换为汇聚'}
        onClick={() => update(id, { mode: mode === 'merge' ? 'branch' : 'merge' })}>
        {mode === 'merge' ? '⇥ 汇聚' : '⇤ 分支'}
      </button>}>
      {/* merge：多入一出；branch：一入多出（端口 multiple 由 checkPorts 里 junction 的 multiple 放行） */}
      <PortHandle type="target" position={Position.Left} id="artifact"
        label={mode === 'merge' ? '汇聚输入（多）' : '分支输入（单）'} />
      <PortHandle type="source" position={Position.Right} id="artifact"
        label={mode === 'merge' ? '汇聚输出（单）' : '分支输出（多）'} />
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

/* ── 切线几何工具 ─────────────────────────────────────────── */
/** 从边的源/目标端口取视口坐标（React Flow 内部 update，document 上可读） */
function getEdgeSegment(e: FlowEdge): { x1: number; y1: number; x2: number; y2: number } | null {
  const h1 = e.sourceHandle ? document.querySelector(`[data-nodeid="${e.source}"][data-handleid="${e.sourceHandle}"]`) : null
  const h2 = e.targetHandle ? document.querySelector(`[data-nodeid="${e.target}"][data-handleid="${e.targetHandle}"]`) : null
  if (!h1 || !h2) return null
  const r1 = h1.getBoundingClientRect(), r2 = h2.getBoundingClientRect()
  return { x1: r1.left + r1.width / 2, y1: r1.top + r1.height / 2, x2: r2.left + r2.width / 2, y2: r2.top + r2.height / 2 }
}

/** 划线段 (x1,y1)-(x2,y2) 与目标线段 (ax1,ay1)-(ax2,ay2) 是否相交（含端点距离 < 4px 的拖尾判定） */
function hitSegment(x1: number, y1: number, x2: number, y2: number, ax1: number, ay1: number, ax2: number, ay2: number): boolean {
  const segDist = (px: number, py: number, sx: number, sy: number, ex: number, ey: number) => {
    const dx = ex - sx, dy = ey - sy
    const len2 = dx * dx + dy * dy
    if (len2 < 1e-6) return Math.hypot(px - sx, py - sy)
    let t = ((px - sx) * dx + (py - sy) * dy) / len2
    t = Math.max(0, Math.min(1, t))
    return Math.hypot(px - (sx + t * dx), py - (sy + t * dy))
  }
  if (segDist(ax1, ay1, x1, y1, x2, y2) < 6) return true
  if (segDist(ax2, ay2, x1, y1, x2, y2) < 6) return true
  const d1 = (x2 - x1) * (ay1 - y1) - (y2 - y1) * (ax1 - x1)
  const d2 = (x2 - x1) * (ay2 - y1) - (y2 - y1) * (ax2 - x1)
  const d3 = (ax2 - ax1) * (y1 - ay1) - (ay2 - ay1) * (x1 - ax1)
  const d4 = (ax2 - ax1) * (y2 - ay1) - (ay2 - ay1) * (x2 - ax1)
  return d1 * d2 < 0 && d3 * d4 < 0
}

/* ── 生成契约参数面板（P2）：全套字段，按能力分流展示 ───────── */
function GenParamsPanel({ id, data, cap, sizes, models, onRun }: {
  id: string
  data: ImageData | CardData
  cap: string
  sizes: string[]
  models: string[]
  onRun: () => void
}) {
  const { update } = useContext(CanvasCtx)
  const p: GenParams = data.params || { size: data.size || '', count: data.count || 1 }
  const set = (patch: Partial<GenParams>) => update(id, { params: { ...p, ...patch } })
  const isVideo = cap === 'video_async'
  const isAudio = cap === 'audio'
  const isChat = cap === 'chat'
  const errs = validateGenCard({ ...data, params: data.params })

  return (
    <div className="cx-params">
      <label className="label">模型 <span className="muted small">（必选）</span></label>
      <select className="select" value={data.model} onChange={e => update(id, { model: e.target.value })}>
        {!models.length && <option value="">（未加载，先配 Key）</option>}
        {models.map(m => <option key={m} value={m}>{m}</option>)}
      </select>

      <label className="label" style={{ marginTop: 10 }}>尺寸（宽x高）</label>
      {isVideo || isAudio ? (
        <input className="input" value={p.size || ''} placeholder="如 1920x1080"
          onChange={e => set({ size: e.target.value })} />
      ) : (
        <select className="select" value={p.size || data.size || '1024x1024'} onChange={e => set({ size: e.target.value })}>
          {!sizes.includes(p.size || data.size) && <option value={p.size || data.size}>{p.size || data.size}</option>}
          {sizes.map(s => <option key={s} value={s}>{s}</option>)}
        </select>
      )}

      <label className="label" style={{ marginTop: 10 }}>每项张数（1-4）</label>
      <input className="input" type="number" min={1} max={4}
        value={p.count ?? data.count ?? 1}
        onChange={e => set({ count: Math.max(1, Math.min(4, Number(e.target.value) || 1)) })} />

      {!isChat && (
        <>
          <label className="label" style={{ marginTop: 10 }}>负向提示词</label>
          <input className="input" value={p.negative || ''} placeholder="不希望出现的元素"
            onChange={e => set({ negative: e.target.value })} />
        </>
      )}

      {!isChat && (
        <>
          <label className="label" style={{ marginTop: 10 }}>随机种子（可复现，留空随机）</label>
          <input className="input" value={p.seed || ''} placeholder="如 12345"
            onChange={e => set({ seed: e.target.value })} />
        </>
      )}

      {cap === 'image_sync' && (
        <>
          <label className="label" style={{ marginTop: 10 }}>画质</label>
          <select className="select" value={p.quality || 'standard'} onChange={e => set({ quality: e.target.value })}>
            <option value="standard">standard 标准</option>
            <option value="hd">hd 高清</option>
          </select>
          <label className="label" style={{ marginTop: 10 }}>风格</label>
          <input className="input" value={p.style || ''} placeholder="如 natural / vivid"
            onChange={e => set({ style: e.target.value })} />
        </>
      )}

      {isVideo && (
        <>
          <label className="label" style={{ marginTop: 10 }}>时长（秒）</label>
          <input className="input" type="number" min={1} max={60} value={p.duration || 5}
            onChange={e => set({ duration: Math.max(1, Math.min(60, Number(e.target.value) || 5)) })} />
          <label className="label" style={{ marginTop: 10 }}>画面比例</label>
          <select className="select" value={p.aspect || '16:9'} onChange={e => set({ aspect: e.target.value })}>
            {['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'].map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <label className="label" style={{ marginTop: 10 }}>分辨率</label>
          <select className="select" value={p.resolution || '1080p'} onChange={e => set({ resolution: e.target.value })}>
            {['480p', '720p', '1080p', '2K'].map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <label className="label" style={{ marginTop: 10 }}>帧率</label>
          <input className="input" type="number" min={8} max={60} value={p.fps || 24}
            onChange={e => set({ fps: Math.max(8, Math.min(60, Number(e.target.value) || 24)) })} />
        </>
      )}

      {isAudio && (
        <>
          <label className="label" style={{ marginTop: 10 }}>时长（秒）</label>
          <input className="input" type="number" min={1} max={300} value={p.duration || 10}
            onChange={e => set({ duration: Math.max(1, Math.min(300, Number(e.target.value) || 10)) })} />
        </>
      )}

      {isChat && (
        <>
          <label className="label" style={{ marginTop: 10 }}>输出模式</label>
          <select className="select" value={(data as CardData).outputMode || 'text'}
            onChange={e => update(id, { outputMode: e.target.value as 'text' | 'list' })}>
            <option value="text">文本 text</option>
            <option value="list">多维表格 list</option>
          </select>
          <label className="label" style={{ marginTop: 10 }}>温度 / 最大令牌（可选）</label>
          <input className="input" value={p.style || ''} placeholder={'JSON 透传，如 {"temperature":0.7}'}
            onChange={e => set({ style: e.target.value })} />
        </>
      )}

      {errs.length > 0 && (
        <div className="cx-err" style={{ marginTop: 10 }} role="alert">⚠ 契约校验：{errs.join('；')}</div>
      )}

      <button className="btn btn-primary" style={{ marginTop: 14, width: '100%' }} onClick={onRun}>运行此节点</button>
    </div>
  )
}

/* ── 溯源历史条（P2）：缩略图 + 记录详情 + 复现按钮 ─────────── */
function GenHistoryPanel({ id, data }: { id: string; data: ImageData | CardData }) {
  const { reproduce, runOne, flip } = useContext(CanvasCtx)
  const recs = data.records || []
  const hist = data.history || []
  const [openRec, setOpenRec] = useState<string | null>(null)
  if (!hist.length) return null
  return (
    <div className="cx-trace">
      <div className="cx-trace-head">生成历史 <span className="cx-tag">{hist.length} 张 · {recs.length} 条记录</span></div>
      <div className="cx-histbar">
        {hist.map((u, i) => (
          <button key={i} className={`cx-hist-item ${(data.idx ?? hist.length - 1) === i ? 'on' : ''}`}
            title={`第 ${i + 1} 次`} onClick={() => {
              const curIdx = data.idx ?? hist.length - 1
              if (i !== curIdx) flip(id, i - curIdx)
              const rec = recs[i]
              if (rec) setOpenRec(rec.id)
            }}>
            <img src={u} alt="" loading="lazy" />
          </button>
        ))}
      </div>
      {recs.filter(r => !r.error).slice(-4).reverse().map(r => (
        <div className="cx-trace-item" key={r.id}>
          <div className="cx-trace-meta" onClick={() => setOpenRec(openRec === r.id ? null : r.id)}>
            <span className="cx-tag">{new Date(r.at).toLocaleTimeString()}</span>
            <span className="muted small">{r.model} · {r.params?.size} · {r.params?.seed ? `seed ${r.params.seed}` : '随机种子'}</span>
          </div>
          {openRec === r.id && (
            <div className="cx-trace-detail">
              <div className="muted small">requestId：{r.requestId}</div>
              <div className="muted small">提示词：{r.prompt.slice(0, 200)}{r.prompt.length > 200 ? '…' : ''}</div>
              <div className="row tight" style={{ marginTop: 8 }}>
                <button className="btn" onClick={() => reproduce(id, r)}>♻ 复现（回填参数）</button>
                <button className="btn btn-primary" onClick={() => { reproduce(id, r); runOne(id) }}>♻ 复现并运行</button>
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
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
  const [nodes, setNodes, onNodesChangeRaw] = useNodesState<FlowNode>([])
  const [edges, setEdges, onEdgesChangeRaw] = useEdgesState<FlowEdge>([])
  // 包装 change：任何结构变化（含尺寸/位置/选中）都标记未保存
  const onNodesChange = useCallback((cs: NodeChange<FlowNode>[]) => {
    if (cs.some(c => c.type !== 'select' && c.type !== 'dimensions')) setDirty(true)
    onNodesChangeRaw(cs)
  }, [onNodesChangeRaw])
  const onEdgesChange = useCallback((cs: EdgeChange<FlowEdge>[]) => {
    if (cs.length) setDirty(true)
    onEdgesChangeRaw(cs)
  }, [onEdgesChangeRaw])
  const [selId, setSelId] = useState('')
  const onNodeClickStable = useCallback((_e: React.MouseEvent, n: FlowNode) => { setSelId(n.id) }, [])
  const onPaneClickStable = useCallback(() => setSelId(''), [])
  const [models, setModels] = useState<string[]>([])
  const [sizes, setSizes] = useState<string[]>(['1024x1024'])
  const [modelErr, setModelErr] = useState('')
  const [banner, setBanner] = useState('')
  const [reject, setReject] = useState('')
  const [libOpen, setLibOpen] = useState(false)
  const [nodeMenuOpen, setNodeMenuOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(false)
  const [shortcutOpen, setShortcutOpen] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const scCloseRef = useRef<HTMLButtonElement>(null)
  /* 状态条：当前缩放 + 最近保存时间 */
  const [zoom, setZoom] = useState(1)
  const [savedAt, setSavedAt] = useState(0)
  const [dirty, setDirty] = useState(false)

  /* 三工具态：选择 / 框选 / 抓手；空格临时平移；抓手下 Ctrl 拖 = 临时框选 */
  const [tool, setTool] = useState<'select' | 'box' | 'pan'>('select')
  const [spacePan, setSpacePan] = useState(false)
  const [ctrlHeld, setCtrlHeld] = useState(false)
  /* Shift+左键拖划切断连线：划线与终点（相对 .cx-flow 容器） */
  const [cut, setCut] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null)
  const flowRef = useRef<HTMLDivElement>(null)

  /* 拖拽对齐参考线：命中时吸附 4px 并渲染参考线（画布坐标） */
  const [alignLines, setAlignLines] = useState<AlignLine[]>([])
  const alignRef = useRef(alignLines)
  alignRef.current = alignLines
  const alignDragRef = useRef<{ id: string; moved: boolean } | null>(null)
  /* 节点稳定编号（G-XXXXXXXX） */
  const [stamps, setStamps] = useState<Map<string, string>>(new Map())
  /* 持久化 viewport（{x,y,scale}），供 PUT 落盘与加载恢复 */
  const viewportRef = useRef<{ x: number; y: number; zoom: number } | null>(null)
  /* 请求级 viewport 快照：加载/保存时锁定值，防 useViewport 竞态 */
  const viewportSnapRef = useRef<{ x: number; y: number; zoom: number }>({ x: 0, y: 0, zoom: 1 })

  /* 快捷键面板打开时聚焦关闭按钮（总纲 3.2 / C7 验收） */
  useEffect(() => {
    if (shortcutOpen) {
      const t = window.setTimeout(() => scCloseRef.current?.focus(), 30)
      return () => window.clearTimeout(t)
    }
  }, [shortcutOpen])

  /* 工具态 → 画布容器鼠标指针（.cx-flow 挂 class） */
  useEffect(() => {
    const el = flowRef.current
    if (!el) return
    const panning = tool === 'pan' || spacePan
    const boxing = ctrlHeld && panning
    el.classList.toggle('cx-tool-pan', panning)
    el.classList.toggle('cx-tool-box', boxing)
  }, [tool, spacePan, ctrlHeld])

  /* Shift 拖划切断连线：划线段命中即删（isPointInStroke 3px 带宽）
     红色虚线即时预览，松手回收画布指针（让后续框选不互相干扰） */
  const altRef = useRef(false)
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Control') setCtrlHeld(e.type === 'keydown')
      if (e.key === 'Alt') altRef.current = e.type === 'keydown'
      if (e.code !== 'Space') return
      if (e.type === 'keydown') {
        const t = e.target as HTMLElement | null
        if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable)) return
        e.preventDefault(); setSpacePan(true)
      } else setSpacePan(false)
    }
    window.addEventListener('keydown', h); window.addEventListener('keyup', h)
    return () => { window.removeEventListener('keydown', h); window.removeEventListener('keyup', h) }
  }, [])

  const [lib, setLib] = useState<{ id: string; title: string; prompt: string; promptRole?: string }[]>([])
  const [selIds, setSelIds] = useState<string[]>([])
  /* 选中集合：React Flow 内部 SelectionListener 用 [selectedNodes, selectedEdges, onSelectionChange]
     做 effect 依赖——onSelectionChange 引用一变就重跑 effect；若回调里又 setState，就会形成
     render → 新回调 → effect → setState → render 的死循环（已用最小复现实证 #185）。
     必须 useCallback 稳定引用 + 内容比较守卫（无变化返回原引用，不再触发渲染）。 */
  const onSelectionChange = useCallback(({ nodes: sel }: { nodes: FlowNode[] }) => {
    const ids = sel.map(n => n.id)
    setSelIds(prev => (prev.length === ids.length && prev.every((v, i) => v === ids[i]) ? prev : ids))
  }, [])
  /* 插件注册表：enabled 插件节点列表（菜单「插件」分类 + 缺失占位判断） */
  const [pluginNodes, setPluginNodes] = useState<ReturnType<typeof pluginSpecs>>([])
  const [registryLoaded, setRegistryLoaded] = useState(false)
  const hist = useRef<{ nodes: FlowNode[]; edges: FlowEdge[] }[]>([])
  const histIdx = useRef(-1)
  const lastCommit = useRef(0)
  /** 文本编辑会话标记：同一编辑会话（300ms 内连续敲字）合并成一条撤销；commit() 会终结会话 */
  const editSession = useRef(0)
  const { screenToFlowPosition, fitView, setCenter, zoomTo, setViewport } = useReactFlow()
  const running = useRef(false)
  const nodesRef = useRef(nodes)
  nodesRef.current = nodes
  const edgesRef = useRef(edges)
  edgesRef.current = edges
  /** 异步任务取消标记：nodeId → {cancelled, taskId} */
  const abortRef = useRef<Map<string, { cancelled: boolean; taskId?: string }>>(new Map())

  /* 节点稳定编号：由 id 哈希派生，同文档内唯一稳定（不随移动/改名变化） */
  const stampOf = useCallback((id: string) => stamps.get(id) || '', [stamps])

  /* 显式 z 顺序：新节点取当前最大 zIndex + 1（总纲决策 #4：不用数组顺序当层级） */
  const nextZ = useCallback(() => {
    let m = 0
    for (const n of nodesRef.current) m = Math.max(m, (n.zIndex as number) || 0)
    return m + 1
  }, [])

  /* 注册新节点：stamps 派生编号 + 返回显式 z */
  const registerNode = useCallback((id: string) => {
    setStamps(prev => {
      if (prev.has(id)) return prev
      const all = [...nodesRef.current.map(n => n.id), id]
      return stableNodeIds(all)
    })
    return nextZ()
  }, [nextZ])

  /* 持久化：后端 /api/canvas（version 乐观锁）。初次加载后每 400ms 防抖保存。 */
  const versionRef = useRef(0)
  const loadedRef = useRef(false)

  useEffect(() => {
    /* docId 变化（防御未来同实例快速切换画布）时先关掉自动保存闸门，
       避免旧文档的 nodes/edges 在加载完成前被保存到新 docId */
    loadedRef.current = false
    const load = async () => {
      try {
        const d = await api.get<{ version: number; nodes: FlowNode[]; edges: FlowEdge[]; viewport?: { x?: number; y?: number; scale?: number } }>(`/canvas/${docId}`)
        if (d.nodes && d.nodes.length) {
          setNodes(d.nodes); setEdges(d.edges)
          setStamps(stableNodeIds(d.nodes.map(n => n.id)))
        } else {
          const dg = defaultGraph(); setNodes(dg.nodes); setEdges(dg.edges)
          setStamps(stableNodeIds(dg.nodes.map(n => n.id)))
        }
        versionRef.current = d.version || 0
        /* viewport 恢复：有保存值用保存值，否则 fitView */
        const vp = d.viewport
        if (vp && typeof vp.x === 'number' && typeof vp.y === 'number' && typeof vp.scale === 'number') {
          const sv = { x: vp.x, y: vp.y, zoom: vp.scale }
          viewportSnapRef.current = sv
          setTimeout(() => { try { void setViewport(sv) } catch { /* ignore */ } }, 120)
        } else {
          setTimeout(() => { try { void fitView({ padding: 0.2 }) } catch { /* ignore */ } }, 120)
        }
      } catch {
        const dg = defaultGraph(); setNodes(dg.nodes); setEdges(dg.edges)
        setStamps(stableNodeIds(dg.nodes.map(n => n.id)))
      } finally {
        loadedRef.current = true
      }
    }
    void load()
  }, [docId, setNodes, setEdges, fitView, setViewport])

  useEffect(() => {
    if (!loadedRef.current) return
    const t = window.setTimeout(async () => {
      try {
        const vp = viewportSnapRef.current
        const d = await api.put<{ version: number }>(`/canvas/${docId}`, { version: versionRef.current, nodes, edges, viewport: { x: vp.x, y: vp.y, scale: vp.zoom } })
        versionRef.current = d.version
        setSavedAt(Date.now())
        setDirty(false)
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

  /* 拖拽对齐吸附 middleware：
     - 8px 网格吸附（snapGrid 已启用；Alt 按住时关闭 → 移除网格吸附）
     - 与其他节点 6 条参考线（左/中/右、上/中/下）比对，命中 4px 内吸附 + 渲染参考线
     注意：这是实验 API，回调要 memoize。 */
  const snapMiddleware = useCallback((changes: NodeChange<FlowNode>[]) => {
    const posChange = changes.find(c => c.type === 'position' && c.dragging)
    if (!posChange || posChange.type !== 'position' || !posChange.position) return changes
    const id = posChange.id
    const cur = nodesRef.current.find(n => n.id === id)
    if (!cur) return changes
    const w = cur.measured?.width || cur.style?.width || 240
    const h = cur.measured?.height || cur.style?.height || 120
    const snap = (v: number, on: boolean) => {
      if (!on) return v
      return Math.round(v / 8) * 8
    }
    const altHeld = !!altRef.current
    const others = nodesRef.current
      .filter(n => n.id !== id && n.type !== 'group' && n.parentId === cur.parentId)
      .map(n => ({ id: n.id, x: n.position.x, y: n.position.y, w: n.measured?.width || 240, h: n.measured?.height || 120 }))
    const { dx, dy, lines } = computeAlignment(
      { x: Number(posChange.position.x), y: Number(posChange.position.y), w: Number(w), h: Number(h) }, others, 4)
    /* 只有参考线内容变化才 setState（否则拖拽的每个 mousemove 帧都触发一次 Workspace 重渲染，
       放大其他不稳 props 的循环风险） */
    setAlignLines(prev => {
      if (prev.length !== lines.length) return lines
      if (prev.every((l, i) => l.kind === lines[i].kind && Math.abs(l.pos - lines[i].pos) < 0.01)) return prev
      return lines
    })
    return changes.map(c => {
      if (c.type === 'position' && c.dragging && c.id === id && c.position) {
        return { ...c, position: { x: snap(Number(c.position.x) + dx, !altHeld), y: snap(Number(c.position.y) + dy, !altHeld) } }
      }
      return c
    })
  }, [])
  experimental_useOnNodesChangeMiddleware(snapMiddleware)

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
        const z = registerNode(id)
        setNodes(ns => [...ns, { id, type: 'card', position: pos, zIndex: z,
          data: { kind: 'card', nodeType: fd.mime.startsWith('image') ? 'image-asset' : fd.mime.startsWith('video') ? 'video-asset' : fd.mime.startsWith('audio') ? 'audio-asset' : 'file-asset',
            title: fd.name, prompt: '', model: '', size: '', count: 1, state: 'idle', images: [], text: '', history: [], idx: 0,
            assetId: up.asset.id, mime: fd.mime } as AnyData, style: { width: 500 } }])
        setBanner(`已拖入 ${fd.name}`)
      } catch (e) { setBanner(`拖入失败：${(e as Error).message || e}`) }
    }).then(fn => { un = fn })
    return () => { un?.() }
  }, [screenToFlowPosition, setNodes, registerNode])

  /* 在线音色库「发到画布」：读挂起标记 → 落 audio-asset 节点（默认 500×180） */
  const voicePoll = useRef<ReturnType<typeof setInterval> | null>(null)
  useEffect(() => {
    const tryDrop = () => {
      try {
        const raw = localStorage.getItem('canvasx.voice-drop')
        if (!raw) return
        const drop = JSON.parse(raw) as { assetId: string; mime: string; title: string; voiceId: string; ts: number }
        if (!drop.assetId || Date.now() - drop.ts > 10 * 60 * 1000) { localStorage.removeItem('canvasx.voice-drop'); return }
        localStorage.removeItem('canvasx.voice-drop')
        const pos = screenToFlowPosition({ x: window.innerWidth / 2 - 60, y: window.innerHeight / 2 - 40 })
        const id = `n-voice-${Date.now().toString(36)}`
        const z = registerNode(id)
        setNodes(ns => [...ns, {
          id, type: 'card', position: pos, zIndex: z,
          data: { kind: 'card', nodeType: 'audio-asset', title: drop.title || '音色', prompt: '', model: '', size: '', count: 1, state: 'idle', images: [], text: '', history: [], idx: 0, assetId: drop.assetId, mime: drop.mime || 'audio/mpeg' } as AnyData,
          style: { width: 500 },
        }])
        setSelId(id)
        setBanner(`音色「${drop.title}」已放入画布（音频节点）`)
      } catch { localStorage.removeItem('canvasx.voice-drop') }
    }
    /* 电商素材模板「发到画布」：落 prompt 节点（文本带【占位】变量） */
    const tryEcom = () => {
      try {
        const raw = localStorage.getItem('canvasx.ecom-drop')
        if (!raw) return
        const drop = JSON.parse(raw) as { kind: string; title: string; text: string; ts: number }
        if (!drop.text || Date.now() - drop.ts > 10 * 60 * 1000) { localStorage.removeItem('canvasx.ecom-drop'); return }
        localStorage.removeItem('canvasx.ecom-drop')
        const pos = screenToFlowPosition({ x: window.innerWidth / 2 - 100, y: window.innerHeight / 2 - 60 })
        const id = `n-ecom-${Date.now().toString(36)}`
        const z = registerNode(id)
        setNodes(ns => [...ns, { id, type: 'prompt', position: pos, zIndex: z, data: { kind: 'prompt', text: drop.text } as AnyData }])
        setSelId(id)
        setBanner(`电商模板「${drop.title}」已放入画布（提示词节点，变量为【占位】）`)
      } catch { localStorage.removeItem('canvasx.ecom-drop') }
    }
    /* AI 对话中心「加入画布」/ 红绿书「发射到画布」：落 image-asset 节点
       兼容旧单图 { assetId, url, title } 与批量 { items: [{ assetId, title, url? }] } */
    const tryImageDrop = () => {
      try {
        const raw = localStorage.getItem('canvasx.image-drop')
        if (!raw) return
        const drop = JSON.parse(raw) as {
          assetId?: string; url?: string; title?: string; ts: number
          items?: { assetId?: string; url?: string; title?: string }[]
        }
        const list = Array.isArray(drop.items) && drop.items.length
          ? drop.items
          : (drop.assetId ? [{ assetId: drop.assetId, url: drop.url, title: drop.title }] : [])
        const isBatch = Array.isArray(drop.items) && drop.items.length > 0
        const items = list.filter((it): it is { assetId: string; url?: string; title?: string } => !!it && !!it.assetId)
        if (!items.length || Date.now() - drop.ts > 10 * 60 * 1000) { localStorage.removeItem('canvasx.image-drop'); return }
        localStorage.removeItem('canvasx.image-drop')
        const base = screenToFlowPosition({ x: window.innerWidth / 2 - 100, y: window.innerHeight / 2 - 80 })
        const stamp = Date.now().toString(36)
        const created: string[] = []
        /* 按页序排布：每行 4 个，保持页序；不创建 edges（image-asset 无输入端口） */
        const batch: FlowNode[] = items.map((it, i) => {
          const id = `n-img-${stamp}-${i}`
          const z = registerNode(id)
          created.push(id)
          const col = i % 4
          const row = Math.floor(i / 4)
          return {
            id, type: 'card',
            position: { x: base.x + col * 560, y: base.y + row * 660 }, zIndex: z,
            /* 批量发射（红绿书）：全部新节点带 selected 标记，由 React Flow 同步进 selIds */
            selected: isBatch ? true : undefined,
            data: { kind: 'card', nodeType: 'image-asset', title: it.title || drop.title || '对话生图', prompt: '', model: '', size: '', count: 1, state: 'idle', images: it.url ? [it.url] : [], text: '', history: [], idx: i, assetId: it.assetId } as AnyData,
            style: { width: 500 },
          }
        })
        if (isBatch) {
          /* 批量：清掉旧选中 → 追加新节点（全部选中）；等节点渲染测量后自动适配视口 */
          setNodes(ns => [...ns.map(n => (n.selected ? { ...n, selected: undefined } : n)), ...batch])
          setSelIds(created)
          setSelId(created[0] || '')
          /* 动画 180ms 结束在 400ms 自动保存之前，保证落盘的 viewport 是适配后的值 */
          window.setTimeout(() => {
            try {
              void fitView({ nodes: created.map(id => ({ id })), padding: 0.28, duration: 180, maxZoom: 1 })
            } catch { /* 节点尚未测量时放弃本次适配，不阻塞投放 */ }
          }, 120)
        } else {
          /* 旧单图投放（AI 对话中心）：保持原有只追加、只选中的行为不变 */
          setNodes(ns => [...ns, ...batch])
          setSelId(created[0] || '')
        }
        setBanner(items.length > 1
          ? `「${drop.title || '红绿书图文'}」已发射 ${items.length} 页到画布（已选中，可直接移动/分组）`
          : (isBatch
            ? `「${items[0].title || drop.title || '红绿书图文'}」已发射到画布（图片节点）`
            : `「${items[0].title || '对话生图'}」已放入画布（图片节点）`))
      } catch { localStorage.removeItem('canvasx.image-drop') }
    }
    const tick = () => { tryDrop(); tryEcom(); tryImageDrop() }
    voicePoll.current = setInterval(tick, 1200)
    return () => { if (voicePoll.current) clearInterval(voicePoll.current) }
  }, [screenToFlowPosition, setNodes, registerNode, fitView, setSelIds])

  /* 资产库（提示词预设，dx-canvas-asset-library/v1） */
  useEffect(() => {
    api.get<{ items: { id: string; kind: string; title: string; prompt: string; promptRole?: string }[] }>('/asset-library')
      .then(r => setLib((r.items || []).filter(i => i.kind === 'prompt' || i.kind === 'workflow')))
      .catch(() => setLib([]))
  }, [])

  /* 插件注册表加载（P2）：进入画布拉一次 enabled 插件节点快照，供菜单与占位判断 */
  useEffect(() => {
    let alive = true
    loadRegistry()
      .then(() => { if (alive) { setPluginNodes(pluginSpecs()); setRegistryLoaded(true) } })
      .catch(() => { if (alive) { setPluginNodes([]); setRegistryLoaded(true) } })
    return () => { alive = false }
  }, [])

  /* 撤销/重做：快照栈深度 100，连续操作 300ms 内合并为一条 */
  const applySnap = useCallback((snap: { nodes: FlowNode[]; edges: FlowEdge[] }) => {
    editSession.current = 0 // 撤销/重做终结编辑会话
    setNodes(snap.nodes); setEdges(snap.edges)
  }, [setNodes, setEdges])

  const commit = useCallback((merge = false) => {
    /* 快照前剥离瞬时 UI 态：选中/高亮/拖拽标志不进撤销历史，
       避免 undo/redo 恢复陈旧的"全选"状态（redo 后 sel 残留曾导致 Delete 误删整批节点） */
    const strip = (n: FlowNode): FlowNode => ({ ...n, selected: undefined, dragging: undefined, resizing: undefined })
    const snap = { nodes: nodesRef.current.map(strip), edges: edgesRef.current.map(e => ({ ...e, selected: undefined })) }
    const now = Date.now()
    editSession.current = 0 // 终结文本编辑会话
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

  /* Shift+左键在画布空白处拖划切断连线：划过的边立即删除
     红色虚线即时预览；capture 阶段拦截，抢在 React Flow 平移/框选之前 */
  useEffect(() => {
    const el = flowRef.current
    if (!el) return
    let active = false
    let down: { x: number; y: number } | null = null
    let crossed = new Set<string>()
    let startX = 0, startY = 0

    const rectOf = () => el.getBoundingClientRect()

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0 || !e.shiftKey) return
      const t = e.target as HTMLElement
      if (t.closest('.react-flow__node') || t.closest('.react-flow__edge') || t.closest('.react-flow__controls') || t.closest('.react-flow__minimap') || t.closest('.react-flow__handle')) return
      active = true; crossed = new Set()
      const r = rectOf()
      /* 划痕渲染用容器坐标；命中判定用屏幕坐标（getEdgeSegment 的 handle 位置是屏幕坐标，
         混用会导致画布带顶栏时切线永远差一个 offset 切不中） */
      startX = e.clientX - r.left; startY = e.clientY - r.top
      down = { x: e.clientX, y: e.clientY }
      setCut({ x1: startX, y1: startY, x2: startX, y2: startY })
      try { el.setPointerCapture(e.pointerId) } catch { /* ignore */ }
      e.preventDefault(); e.stopPropagation()
    }
    const onMove = (e: PointerEvent) => {
      if (!active || !down) return
      const r = rectOf()
      const x = e.clientX - r.left, y = e.clientY - r.top
      for (const ed of edgesRef.current) {
        if (crossed.has(ed.id)) continue
        const seg = getEdgeSegment(ed)
        if (!seg) continue
        if (hitSegment(e.clientX, e.clientY, down.x, down.y, seg.x1, seg.y1, seg.x2, seg.y2)) crossed.add(ed.id)
      }
      setCut({ x1: startX, y1: startY, x2: x, y2: y })
    }
    const onUp = () => {
      if (!active) return
      active = false; down = null
      setCut(null)
      if (crossed.size) {
        const ids = [...crossed]
        commit()
        setEdges(es => es.filter(ed => !ids.includes(ed.id)))
        setBanner(`已切断 ${ids.length} 条连线`)
      }
    }
    const onCancel = () => { active = false; down = null; setCut(null) }
    el.addEventListener('pointerdown', onDown, true)
    el.addEventListener('pointermove', onMove, true)
    el.addEventListener('pointerup', onUp, true)
    el.addEventListener('pointercancel', onCancel, true)
    return () => {
      el.removeEventListener('pointerdown', onDown, true)
      el.removeEventListener('pointermove', onMove, true)
      el.removeEventListener('pointerup', onUp, true)
      el.removeEventListener('pointercancel', onCancel, true)
    }
  }, [commit, setEdges])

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
    // loose 连接模式兜底：非 multiple 的输入端口已有入边时，拒绝第二条（守住「单值仅一入」契约；
    // multiple 端口（含 junction 汇聚、media.image[] 等）允许多源汇入）
    if (dstPort && !dstPort.multiple) {
      const alreadyFed = edgesRef.current.some(e => e.target === c.target && (e.targetHandle === dstType || e.targetHandle === c.targetHandle))
      if (alreadyFed) return { ok: false, reason: '该输入端口已有一条连线（单值输入只接受一个来源）' }
    }
    return portsCompatible(srcType, dstType, dstPort?.multiple)
  }, [])

  const onConnect = useCallback((c: Connection) => {
    const chk = checkPorts(c)
    if (!chk.ok) {
      const reason = chk.reason || '端口类型不匹配，无法连接'
      setReject(reason)
      setBanner(`⛔ 连线被拒：${reason}`)
      return
    }
    setReject('')
    commit()
    setEdges(es => addEdge({ ...c, id: `e-${Date.now().toString(36)}` }, es))
  }, [setEdges, commit, checkPorts])

  /** 拖线过程中的即时反馈：不兼容的目标端口不响应落下（isValidConnection） */
  const isValidConnection = useCallback((c: Connection | FlowEdge) => checkPorts(c as Connection).ok, [checkPorts])

  /* 文本/参数编辑：首次编辑把「编辑前快照」压栈，300ms 内连续编辑合并栈顶
     （撤销一致性：Ctrl+Z 能完整回退文字输入，而不是漂移）。editSession 与 commit 互斥，
     避免「建节点后立刻打字」把建节点快照吞掉。 */
  const update = useCallback((id: string, patch: Record<string, unknown>) => {
    const now = Date.now()
    if (editSession.current && now - editSession.current < 300) {
      // 同一次编辑会话：栈顶已被首次编辑占据，替换为最新快照
      hist.current[histIdx.current] = { nodes: nodesRef.current, edges: edgesRef.current }
      editSession.current = now
    } else {
      const snap = { nodes: nodesRef.current, edges: edgesRef.current }
      hist.current = hist.current.slice(0, histIdx.current + 1)
      hist.current.push(snap)
      if (hist.current.length > 100) hist.current.shift()
      histIdx.current = hist.current.length - 1
      editSession.current = now
    }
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

    /* 建卡契约校验：模型必选 / 尺寸格式 / 张数 1-4（P2 生成契约） */
    const errs = validateGenCard(d)
    if (errs.length) { setImageState(id, { state: 'error', error: `契约校验未通过：${errs.join('；')}` }); return }

    const params = buildGenParams(d)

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

    setImageState(id, { state: 'queued', error: undefined, images: [] })
    const got: string[] = []
    const records: GenRecord[] = []
    let lastErr = ''
    // 图生图：收集上游 media.image[] 参考图（红线：不自动回灌 inputs，只在本次运行传参）
    const refImages = await upstreamImages(ns, es, id, async aid => {
      try {
        const d = await api.get<{ mime: string; base64: string }>(`/assets/${aid}/data`)
        return `data:${d.mime};base64,${d.base64}`
      } catch { return '' }
    }).then(list => list.filter(Boolean).slice(0, 4))
    for (const job of jobs) {
      const requestId = newRequestId()
      try {
        setImageState(id, { state: 'running' })
        const r = await api.post<{ ok: boolean; data: unknown; error?: string }>('/invoke', {
          model: d.model, capability: 'image_sync', prompt: job.prompt,
          params,
          images: refImages,
        })
        if (!r.ok) {
          lastErr = r.error || '上游返回失败'
          records.push(makeRecord({ requestId, params, prompt: job.prompt, model: d.model, images: [], error: lastErr }))
          continue
        }
        const imgs = pickImages(r.data)
        if (!imgs.length) {
          lastErr = '返回里没有找到图片地址'
          records.push(makeRecord({ requestId, params, prompt: job.prompt, model: d.model, images: [], error: lastErr }))
          continue
        }
        got.push(...imgs)
        records.push(makeRecord({ requestId, params, prompt: job.prompt, model: d.model, images: imgs }))
        setImageState(id, { images: [...got] })
      } catch (e) {
        lastErr = String((e as Error).message || e)
        records.push(makeRecord({ requestId, params, prompt: job.prompt, model: d.model, images: [], error: lastErr }))
      }
    }
    const cur = nodesRef.current.find(n => n.id === id)?.data as ImageData | undefined
    const prev = cur?.history || []
    const nextHistory = [...prev, ...got]
    const prevRecs = cur?.records || []
    setImageState(id, { state: got.length ? 'ok' : 'error', images: got, history: nextHistory,
      idx: nextHistory.length - 1, records: [...prevRecs, ...records],
      error: got.length ? undefined : lastErr })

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
    const spec = specOf(d.nodeType)
    const isAppBridge = !!spec?.plugin && spec.nodeDef?.executor?.type === 'app-bridge'
    if (!spec?.cap && !isAppBridge) { update(id, { state: 'error', error: '该节点无需运行' }); return }

    /* 付费操作确认（插件节点 operations.sideEffect=paid 时逐次确认） */
    if (spec.plugin && spec.nodeDef) {
      const paid = (spec.nodeDef.operations || []).some(o => o.sideEffect === 'paid')
      if (paid && !window.confirm('该插件节点操作涉及付费，是否继续运行？')) return
    }

    /* 插件节点：prompt 由 promptTemplate 渲染（上游文本 + 插件参数），走 gateway 能力 */
    let finalPrompt = d.prompt
    if (spec.plugin && spec.nodeDef) {
      const { promptText } = upstream(nodesRef.current, edgesRef.current, id)
      const inputText: Record<string, string> = {}
      for (const inp of spec.nodeDef.inputs) {
        if (inp.type === 'text' || inp.type === 'text[]') inputText[inp.id] = promptText
      }
      finalPrompt = renderPluginPrompt(spec.nodeDef.executor?.promptTemplate || '', {
        inputText, params: d.pluginParams || {},
      })
    }

    /* app-bridge（iframe 沙箱）执行：无 gateway 能力，走隔离 iframe + postMessage，超时强杀 */
    if (isAppBridge) {
      const requestId = newRequestId()
      const sandboxHtml = spec.nodeDef!.executor!.sandboxHtml || ''
      if (!sandboxHtml) { update(id, { state: 'error', error: '沙箱节点缺 sandboxHtml' }); return }
      const { promptText } = upstream(nodesRef.current, edgesRef.current, id)
      const refImages = await upstreamImages(nodesRef.current, edgesRef.current, id, async aid => {
        try {
          const d2 = await api.get<{ mime: string; base64: string }>(`/assets/${aid}/data`)
          return `data:${d2.mime};base64,${d2.base64}`
        } catch { return '' }
      }).then(list => list.filter(Boolean).slice(0, 4))
      update(id, { state: 'running', error: undefined, images: [], text: '' })
      const ctl = { cancelled: false }
      abortRef.current.set(id, ctl)
      try {
        const res = await runAppBridge({
          sandboxHtml,
          input: { prompt: finalPrompt || promptText, params: d.pluginParams || {}, images: refImages },
          pluginId: spec.nodeDef!._pluginId || d.nodeType.split('.')[0],
          storage: !!spec.nodeDef!.executor!.storage,
          cancelRef: ctl,
        })
        const cur = nodesRef.current.find(n => n.id === id)?.data as CardData | undefined
        const rec = makeRecord({ requestId, params: buildGenParams(d), prompt: finalPrompt, model: d.model, images: res.images })
        if (res.images.length) {
          const nextHistory = [...(cur?.history || []), ...res.images]
          update(id, { state: 'ok', images: res.images, history: nextHistory, idx: nextHistory.length - 1, records: [...(cur?.records || []), rec] })
        } else {
          update(id, { state: 'ok', text: res.text || '（沙箱无输出）', records: [...(cur?.records || []), rec] })
        }
      } catch (e) {
        const cur = nodesRef.current.find(n => n.id === id)?.data as CardData | undefined
        const rec = makeRecord({ requestId, params: buildGenParams(d), prompt: finalPrompt, model: d.model, images: [], error: String((e as Error).message || e) })
        update(id, { state: 'error', error: String((e as Error).message || e), records: [...(cur?.records || []), rec] })
      } finally {
        abortRef.current.delete(id)
      }
      return
    }

    /* 建卡契约校验（P2）：模型必选 / 尺寸格式 / 张数 1-4 */
    const errs = validateGenCard(d)
    if (errs.length) { update(id, { state: 'error', error: `契约校验未通过：${errs.join('；')}` }); return }
    const params = buildGenParams(d)

    const isAsync = spec.cap === 'video_async' || spec.cap === 'audio' || spec.cap === 'image_async'
    // 图生图/图生视频：收集上游参考图（只做本次运行传参，不写回 inputs）
    const refImages = await upstreamImages(nodesRef.current, edgesRef.current, id, async aid => {
      try {
        const d2 = await api.get<{ mime: string; base64: string }>(`/assets/${aid}/data`)
        return `data:${d2.mime};base64,${d2.base64}`
      } catch { return '' }
    }).then(list => list.filter(Boolean).slice(0, 4))
    update(id, { state: 'queued', error: undefined, images: [], text: '' })

    /* 异步任务：提交 → 真轮询，可取消 */
    if (isAsync) {
      const ctl = { cancelled: false, taskId: '' }
      abortRef.current.set(id, ctl)
      const requestId = newRequestId()
      try {
        /* requestId 持久化恢复：刷新/断网后不换 ID 重提（防重复计费），
           直接带着已保存的 taskId 继续轮询 */
        const saved = d.taskId
        const sub = saved
          ? { ok: true, task_id: saved }
          : await api.post<{ ok: boolean; task_id?: string; error?: string }>('/invoke/async', {
            model: d.model, capability: spec.cap, prompt: finalPrompt, params,
            images: refImages,
          })
        if (ctl.cancelled) { update(id, { state: 'error', error: '已取消' }); return }
        if (!sub.ok || !sub.task_id) {
          const rec = makeRecord({ requestId, params, prompt: finalPrompt, model: d.model, images: [], error: sub.error || '上游未返回 task_id' })
          const cur = nodesRef.current.find(n => n.id === id)?.data as CardData | undefined
          update(id, { state: 'error', error: sub.error || '上游未返回 task_id', records: [...(cur?.records || []), rec] })
          return
        }
        ctl.taskId = sub.task_id
        update(id, { state: 'running', taskId: sub.task_id })
        const t0 = Date.now()
        while (true) {
          await new Promise(r => setTimeout(r, 3000))
          if (ctl.cancelled) { update(id, { state: 'error', error: '已取消' }); return }
          const st = await api.get<{ ok: boolean; status: string; data: unknown; error?: string }>(`/invoke/async/${sub.task_id}?model=${encodeURIComponent(d.model)}`)
          if (!st.ok) { update(id, { state: 'error', error: st.error || '轮询失败' }); return }
          const s = st.status
          if (s === 'succeeded' || s === 'success' || s === 'ready' || s === 'completed' || s === 'done') {
            const imgs = pickImages(st.data)
            const cur = nodesRef.current.find(n => n.id === id)?.data as CardData | undefined
            const rec = makeRecord({ requestId, params, prompt: finalPrompt, model: d.model, images: imgs, taskId: sub.task_id })
            if (imgs.length) {
              const nextHistory = [...(cur?.history || []), ...imgs]
              update(id, { state: 'ok', images: imgs, history: nextHistory, idx: nextHistory.length - 1, records: [...(cur?.records || []), rec] })
            } else update(id, { state: 'ok', text: pickText(st.data) || JSON.stringify(st.data).slice(0, 400), records: [...(cur?.records || []), rec] })
            return
          }
          if (s === 'failed' || s === 'error' || s === 'cancelled') {
            const rec = makeRecord({ requestId, params, prompt: finalPrompt, model: d.model, images: [], taskId: sub.task_id, error: `上游任务 ${s}` })
            const cur = nodesRef.current.find(n => n.id === id)?.data as CardData | undefined
            update(id, { state: 'error', error: `上游任务 ${s}`, records: [...(cur?.records || []), rec] })
            return
          }
          if (Date.now() - t0 > 10 * 60 * 1000) {
            const rec = makeRecord({ requestId, params, prompt: finalPrompt, model: d.model, images: [], taskId: sub.task_id, error: '轮询超时（10 分钟）' })
            const cur = nodesRef.current.find(n => n.id === id)?.data as CardData | undefined
            update(id, { state: 'error', error: '轮询超时（10 分钟）', records: [...(cur?.records || []), rec] })
            return
          }
          // 其余状态（pending/queued/running/processing）继续轮询
        }
      } catch (e) {
        const rec = makeRecord({ requestId, params, prompt: finalPrompt, model: d.model, images: [], error: String((e as Error).message || e) })
        const cur = nodesRef.current.find(n => n.id === id)?.data as CardData | undefined
        update(id, { state: 'error', error: String((e as Error).message || e), records: [...(cur?.records || []), rec] })
      }
      finally { abortRef.current.delete(id) }
      return
    }

    /* 同步任务（chat / image_sync） */
    const requestId = newRequestId()
    try {
      update(id, { state: 'running' })
      const r = await api.post<{ ok: boolean; data: unknown; error?: string }>('/invoke', {
        model: d.model, capability: spec.cap, prompt: finalPrompt, params,
        images: refImages,
      })
      const cur = nodesRef.current.find(n => n.id === id)?.data as CardData | undefined
      if (!r.ok) {
        const rec = makeRecord({ requestId, params, prompt: finalPrompt, model: d.model, images: [], error: r.error || '上游失败' })
        update(id, { state: 'error', error: r.error || '上游失败', records: [...(cur?.records || []), rec] })
        return
      }
      const imgs = pickImages(r.data)
      const rec = makeRecord({ requestId, params, prompt: finalPrompt, model: d.model, images: imgs })
      if (imgs.length) {
        const nextHistory = [...(cur?.history || []), ...imgs]
        update(id, { state: 'ok', images: imgs, history: nextHistory, idx: nextHistory.length - 1, records: [...(cur?.records || []), rec] })
      } else update(id, { state: 'ok', text: pickText(r.data) || JSON.stringify(r.data).slice(0, 400), records: [...(cur?.records || []), rec] })
    } catch (e) {
      const rec = makeRecord({ requestId, params, prompt: finalPrompt, model: d.model, images: [], error: String((e as Error).message || e) })
      const cur = nodesRef.current.find(n => n.id === id)?.data as CardData | undefined
      update(id, { state: 'error', error: String((e as Error).message || e), records: [...(cur?.records || []), rec] })
    }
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

  /* 复现：把某条溯源记录的入参回填（红线：不自动回灌 upstream，只回填面板参数与提示词），
     随后按「运行」即同参重跑 */
  const reproduce = useCallback((id: string, record: GenRecord) => {
    const n = nodesRef.current.find(x => x.id === id)
    if (!n) return
    const patch: Record<string, unknown> = {
      model: record.model,
      params: { ...record.params },
      size: record.params?.size || '',
    }
    if (n.data.kind === 'image') {
      patch.text = record.prompt // 提示词回填到节点本体文案（不碰上游节点）
    }
    if (n.data.kind === 'card') {
      patch.prompt = record.prompt
    }
    // 同步写 ref：让「复现并运行」紧接着的 runOne 读到新参数（避免 setState 竞态）
    nodesRef.current = nodesRef.current.map(x => x.id === id ? { ...x, data: { ...x.data, ...patch } as AnyData } : x)
    update(id, patch)
    setBanner('已回填溯源记录的参数与提示词，点「运行」即同参复现')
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
    const z = registerNode(id)
    setNodes(ns => [...ns, { id, type: kind, position: pos, zIndex: z, data: base[kind] } as FlowNode])
    setSelId(id)
  }, [models, screenToFlowPosition, setNodes, commit, registerNode])

  const addSpecNode = useCallback((key: string) => {
    const spec = NODE_REGISTRY.find(n => n.key === key)
    if (!spec) return
    const pos = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 - 40 })
    const id = `n-${key}-${Date.now().toString(36)}`
    commit()
    const z = registerNode(id)
    if (spec.flowType === 'prompt') { setNodes(ns => [...ns, { id, type: 'prompt', position: pos, zIndex: z, data: { kind: 'prompt', text: '' } as AnyData }]); setSelId(id); return }
    if (spec.flowType === 'group') { setNodes(ns => [...ns, { id, type: 'group', position: pos, zIndex: z, data: { title: '分组' } as unknown as AnyData, style: { width: spec.w, height: spec.h } }]); setSelId(id); return }
    if (spec.flowType === 'sku') { setNodes(ns => [...ns, { id, type: 'sku', position: pos, zIndex: z, data: { kind: 'sku', rows: '', template: '{{product}}' } as AnyData }]); setSelId(id); return }
    if (spec.flowType === 'junction') { setNodes(ns => [...ns, { id, type: 'junction', position: pos, zIndex: z, data: { kind: 'junction', title: '转接' } as AnyData, style: { width: spec.w, height: spec.h } }]); setSelId(id); return }
    const cd: CardData = { kind: 'card', nodeType: spec.nodeType!, title: spec.title, prompt: '', model: models[0] || '', size: '1024x1024', count: 1, state: 'idle', images: [], text: '', history: [], idx: 0 }
    setNodes(ns => [...ns, { id, type: 'card', position: pos, zIndex: z, data: cd as AnyData, style: { width: spec.w } }])
    setSelId(id)
  }, [models, screenToFlowPosition, setNodes, commit, registerNode])

  /* 插件节点：通用卡片复用，nodeType = 插件 type，参数按 params schema 生成默认值 */
  const addPluginNode = useCallback((nodeType: string) => {
    const def = pluginSpec(nodeType)
    if (!def) return
    const pos = screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 - 40 })
    const id = `n-${nodeType.replace(/\./g, '-')}-${Date.now().toString(36)}`
    commit()
    const z = registerNode(id)
    const cd: CardData = {
      kind: 'card', nodeType, title: def.title, prompt: '', model: models[0] || '',
      size: '1024x1024', count: 1, state: 'idle', images: [], text: '', history: [], idx: 0,
      plugin: true, pluginParams: pluginParamDefaults(nodeType),
    }
    setNodes(ns => [...ns, { id, type: 'card', position: pos, zIndex: z, data: cd as AnyData, style: { width: def.defaultSize?.width || 360 } }])
    setSelId(id)
  }, [models, screenToFlowPosition, setNodes, commit, registerNode])

  /* 删除选中：键盘 Delete/Backspace 与「删除选中」按钮统一走这里。
     语义（与 RF 内置键盘删除不同）：
     - 画布选中集合（框选/全选）优先；无多选时退化为检查器焦点节点
     - 分组节点 → 解组：删除分组框，成员保留并转绝对坐标（防 RF parentHit 级联清空整组）
     - 普通节点 → 删除节点及其连线 */
  const delSelected = useCallback(() => {
    const ids = selIds.length ? selIds : (selId ? [selId] : [])
    if (!ids.length) return
    commit()
    const groupTargets = new Set(ids.filter(id => nodesRef.current.find(n => n.id === id)?.type === 'group'))
    setNodes(prev => {
      let next = prev.filter(n => !ids.includes(n.id))
      if (groupTargets.size) {
        // 收集被删分组的成员，解除 parentId 并转绝对坐标（保留成员，不级联删除）
        next = next.map(n => {
          const p = n.parentId && nodesRef.current.find(x => x.id === n.parentId)
          return groupTargets.has(n.parentId || '') && p
            ? { ...n, parentId: undefined, position: { x: n.position.x + p.position.x, y: n.position.y + p.position.y } }
            : n
        })
      }
      return next
    })
    setEdges(es => es.filter(e => !ids.includes(e.source) && !ids.includes(e.target)))
    setSelId('')
  }, [selId, selIds, commit, setEdges, setNodes])

  const genNodes = nodes.filter(n =>
    n.data.kind === 'image' || (n.data.kind === 'card' && !!specOf((n.data as CardData).nodeType)?.cap))
  const activeCount = genNodes.filter(n => {
    const st = (n.data as { state?: string }).state
    return st === 'running' || st === 'queued'
  }).length
  const runningCount = genNodes.filter(n => (n.data as { state?: string }).state === 'running').length
  const queuedCount = activeCount - runningCount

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
      else if ((e.ctrlKey || e.metaKey) && k === 'a') { e.preventDefault(); setNodes(ns => ns.map(n => ({ ...n, selected: true }))); setSelId('') }
      else if (k === 'delete' || k === 'backspace') { e.preventDefault(); delSelected() }
      else if (k === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); void fitView({ padding: 0.2 }) }
      else if (k === 'escape') { e.preventDefault(); setReject(''); setNodeMenuOpen(false); setLibOpen(false); setQueueOpen(false); setShortcutOpen(false); setShareOpen(false); setNodes(ns => ns.map(n => (n.selected ? { ...n, selected: undefined } : n))); setSelIds([]) }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [undo, redo, groupSelected, delSelected, fitView, setNodes])

  const onNodeDragStop = useCallback(() => { setAlignLines([]); commit(true) }, [commit])

  /* 双击删除连线（C3 验收）：命中整条边路径（strokeWidth 12 带宽） */
  const onEdgeDoubleClick = useCallback((_: React.MouseEvent, edge: FlowEdge) => {
    commit()
    setEdges(es => es.filter(e => e.id !== edge.id))
    setBanner('已删除 1 条连线')
  }, [commit, setEdges])

  /* 缩放收敛 4 位小数（总纲：scale 展示/落盘收敛，防浮点漂移）+ viewport 快照更新 */
  const onMoveEnd = useCallback((_e: unknown, vp: { x: number; y: number; zoom: number }) => {
    const z = Math.round(vp.zoom * 10000) / 10000
    viewportSnapRef.current = { x: vp.x, y: vp.y, zoom: z }
    setZoom(prev => (prev === z ? prev : z))
    if (z !== vp.zoom) void zoomTo(z, { duration: 0 })
  }, [zoomTo])

  /* 平移/缩放过程中同步 viewport 快照（供 400ms 防抖持久化） */
  const onMove = useCallback((_e: unknown, vp: { x: number; y: number; zoom: number }) => {
    const z = Math.round(vp.zoom * 10000) / 10000
    viewportSnapRef.current = { x: vp.x, y: vp.y, zoom: z }
    /* 缩放值收敛到 4 位小数；值没变不 setState（避免高频视图事件白触发渲染） */
    setZoom(prev => (prev === z ? prev : z))
  }, [])

  const saveNow = useCallback(async () => {
    try {
      const vp = viewportSnapRef.current
      // 封面缩略图：导出当前 viewport 快照（4:3 卡片预览用；toPng 失败不阻塞保存）
      let cover = ''
      try {
        const el = document.querySelector('.react-flow__viewport') as HTMLElement | null
        if (el) cover = await toPng(el, { backgroundColor: '#0e1117', pixelRatio: 0.5 })
      } catch { /* 封面生成失败可忽略 */ }
      const d = await api.put<{ version: number }>(`/canvas/${docId}`, { version: versionRef.current, nodes: nodesRef.current, edges: edgesRef.current, viewport: { x: vp.x, y: vp.y, scale: vp.zoom }, cover })
      versionRef.current = d.version
      setSavedAt(Date.now())
      setDirty(false)
      setBanner('已保存')
    } catch (e) {
      setBanner(`保存失败：${(e as Error).message || e}`)
    }
  }, [docId])

  const ctxValue = useMemo(() => ({ update, runOne, flip, reproduce, stampOf }), [update, runOne, flip, reproduce, stampOf])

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
          <div className="cx-tools">
            <button className={`cx-tool-btn ${tool === 'select' ? 'on' : ''}`} title="选择工具" onClick={() => setTool('select')}>▴ 选择</button>
            <button className={`cx-tool-btn ${tool === 'box' ? 'on' : ''}`} title="框选工具" onClick={() => setTool('box')}>▢ 框选</button>
            <button className={`cx-tool-btn ${tool === 'pan' ? 'on' : ''}`} title="抓手工具（空格临时平移）" onClick={() => setTool('pan')}>✋ 抓手</button>
          </div>
          <span className="cx-sep" />
          <button className="btn btn-primary" onClick={() => setNodeMenuOpen(v => !v)}>＋ 添加节点</button>
          <button className="btn" onClick={() => addNode('output')}>+ 输出</button>
          <span className="cx-sep" />
          <button className="btn btn-primary" onClick={() => void runAll()}>▶ 运行全部</button>
          <button className="btn" onClick={delSelected} disabled={!selId}>删除选中</button>
          <span className="cx-sep" />
          <button className="btn" onClick={() => void fitView({ padding: 0.2 })}>适配视图</button>
          <button className="btn" onClick={() => setQueueOpen(v => !v)}>队列{activeCount ? `(${activeCount})` : ''}</button>
          <button className="btn" onClick={() => setShortcutOpen(v => !v)}>快捷键</button>
          <button className="btn" onClick={() => void exportPng()}>导出 PNG</button>
          <button className="btn" onClick={() => setLibOpen(v => !v)}>📚 资产库{lib.length ? `(${lib.length})` : ''}</button>
          <button className="btn" onClick={exportJson}>导出 JSON</button>
          <button className="btn" onClick={() => { setShareOpen(v => !v) }}>分享</button>
          <span className="cx-spacer" />
          <span className="cx-zoom" title="当前缩放比例">{Math.round(zoom * 100)}%</span>
          {modelErr && <span className="cx-tag warn" title={modelErr}>模型目录未就绪</span>}
        </div>
        {banner && <div className="cx-banner">{banner}</div>}
        {reject && <div className="cx-banner reject" role="alert">⛔ 端口类型不兼容：{reject}</div>}
        {modelErr && (
          <div className="cx-banner warn">
            模型目录拉取失败：{modelErr} —— 到「设置」里填你的中转站 Key（BYOK）后回到画布重试。
          </div>
        )}

        {queueOpen && (
          <div className="cx-panel">
            <div className="cx-panel-head">任务队列 <span className="cx-tag">{queuedCount} 排队</span> <span className="cx-tag run">{runningCount} 运行中</span>
              <button className="btn" style={{ marginLeft: 'auto', padding: '2px 8px' }} onClick={() => setQueueOpen(false)}>×</button></div>
            {!genNodes.length && <div className="cx-empty">暂无生成节点</div>}
            {genNodes.map(n => {
              const st = (n.data as { state?: string }).state || 'idle'
              return (
                <div className="cx-queue-item" key={n.id}>
                  <span className={`cx-tag ${st === 'queued' ? 'warn' : st === 'running' ? 'run' : st === 'ok' ? 'ok' : st === 'error' ? 'err' : ''}`}>
                    {st === 'queued' ? '排队' : st === 'running' ? '运行中' : st === 'ok' ? '完成' : st === 'error' ? '失败' : '空闲'}
                  </span>
                  <b>{(n.data as { title?: string }).title || (n.data.kind === 'image' ? '生成图片' : (n.data as CardData).nodeType)}</b>
                  <button className="btn" style={{ padding: '2px 8px' }} onClick={() => setCenter(n.position.x, n.position.y, { zoom: 1 })}>定位</button>
                  {(st === 'running' || st === 'queued') && <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void cancelNode(n.id)}>取消</button>}
                </div>
              )
            })}
          </div>
        )}
        {shortcutOpen && (
          <div className="cx-panel cx-shortcuts">
            <div className="cx-panel-head">快捷键
              <button ref={scCloseRef} className="btn" style={{ marginLeft: 'auto', padding: '2px 8px' }} onClick={() => setShortcutOpen(false)}>×</button></div>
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
        {shareOpen && (
          <div className="cx-panel cx-share">
            <div className="cx-panel-head">分享画布
              <button className="btn" style={{ marginLeft: 'auto', padding: '2px 8px' }} onClick={() => setShareOpen(false)}>×</button></div>
            <div className="muted small" style={{ padding: 8 }}>
              分享链接依赖云端账本（尚未接入）。接入后可在「只读链接 / 可编辑链接」之间选择，并把画布发布到协作空间。
            </div>
            <div className="row tight" style={{ padding: '0 8px 10px' }}>
              <button className="btn" disabled>生成只读链接</button>
              <button className="btn" disabled>生成可编辑链接</button>
            </div>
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
            {pluginNodes.length > 0 && (
              <div className="cx-menu-sec">
                <div className="cx-menu-title">插件</div>
                {pluginNodes.map(p => (
                  <button key={p.type} className="cx-menu-item" onClick={() => { addPluginNode(p.type); setNodeMenuOpen(false) }}>
                    <b>{p.icon ? `${p.icon} ` : ''}{p.title}</b><small>{p.defaultSize?.width}×{p.defaultSize?.height}</small>
                  </button>
                ))}
              </div>
            )}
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
          <div className="cx-flow" ref={flowRef}>
            {cut && <div className="cx-cutline" style={{ left: cut.x1, top: cut.y1, width: Math.max(1, Math.hypot(cut.x2 - cut.x1, cut.y2 - cut.y1)), transform: `rotate(${Math.atan2(cut.y2 - cut.y1, cut.x2 - cut.x1)}rad)` }} />}
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              isValidConnection={isValidConnection}
              onNodeClick={onNodeClickStable}
              onPaneClick={onPaneClickStable}
              onSelectionChange={onSelectionChange}
              onNodeDragStop={onNodeDragStop}
              onEdgeDoubleClick={onEdgeDoubleClick}
              onMove={onMove}
              onMoveEnd={onMoveEnd}
              deleteKeyCode={null}
              snapToGrid
              snapGrid={SNAP_GRID}
              minZoom={0.1}
              maxZoom={4}
              selectionMode={SelectionMode.Partial}
              panOnDrag={spacePan || tool !== 'box'}
              selectionOnDrag={!spacePan && (tool === 'box' || (ctrlHeld && tool === 'pan'))}
              zoomOnPinch
              zoomOnScroll
              connectionMode={ConnectionMode.Loose}
              nodesDraggable={tool === 'select'}
              nodesConnectable={tool === 'select'}
              proOptions={PRO_OPTIONS}
              defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
            >
              <Background variant={BackgroundVariant.Dots} gap={18} size={1} color="#243044" />
              <Controls showInteractive={false} />
              <MiniMap pannable zoomable nodeColor="#2a3242" maskColor="rgba(10,14,20,.7)" />
              {alignLines.length > 0 && (
                <ViewportPortal>
                  <div className="cx-align-layer">
                    {alignLines.map((l, i) => (
                      <div key={i} className={`cx-align-${l.kind}`} style={l.kind === 'line' ? { left: l.pos } : { top: l.pos }} />
                    ))}
                  </div>
                </ViewportPortal>
              )}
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
                <h3>生成图片节点 <span className="cx-stamp">G-{stampOf(selected.id)}</span></h3>
                <GenParamsPanel id={selected.id} data={selData as ImageData} cap="image_sync"
                  sizes={sizes} models={models} onRun={() => runOne(selected.id)} />
                <label className="label" style={{ marginTop: 12 }}>无上游提示词时的文案</label>
                <textarea className="textarea" rows={3} value={(selData as ImageData).text}
                  onChange={e => update(selected.id, { text: e.target.value })} />
                <GenHistoryPanel id={selected.id} data={selData as ImageData} />
                {(selData as ImageData).error && <div className="cx-err" style={{ marginTop: 10 }}>{(selData as ImageData).error}</div>}
              </>
            )}
            {selected && selData?.kind === 'card' && (
              <>
                <h3>{(selData as CardData).title} 节点 <span className="cx-stamp">G-{stampOf(selected.id)}</span></h3>
                {(() => {
                  const cd = selData as CardData
                  const sp = specOf(cd.nodeType)
                  if (sp?.plugin && sp.nodeDef) {
                    return (
                      <>
                        <PluginParams nodeDef={sp.nodeDef} value={cd.pluginParams || {}}
                          onChange={patch => update(selected.id, { pluginParams: { ...(cd.pluginParams || {}), ...patch } })} />
                        <GenParamsPanel id={selected.id} data={cd}
                          cap={sp.cap || 'image_sync'}
                          sizes={sizes} models={models} onRun={() => runOne(selected.id)} />
                      </>
                    )
                  }
                  return (
                    <>
                      <label className="label">提示词</label>
                      <textarea className="textarea" rows={4} value={cd.prompt}
                        onChange={e => update(selected.id, { prompt: e.target.value })} />
                      <GenParamsPanel id={selected.id} data={cd}
                        cap={sp?.cap || 'image_sync'}
                        sizes={sizes} models={models} onRun={() => runOne(selected.id)} />
                    </>
                  )
                })()}
                <GenHistoryPanel id={selected.id} data={selData as CardData} />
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

        {/* 底部状态条：选中数 / 缩放 / 保存状态 */}
        <div className="cx-statusbar">
          <span>节点 {nodes.length} · 连线 {edges.length}</span>
          <span className="cx-sep" />
          <span>选中 {selIds.length}</span>
          <span className="cx-sep" />
          <span className="cx-zoom">缩放 {Math.round(zoom * 100)}%</span>
          <span className="cx-spacer" />
          <span className={dirty ? 'cx-save-st dirty' : 'cx-save-st'}>
            {dirty ? '未保存' : savedAt ? `已保存 ${new Date(savedAt).toLocaleTimeString()}` : '已就绪'}
          </span>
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
