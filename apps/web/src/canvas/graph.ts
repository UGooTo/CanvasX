import type { Edge, Node } from '@xyflow/react'

export type NodeKind = 'prompt' | 'text' | 'sku' | 'image' | 'output' | 'card' | 'junction'

export type RunState = 'idle' | 'queued' | 'running' | 'ok' | 'error'

export type PromptData = { kind: 'prompt'; text: string }

/** 便签式纯文本节点（spec 的 text 类型） */
export type TextData = { kind: 'text'; text: string; title: string }

export type SkuData = {
  kind: 'sku'
  /** 每行一个 SKU，格式 SKU|商品描述 */
  rows: string
  /** 模板，支持 {{sku}} {{product}} {{index}} */
  template: string
}

export type ImageData = {
  kind: 'image'
  model: string
  size: string
  count: number
  /** 无上游提示词时使用 */
  text: string
  state: RunState
  images: string[]
  history: string[]
  idx: number
  error?: string
}

export type OutputData = { kind: 'output'; images: string[]; title: string }

export type AnyData = PromptData | TextData | SkuData | ImageData | OutputData | CardData | JunctionData

export type FlowNode = Node<AnyData>
export type FlowEdge = Edge

export type GraphFile = { version: 1; nodes: FlowNode[]; edges: FlowEdge[] }

/** 兼容旧 handle id（items=循环项数组→text[]，images=结果图→media.image[]） */
export const HANDLE = {
  text: 'text',
  items: 'text[]',
  images: 'media.image[]',
} as const

/* ── 端口类型系统（14 种，复刻总纲附录）────────────────────────── */
export const PORT_TYPES = [
  'text', 'text[]', 'json', 'table', 'file', 'file[]',
  'media.image', 'media.image[]', 'media.video', 'media.video[]',
  'media.audio', 'media.audio[]', 'artifact', 'event',
] as const

export type PortType = (typeof PORT_TYPES)[number]

export interface PortSpec {
  /** 端口类型，也是 React Flow handle id（同节点内唯一） */
  type: PortType
  /** 输入端口：true 表示接受数组汇入（数组→单值也放行） */
  multiple?: boolean
  label?: string
}

const _base = (t: PortType): string => t.replace(/\[\]$/, '')
const _isArr = (t: PortType): boolean => t.endsWith('[]')

/** 14 种端口兼容判断（复刻总纲 3.3 规则） */
export function portsCompatible(src: PortType, dst: PortType, dstMultiple = false): { ok: boolean; reason?: string } {
  // artifact 强转：任何非 event 都能接
  if (dst === 'artifact') return src === 'event' ? { ok: false, reason: 'event 不能接到 artifact' } : { ok: true }
  // artifact 作为源（转接点透传）：通配到任何非 event 目标
  if (src === 'artifact') return dst === 'event' ? { ok: false, reason: '不能接入 event' } : { ok: true }
  // event 只能接 event
  if (dst === 'event') return { ok: src === 'event', reason: 'event 端口只能接 event' }
  if (src === 'event') return { ok: false, reason: 'event 不能作为数据输入' }
  // file / file[] 接受所有 media.*
  if ((dst === 'file' || dst === 'file[]') && _base(src).startsWith('media.')) return { ok: true }
  // table → json 直通
  if (dst === 'json' && src === 'table') return { ok: true }
  // 同类型直通
  if (src === dst) return { ok: true }
  // 数组 → 单值（base 相同）：默认拒绝，目标声明 multiple 放行
  if (_isArr(src) && !_isArr(dst) && _base(src) === _base(dst)) {
    return dstMultiple
      ? { ok: true }
      : { ok: false, reason: '多值输出不能连接到单值输入' }
  }
  // 单值 → 数组（升维）：允许
  if (!_isArr(src) && _isArr(dst) && _base(src) === _base(dst)) return { ok: true }
  return { ok: false, reason: `端口类型不匹配：${src} → ${dst}` }
}

/** 统一端口解析：card 节点读注册表，legacy 节点用固定映射。返回该节点的输入端口与输出类型。 */
export function nodePorts(n: FlowNode): { ins: PortSpec[]; out: PortType | null } {
  const d = n.data
  if (d.kind === 'card') {
    const spec = NODE_REGISTRY.find(x => x.nodeType === (d as CardData).nodeType)
    return { ins: spec?.in || [], out: spec?.out || null }
  }
  switch (d.kind) {
    case 'prompt': return { ins: [], out: 'text' }
    case 'text': return { ins: [], out: 'text' }
    case 'sku': return { ins: [], out: 'text[]' }
    case 'image': return { ins: [{ type: 'text' }, { type: 'text[]', multiple: true }], out: 'media.image[]' }
    case 'output': return { ins: [{ type: 'media.image[]', multiple: true }], out: null }
    case 'junction': return { ins: [{ type: 'artifact' }], out: 'artifact' }
    default: return { ins: [], out: null }
  }
}

/** 从上游连线里取出 image 节点的提示词 / 循环项 */
export function upstream(nodes: FlowNode[], edges: FlowEdge[], nodeId: string) {
  const inEdges = edges.filter(e => e.target === nodeId)
  const byId = new Map(nodes.map(n => [n.id, n]))
  let promptText = ''
  let rows: string[] = []
  for (const e of inEdges) {
    const src = byId.get(e.source)
    if (!src) continue
    if ((src.data.kind === 'prompt' || src.data.kind === 'text') && e.targetHandle === HANDLE.text) {
      const t = src.data.kind === 'prompt' ? (src.data as PromptData).text : (src.data as TextData).text
      promptText += (promptText ? '\n' : '') + t
    }
    if (src.data.kind === 'sku' && e.targetHandle === HANDLE.items) {
      rows = (src.data as SkuData).rows.split('\n').map(s => s.trim()).filter(Boolean)
    }
  }
  return { promptText, rows }
}

/** 渲染 {{var}} */
export function renderTpl(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(vars[k] ?? ''))
}

/** 从上游 SKU 行拆出 sku / product */
export function parseRow(line: string, index: number) {
  const parts = line.split(/[|,，\t]/).map(s => s.trim()).filter(Boolean)
  const sku = parts[0] || `SKU-${String(index + 1).padStart(3, '0')}`
  const product = parts.slice(1).join(' ') || sku
  return { sku, product }
}

/** 拓扑序；成环的节点被跳过（不阻塞其余执行） */
export function topoOrder(nodes: FlowNode[], edges: FlowEdge[]): string[] {
  const indeg = new Map<string, number>()
  const adj = new Map<string, string[]>()
  for (const n of nodes) { indeg.set(n.id, 0); adj.set(n.id, []) }
  for (const e of edges) {
    if (!indeg.has(e.target) || !adj.has(e.source)) continue
    adj.get(e.source)!.push(e.target)
    indeg.set(e.target, (indeg.get(e.target) || 0) + 1)
  }
  const q = nodes.filter(n => (indeg.get(n.id) || 0) === 0).map(n => n.id)
  const out: string[] = []
  while (q.length) {
    const id = q.shift()!
    out.push(id)
    for (const nxt of adj.get(id) || []) {
      const d = (indeg.get(nxt) || 1) - 1
      indeg.set(nxt, d)
      if (d === 0) q.push(nxt)
    }
  }
  return out
}

/** 从 /api/invoke 的返回里尽力取图片地址 */
export function pickImages(data: unknown): string[] {
  const out: string[] = []
  const visit = (v: unknown, depth: number) => {
    if (depth > 4 || v == null) return
    if (typeof v === 'string') {
      if (/^https?:\/\//.test(v) || v.startsWith('data:image')) out.push(v)
      return
    }
    if (Array.isArray(v)) { v.forEach(x => visit(x, depth + 1)); return }
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>
      for (const k of ['url', 'image_url', 'b64_json']) {
        const val = o[k]
        if (typeof val === 'string' && val) {
          out.push(val.startsWith('http') || val.startsWith('data:') ? val : `data:image/png;base64,${val}`)
        }
      }
      for (const val of Object.values(o)) visit(val, depth + 1)
    }
  }
  visit(data, 0)
  return Array.from(new Set(out)).filter(u => u.startsWith('http') || u.startsWith('data:image'))
}


/** 通用卡片节点：覆盖生成/AI/数据/素材类内置节点，用 nodeType 区分 */
export type CardData = {
  kind: 'card'
  nodeType: string
  title: string
  prompt: string
  model: string
  size: string
  count: number
  state: RunState
  images: string[]
  text: string
  history: string[]
  idx: number
  assetId?: string
  mime?: string
  error?: string
  /** 异步任务的 task_id（video/audio/MJ 提交后轮询用） */
  taskId?: string
}

export type JunctionData = { kind: 'junction'; title: string }

/** 19 种内置节点注册表（title/分类/尺寸/能力按复刻总纲 1.2 节；端口按第 4 节能力矩阵） */
export interface NodeSpec {
  key: string
  title: string
  cat: '素材' | '生成' | 'AI' | '数据' | '布局' | '流程' | '文本'
  w: number
  h: number
  flowType: 'card' | 'prompt' | 'group' | 'sku' | 'junction'
  nodeType?: string   // flowType='card' 时的 nodeType
  cap?: string        // image_sync / video_async / audio / chat
  /** 输入端口（按能力矩阵）；junction 的任意输入在渲染层特殊处理 */
  in?: PortSpec[]
  /** 输出端口类型；无输出则不声明 */
  out?: PortType
}

export const NODE_REGISTRY: NodeSpec[] = [
  { key: 'image-asset', title: '图片', cat: '素材', w: 500, h: 500, flowType: 'card', nodeType: 'image-asset', out: 'media.image[]' },
  { key: 'video-asset', title: '视频', cat: '素材', w: 600, h: 338, flowType: 'card', nodeType: 'video-asset', out: 'media.video' },
  { key: 'audio-asset', title: '音频', cat: '素材', w: 500, h: 180, flowType: 'card', nodeType: 'audio-asset', out: 'media.audio' },
  { key: 'file-asset', title: '文件', cat: '素材', w: 360, h: 180, flowType: 'card', nodeType: 'file-asset', out: 'file' },
  { key: 'image-generator', title: '图片生成', cat: '生成', w: 300, h: 380, flowType: 'card', nodeType: 'image-generator', cap: 'image_sync', in: [{ type: 'media.image[]', multiple: true, label: '参考图' }], out: 'media.image[]' },
  { key: 'midjourney', title: 'Midjourney', cat: '生成', w: 360, h: 420, flowType: 'card', nodeType: 'midjourney', cap: 'image_async', in: [{ type: 'media.image[]', multiple: true, label: '参考图' }], out: 'media.image[]' },
  { key: 'video-generator', title: '视频生成', cat: '生成', w: 360, h: 380, flowType: 'card', nodeType: 'video-generator', cap: 'video_async', in: [{ type: 'media.image[]', multiple: true, label: '首/尾帧' }], out: 'media.video' },
  { key: 'audio-generator', title: '音频生成', cat: '生成', w: 360, h: 380, flowType: 'card', nodeType: 'audio-generator', cap: 'audio', in: [{ type: 'text', label: '文本' }, { type: 'media.audio', label: '参考音频' }], out: 'media.audio' },
  { key: 'llm', title: 'LLM', cat: 'AI', w: 360, h: 310, flowType: 'card', nodeType: 'llm', cap: 'chat', in: [{ type: 'text', label: '文本' }, { type: 'media.image[]', multiple: true, label: '图像' }], out: 'text' },
  { key: 'deepseek', title: 'DeepSeek', cat: 'AI', w: 440, h: 680, flowType: 'card', nodeType: 'deepseek', cap: 'chat', in: [{ type: 'text', label: '文本' }, { type: 'media.image[]', multiple: true, label: '图像' }], out: 'text' },
  { key: 'table', title: '多维表格', cat: '数据', w: 520, h: 320, flowType: 'card', nodeType: 'table', in: [{ type: 'json', label: 'JSON' }, { type: 'table', label: '表格' }], out: 'table' },
  { key: 'image-compare', title: '图像对比', cat: '数据', w: 520, h: 340, flowType: 'card', nodeType: 'image-compare', in: [{ type: 'media.image[]', multiple: true, label: '图像' }] },
  { key: 'mosaic', title: '图片拼接', cat: '数据', w: 380, h: 300, flowType: 'card', nodeType: 'mosaic', in: [{ type: 'media.image[]', multiple: true, label: '图像' }], out: 'media.image' },
  { key: 'color-restore', title: '修复色调', cat: '数据', w: 400, h: 440, flowType: 'card', nodeType: 'color-restore', in: [{ type: 'media.image', label: '图像' }], out: 'media.image' },
  { key: 'group', title: '分组', cat: '布局', w: 560, h: 380, flowType: 'group' },
  { key: 'prompt', title: '提示词', cat: '文本', w: 300, h: 180, flowType: 'prompt', in: [{ type: 'text', label: '文本' }], out: 'text' },
  { key: 'sticky', title: '便签', cat: '布局', w: 240, h: 220, flowType: 'card', nodeType: 'sticky' },
  { key: 'loop', title: '循环', cat: '流程', w: 400, h: 640, flowType: 'sku', in: [{ type: 'text', label: '文本' }, { type: 'media.image', label: '图像' }], out: 'text[]' },
  { key: 'junction', title: '转接点', cat: '流程', w: 68, h: 42, flowType: 'junction', in: [{ type: 'artifact', label: '任意' }], out: 'artifact' },
]


/** 从 /invoke 返回里尽力取文本（chat/llm 用） */
export function pickText(data: unknown): string {
  const out: string[] = []
  const visit = (v: unknown, depth: number) => {
    if (depth > 4 || v == null) return
    if (typeof v === 'string') { out.push(v); return }
    if (Array.isArray(v)) { v.forEach(x => visit(x, depth + 1)); return }
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>
      for (const k of ['content', 'text', 'answer', 'message']) {
        if (typeof o[k] === 'string' && o[k]) out.push(o[k] as string)
      }
      for (const val of Object.values(o)) visit(val, depth + 1)
    }
  }
  visit(data, 0)
  return out.join('\n')
}
