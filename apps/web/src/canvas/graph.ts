import type { Edge, Node } from '@xyflow/react'
import { pluginSpec } from '../plugins/registry'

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
  /** 生成契约：全套参数（面板编辑，运行与复现共用） */
  params?: GenParams
  /** 溯源记录：每次运行一条（含 requestId / 入参 / 结果），可复现 */
  records?: GenRecord[]
}

export type OutputData = { kind: 'output'; images: string[]; title: string }

/** 生成契约：参数面板全套字段（对应 sidecar /invoke 的 params 透传白名单） */
export type GenParams = {
  /** 尺寸 WxH，如 1024x1024 */
  size: string
  /** 每项张数 1-4 */
  count: number
  /** 负向提示词（协议族支持时透传） */
  negative?: string
  /** 采样步数（视频/音频协议族） */
  steps?: number
  /** 随机种子（可复现） */
  seed?: string
  /** 画质：standard / hd（OpenAI 图像协议族） */
  quality?: string
  /** 风格（MJ 等协议族透传） */
  style?: string
  /** 时长秒（视频/音频） */
  duration?: number
  /** 长宽比（视频协议族 16:9 等） */
  aspect?: string
  /** 分辨率（视频协议族 720p/1080p） */
  resolution?: string
  /** 帧率（视频协议族） */
  fps?: number
}

/** 一次生成的溯源记录：入参指纹 + 结果 + 请求标识（复现 / 审计） */
export type GenRecord = {
  /** 记录 id（唯一） */
  id: string
  /** 请求标识 requestId（由客户端生成，随提交/轮询一致） */
  requestId: string
  /** 本次生效的完整入参（含上游拼接后的 prompt） */
  params: GenParams
  /** 实际提示词（上游拼接 + 模板渲染后的最终 prompt） */
  prompt: string
  model: string
  /** 上游返回的图片地址（1..n） */
  images: string[]
  /** 上游 task_id（异步任务） */
  taskId?: string
  /** 时间戳 */
  at: number
  /** 错误信息（失败记录） */
  error?: string
}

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

/** 统一端口解析：card 节点读注册表（内置 + 插件合并），legacy 节点用固定映射。返回该节点的输入端口与输出类型。 */
export function nodePorts(n: FlowNode): { ins: PortSpec[]; out: PortType | null } {
  const d = n.data
  if (d.kind === 'card') {
    const nodeType = (d as CardData).nodeType
    const builtin = NODE_REGISTRY.find(x => x.nodeType === nodeType)
    if (builtin) return { ins: builtin.in || [], out: builtin.out || null }
    const p = pluginSpec(nodeType)
    if (p) {
      return {
        ins: p.inputs.map(i => ({ type: i.type as PortType, multiple: !!i.multiple, label: i.title || i.id })),
        out: (p.outputs[0]?.type as PortType) || null,
      }
    }
    return { ins: [], out: null }
  }
  switch (d.kind) {
    case 'prompt': return { ins: [], out: 'text' }
    case 'text': return { ins: [], out: 'text' }
    case 'sku': return { ins: [], out: 'text[]' }
    case 'image': return { ins: [{ type: 'text' }, { type: 'text[]', multiple: true }], out: 'media.image[]' }
    case 'output': return { ins: [{ type: 'media.image[]', multiple: true }], out: null }
    case 'junction': {
      // merge 汇聚：多入一出（target 允许多源）；branch 分支：一入多出（target 仅一入，source 天然多出）
      const jm = (d as JunctionData).mode || 'merge'
      return { ins: [{ type: 'artifact', multiple: jm === 'merge' }], out: 'artifact' }
    }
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

/** 收集上游参考图（图生图）：上游节点 images / assetId 图片地址（本地素材转 dataURL） */
export function upstreamImages(nodes: FlowNode[], edges: FlowEdge[], nodeId: string, assetToData: (assetId: string) => Promise<string>): Promise<string[]> {
  const byId = new Map(nodes.map(n => [n.id, n]))
  const urls = new Set<string>()
  for (const e of edges) {
    if (e.target !== nodeId) continue
    if (e.targetHandle && e.targetHandle !== 'media.image[]' && e.targetHandle !== 'media.image' && e.targetHandle !== 'artifact') continue
    const src = byId.get(e.source)
    if (!src) continue
    const d = src.data as { images?: string[]; assetId?: string }
    for (const u of (d.images || []).slice(0, 4)) if (u) urls.add(u)
  }
  return Promise.all(
    [...urls].map(async u => {
      if (u.startsWith('http') || u.startsWith('data:')) return u
      return assetToData(u).catch(() => u)
    }),
  )
}

/** 把本地素材 ID 读成 dataURL（走 /assets/{id}/data，返回 base64） */
export async function assetToDataUrl(assetId: string): Promise<string> {
  const { api } = await import('../api/client')
  const d = await api.get<{ mime: string; base64: string }>(`/assets/${assetId}/data`)
  return `data:${d.mime};base64,${d.base64}`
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

/** 节点稳定编号：由 id 哈希派生 8 位纯数字（同文档内唯一），不随移动/改名变化（总纲：G-XXXXXXXX）。
 *  hash 取前 8 位数字；同文档内撞号时在该节点内部自增后缀，保持其余节点不变。 */
export function stableNodeIds(ids: string[]): Map<string, string> {
  const out = new Map<string, string>()
  const used = new Set<string>()
  for (const id of ids) {
    let h = 5381
    for (let i = 0; i < id.length; i++) h = ((h * 33) ^ id.charCodeAt(i)) >>> 0
    let digits = String(h % 100000000).padStart(8, '0')
    let n = digits
    let k = 2
    while (used.has(n)) {
      n = digits.slice(0, 8 - String(k).length) + String(k)
      k++
      if (k > 99) { // 极端兜底：直接换一个哈希派生段
        digits = String((h * (k - 1)) % 100000000).padStart(8, '0')
        n = digits; k = 2
      }
    }
    used.add(n)
    out.set(id, n)
  }
  return out
}

/** 对齐参考线：拖拽中节点（AABB）与其他节点比较 6 条线（左/中/右/上/中/下）。
 *  返回 { 需要吸附的 x/y 偏移, 命中的参考线列表 }。align 含左中右线；x 含上中下线。 */
export interface AlignLine {
  /** line | xline（竖向线 / 横向线） */
  kind: 'line' | 'xline'
  /** 参考线在画布坐标里的位置 */
  pos: number
  /** 命中的其他节点 id 列表 */
  targets: string[]
}

export function computeAlignment(
  moving: { x: number; y: number; w: number; h: number },
  others: { id: string; x: number; y: number; w: number; h: number }[],
  threshold = 4,
): { dx: number; dy: number; lines: AlignLine[] } {
  const mx = [moving.x, moving.x + moving.w / 2, moving.x + moving.w]
  const my = [moving.y, moving.y + moving.h / 2, moving.y + moving.h]
  const lines: AlignLine[] = []
  let dx = 0, dy = 0
  let bestDx = threshold + 1, bestDy = threshold + 1
  const pushLine = (kind: 'line' | 'xline', pos: number, targets: string[]) => {
    const dup = lines.find(l => l.kind === kind && Math.abs(l.pos - pos) < 0.01)
    if (dup) { for (const t of targets) if (!dup.targets.includes(t)) dup.targets.push(t) }
    else lines.push({ kind, pos, targets })
  }
  for (const o of others) {
    const ox = [o.x, o.x + o.w / 2, o.x + o.w]
    const oy = [o.y, o.y + o.h / 2, o.y + o.h]
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        const d = ox[j] - mx[i]
        if (Math.abs(d) <= threshold && Math.abs(d) < Math.abs(bestDx)) {
          bestDx = d; dx = d
        }
      }
    }
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        const d = oy[j] - my[i]
        if (Math.abs(d) <= threshold && Math.abs(d) < Math.abs(bestDy)) {
          bestDy = d; dy = d
        }
      }
    }
    // 命中线记录
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        if (Math.abs(ox[j] - mx[i]) <= threshold) pushLine('line', ox[j], [o.id])
        if (Math.abs(oy[j] - my[i]) <= threshold) pushLine('xline', oy[j], [o.id])
      }
    }
  }
  // 吸附量只取最贴近的一条（已由 best 记录）；未命中则 0
  if (bestDx > threshold) dx = 0
  if (bestDy > threshold) dy = 0
  return { dx, dy, lines }
}

/** 拓扑序；成环的节点被跳过（不阻塞其余执行） */
export function topoOrder(nodes: FlowNode[], edges: FlowEdge[]): string[] {  const indeg = new Map<string, number>()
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
  /** 生成契约：全套参数 */
  params?: GenParams
  /** 溯源记录：每次运行一条 */
  records?: GenRecord[]
  /** 便签底色（sticky 专用） */
  stickyColor?: StickyColor
  /** LLM 输出模式：text 文本 | list 多维表格 */
  outputMode?: 'text' | 'list'
  /** 表格数据（table 节点 / LLM list 输出）：首行为表头 */
  table?: { columns: string[]; rows: string[][] }
  /** 插件节点参数（schema 驱动，键值按 params.properties 生成） */
  pluginParams?: Record<string, unknown>
  /** 是否插件节点（渲染层据此走插件分支 + 缺失占位） */
  plugin?: boolean
}

export type JunctionData = {
  kind: 'junction'
  title: string
  /** 汇聚（多入一出）/ 分支（一入多出） */
  mode: 'merge' | 'branch'
}

/** 便签 6 种底色（总纲 stickyColor 枚举） */
export type StickyColor = 'yellow' | 'rose' | 'orange' | 'green' | 'blue' | 'purple'
export const STICKY_COLORS: { key: StickyColor; label: string }[] = [
  { key: 'yellow', label: '黄' }, { key: 'rose', label: '玫红' }, { key: 'orange', label: '橙' },
  { key: 'green', label: '绿' }, { key: 'blue', label: '蓝' }, { key: 'purple', label: '紫' },
]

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

/* ── 生成契约（P2）：建卡校验 / 参数合并 / 溯源 ─────────────── */

/** 建卡契约校验：返回问题列表（空数组 = 通过）。红线条目：模型必选、尺寸合法、张数 1-4。 */
export function validateGenCard(d: { model?: string; size?: string; count?: number; params?: GenParams; prompt?: string }): string[] {
  const errs: string[] = []
  const size = (d.params?.size || d.size || '').trim()
  if (!(d.model || '').trim()) errs.push('未选择模型')
  if (size && !/^\d{2,5}x\d{2,5}$/.test(size)) errs.push(`尺寸格式应为「宽x高」，当前：${size || '空'}`)
  const count = d.params?.count ?? d.count ?? 1
  if (!Number.isFinite(count) || count < 1 || count > 4) errs.push('每项张数须在 1-4 之间')
  return errs
}

/** 把面板参数合并进 invoke params（含契约字段白名单；n = 张数，上游 image 协议族读取） */
export function buildGenParams(d: { size?: string; count?: number; params?: GenParams }): GenParams & { n: number } {
  const p = d.params || {} as GenParams
  const out: GenParams = { size: p.size || d.size || '1024x1024', count: p.count ?? d.count ?? 1 }
  if (p.negative?.trim()) out.negative = p.negative
  if (p.steps) out.steps = p.steps
  if (p.seed?.trim()) out.seed = p.seed
  if (p.quality) out.quality = p.quality
  if (p.style?.trim()) out.style = p.style
  if (p.duration) out.duration = p.duration
  if (p.aspect) out.aspect = p.aspect
  if (p.resolution) out.resolution = p.resolution
  if (p.fps) out.fps = p.fps
  return { ...out, n: out.count }
}

/** 生成请求 ID：timestamp(36) + 4 位随机（提交/轮询/溯源一致） */
export function newRequestId(): string {
  return `rq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

/** 把 LLM 文本 / 粘贴内容解析成表格（markdown 表格 | 逗号/制表符分隔 | 换行），首行为表头。
 *  无表头语义时自动补 C1..Cn。返回 { columns, rows }（行数可为 0）。 */
export function parseTable(text: string): { columns: string[]; rows: string[][] } {
  const lines = (text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  if (!lines.length) return { columns: [], rows: [] }
  const splitRow = (l: string): string[] => {
    let s = l.trim()
    if (s.startsWith('|')) s = s.slice(1)
    if (s.endsWith('|')) s = s.slice(0, -1)
    // 若含 | 用 markdown 分隔，否则逗号/制表符
    if (s.includes('|')) return s.split('|').map(c => c.trim())
    if (/[\t,]/.test(s)) return s.split(/[\t,]/).map(c => c.trim())
    return [s]
  }
  // markdown 表格的分隔行（|---|）跳过
  const rows = lines
    .filter(l => !/^\s*\|?[\s:-]+\|[\s|:-]+\|?\s*$/.test(l) || !l.includes('|'))
    .map(splitRow)
    .filter(r => r.length && r.some(c => c))
  if (!rows.length) return { columns: [], rows: [] }
  const maxCols = Math.max(...rows.map(r => r.length))
  const columns = rows[0].map((c, i) => c || `列${i + 1}`)
  while (columns.length < maxCols) columns.push(`列${columns.length + 1}`)
  const body = rows.slice(1).map(r => {
    const out = r.slice()
    while (out.length < maxCols) out.push('')
    return out.slice(0, maxCols)
  })
  return { columns, rows: body }
}

/** 创建溯源记录 */
export function makeRecord(partial: Omit<GenRecord, 'id' | 'at'>): GenRecord {
  return { id: `rec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`, at: Date.now(), ...partial }
}

/* ── 插件节点（P2）：specOf 合并 + 提示词渲染 + 参数默认 ─────────── */

/** 统一节点规格查询：内置优先，未命中再查插件注册表。返回 { title, cap, in, out, w, h, category, plugin? }。 */
export function specOf(nodeType: string) {
  const builtin = NODE_REGISTRY.find(n => n.nodeType === nodeType)
  if (builtin) {
    return {
      key: builtin.key, title: builtin.title, cat: builtin.cat, w: builtin.w, h: builtin.h,
      cap: builtin.cap, in: builtin.in || [], out: builtin.out || null, plugin: false,
    }
  }
  const p = pluginSpec(nodeType)
  if (!p) return null
  return {
    key: p.type, title: p.title, cat: p.category, w: p.defaultSize?.width || 360, h: p.defaultSize?.height || 320,
    cap: p.executor?.capability, in: p.inputs.map(i => ({ type: i.type as PortType, multiple: !!i.multiple, label: i.title || i.id })),
    out: (p.outputs[0]?.type as PortType) || null, plugin: true, nodeDef: p,
  }
}

/** 按插件节点 params schema 生成默认参数对象（string 用 default 或空串，integer/number 用 default 或最小值，boolean 用 default 或 false）。 */
export function pluginParamDefaults(nodeType: string): Record<string, unknown> {
  const p = pluginSpec(nodeType)
  if (!p?.params?.properties) return {}
  const out: Record<string, unknown> = {}
  for (const [k, sch] of Object.entries(p.params.properties)) {
    if (sch && typeof sch === 'object' && 'default' in sch) { out[k] = sch.default; continue }
    const t = (sch as Record<string, unknown>)?.type
    if (t === 'boolean') out[k] = false
    else if (t === 'integer' || t === 'number') out[k] = (sch as { minimum?: number }).minimum ?? 0
    else out[k] = ''
  }
  return out
}

/** 渲染插件节点提示词模板：{{input.<id>}} / {{params.<key>}} / {{<输入端口id>}}。
 *  文本输入取上游拼接 prompt 映射；media 输入不进模板（走参考图通道，占位替换为空）。 */
export function renderPluginPrompt(
  tpl: string,
  opts: { inputText: Record<string, string>; params: Record<string, unknown> },
): string {
  const { inputText, params } = opts
  return tpl.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_m, refRaw: string) => {
    const ref = refRaw.trim()
    if (ref.startsWith('input.')) return inputText[ref.slice(6)] ?? ''
    if (ref.startsWith('params.')) return String(params[ref.slice(7)] ?? '')
    if (ref in inputText) return inputText[ref]
    if (ref in params) return String(params[ref])
    return ''
  })
}

/** 把插件模板（cx-templates/v1）转成画布 nodes/edges（模板铺画布）。
 *  内置节点用 flowType 映射 React Flow type；插件节点复用 card + plugin 标记。
 *  ref → 稳定 node id；x/y 用模板坐标；edges 用 fromPort/toPort 映射 handle。 */
export function templateToGraph(
  tpl: { nodes: { ref: string; nodeType: string; x: number; y: number; params?: Record<string, unknown> }[]; edges: { from: string; to: string; fromPort?: string; toPort?: string }[] },
): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes: FlowNode[] = tpl.nodes.map(n => {
    const spec = NODE_REGISTRY.find(x => x.nodeType === n.nodeType)
    const id = n.ref
    const pos = { x: n.x || 0, y: n.y || 0 }
    if (spec) {
      if (spec.flowType === 'prompt') {
        return { id, type: 'prompt', position: pos, data: { kind: 'prompt', text: '' } as AnyData }
      }
      if (spec.flowType === 'group') {
        return { id, type: 'group', position: pos, data: { title: spec.title } as unknown as AnyData, style: { width: spec.w, height: spec.h } }
      }
      if (spec.flowType === 'sku') {
        return { id, type: 'sku', position: pos, data: { kind: 'sku', rows: '', template: '{{product}}' } as AnyData }
      }
      if (spec.flowType === 'junction') {
        return { id, type: 'junction', position: pos, data: { kind: 'junction', title: '转接' } as AnyData, style: { width: spec.w, height: spec.h } }
      }
      const cd: CardData = {
        kind: 'card', nodeType: spec.nodeType!, title: spec.title, prompt: '', model: '', size: '1024x1024',
        count: 1, state: 'idle', images: [], text: '', history: [], idx: 0,
      }
      return { id, type: 'card', position: pos, data: cd as AnyData, style: { width: spec.w } }
    }
    // 插件节点
    const p = pluginSpec(n.nodeType)
    const cd: CardData = {
      kind: 'card', nodeType: n.nodeType, title: p?.title || n.nodeType, prompt: '', model: '', size: '1024x1024',
      count: 1, state: 'idle', images: [], text: '', history: [], idx: 0,
      plugin: true, pluginParams: { ...pluginParamDefaults(n.nodeType), ...(n.params || {}) },
    }
    return { id, type: 'card', position: pos, data: cd as AnyData, style: { width: p?.defaultSize?.width || 360 } }
  })

  const edges: FlowEdge[] = tpl.edges.map((e, i) => ({
    id: `e-tpl-${i}-${Date.now().toString(36)}`,
    source: e.from, target: e.to,
    sourceHandle: e.fromPort || undefined, targetHandle: e.toPort || undefined,
  }))

  return { nodes, edges }
}
