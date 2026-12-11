import type { Edge, Node } from '@xyflow/react'

export type NodeKind = 'prompt' | 'text' | 'sku' | 'image' | 'output'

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
  error?: string
}

export type OutputData = { kind: 'output'; images: string[]; title: string }

export type AnyData = PromptData | TextData | SkuData | ImageData | OutputData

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
