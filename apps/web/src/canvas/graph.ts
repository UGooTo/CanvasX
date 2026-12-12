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

export const HANDLE = {
  text: 'text',
  items: 'items',
  images: 'images',
} as const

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
}

export type JunctionData = { kind: 'junction'; title: string }

/** 19 种内置节点注册表（title/分类/尺寸/能力按复刻总纲 1.2 节） */
export interface NodeSpec {
  key: string
  title: string
  cat: '素材' | '生成' | 'AI' | '数据' | '布局' | '流程' | '文本'
  w: number
  h: number
  flowType: 'card' | 'prompt' | 'group' | 'sku' | 'junction'
  nodeType?: string   // flowType='card' 时的 nodeType
  cap?: string        // image_sync / video_async / audio / chat
  out?: string
}

export const NODE_REGISTRY: NodeSpec[] = [
  { key: 'image-asset', title: '图片', cat: '素材', w: 500, h: 500, flowType: 'card', nodeType: 'image-asset', out: 'media.image' },
  { key: 'video-asset', title: '视频', cat: '素材', w: 600, h: 338, flowType: 'card', nodeType: 'video-asset', out: 'media.video' },
  { key: 'audio-asset', title: '音频', cat: '素材', w: 500, h: 180, flowType: 'card', nodeType: 'audio-asset', out: 'media.audio' },
  { key: 'file-asset', title: '文件', cat: '素材', w: 360, h: 180, flowType: 'card', nodeType: 'file-asset', out: 'file' },
  { key: 'image-generator', title: '图片生成', cat: '生成', w: 300, h: 380, flowType: 'card', nodeType: 'image-generator', cap: 'image_sync', out: 'media.image' },
  { key: 'midjourney', title: 'Midjourney', cat: '生成', w: 360, h: 420, flowType: 'card', nodeType: 'midjourney', cap: 'image_sync', out: 'media.image' },
  { key: 'video-generator', title: '视频生成', cat: '生成', w: 360, h: 380, flowType: 'card', nodeType: 'video-generator', cap: 'video_async', out: 'media.video' },
  { key: 'audio-generator', title: '音频生成', cat: '生成', w: 360, h: 380, flowType: 'card', nodeType: 'audio-generator', cap: 'audio', out: 'media.audio' },
  { key: 'llm', title: 'LLM', cat: 'AI', w: 360, h: 310, flowType: 'card', nodeType: 'llm', cap: 'chat', out: 'text' },
  { key: 'deepseek', title: 'DeepSeek', cat: 'AI', w: 440, h: 680, flowType: 'card', nodeType: 'deepseek', cap: 'chat', out: 'text' },
  { key: 'table', title: '多维表格', cat: '数据', w: 520, h: 320, flowType: 'card', nodeType: 'table', out: 'table' },
  { key: 'image-compare', title: '图像对比', cat: '数据', w: 520, h: 340, flowType: 'card', nodeType: 'image-compare', out: '' },
  { key: 'mosaic', title: '图片拼接', cat: '数据', w: 380, h: 300, flowType: 'card', nodeType: 'mosaic', out: 'media.image' },
  { key: 'color-restore', title: '修复色调', cat: '数据', w: 400, h: 440, flowType: 'card', nodeType: 'color-restore', out: 'media.image' },
  { key: 'group', title: '分组', cat: '布局', w: 560, h: 380, flowType: 'group' },
  { key: 'prompt', title: '提示词', cat: '文本', w: 300, h: 180, flowType: 'prompt' },
  { key: 'sticky', title: '便签', cat: '布局', w: 240, h: 220, flowType: 'card', nodeType: 'sticky' },
  { key: 'loop', title: '循环', cat: '流程', w: 400, h: 640, flowType: 'sku' },
  { key: 'junction', title: '转接点', cat: '流程', w: 68, h: 42, flowType: 'junction' },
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
