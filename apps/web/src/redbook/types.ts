/** 红绿书爆款图文生成器（docs/15）· 前端类型契约（与后端 /api/redbook 序列化保持 camelCase 一致）。 */

export type RedbookStage = 'planning' | 'outline' | 'generating' | 'result' | 'failed' | 'cancelled'
export type RedbookPageType = 'cover' | 'content' | 'summary'
export type RedbookPageStatus = 'pending' | 'generating' | 'qa' | 'ok' | 'failed' | 'skipped'

export const PAGE_TYPE_LABEL: Record<RedbookPageType, string> = {
  cover: '封面',
  content: '内容',
  summary: '总结',
}

export interface RedbookOutlinePage {
  idx: number
  type: RedbookPageType
  title: string
  subtitle: string
  content: string
  visual: string
}

export interface RedbookOutline {
  title: string
  subtitle: string
  keywords: string[]
  pages: RedbookOutlinePage[]
}

export interface RedbookStyleBible {
  palette: string[]
  typography: string
  layout: string
  motifs: string[]
  mood: string
  lighting: string
  notes?: string
}

export interface RedbookContent {
  titles: string[]
  copywriting: string
  tags: string[]
}

export interface RedbookQA {
  /** 后端 Pydantic 序列化可能是 pass 或 pass_（按字段名 dump） */
  pass?: boolean
  pass_?: boolean
  score?: number
  issues?: string[]
  text_match?: boolean
  watermark?: boolean
  style_consistency?: boolean
}

export interface RedbookPage {
  idx: number
  type: RedbookPageType
  title: string
  subtitle: string
  content: string
  visual: string
  status: RedbookPageStatus
  assetId: string
  error: string
  attempts: number
  qa: RedbookQA | null
  model: string
  updatedAt: string
}

export interface RedbookSession {
  id: string
  topic: string
  stylePreset: string
  pageCount: number
  stage: RedbookStage
  status: string
  outline: RedbookOutline
  styleBible: RedbookStyleBible | null
  content: RedbookContent | null
  referenceAssetIds: string[]
  pages: RedbookPage[]
  error: string
  createdAt: string
  updatedAt: string
  generating?: boolean
  contentRunning?: boolean
}

export interface RedbookSessionItem {
  id: string
  topic: string
  stylePreset: string
  pageCount: number
  stage: RedbookStage
  status: string
  coverAssetId: string
  createdAt: string
  updatedAt: string
}

export interface RedbookStylePreset {
  id: string
  name: string
  description: string
  palette: string[]
  typography: string
  layout: string
  motifs: string[]
  mood: string
  lighting: string
  size: string
}

export interface RedbookMeta {
  defaultStyle: string
  styles: RedbookStylePreset[]
  pageCount: { min: number; max: number; default: number }
}

export interface RedbookEvent {
  id: string
  idx: number
  event: string
  data: Record<string, unknown>
  createdAt: string
}

export interface RedbookDraft {
  topic: string
  pageCount: number
  stylePreset: string
  referenceAssetIds: string[]
}

export function qaPassed(qa: RedbookQA | null | undefined): boolean {
  if (!qa) return true
  const v = qa.pass ?? qa.pass_
  return v !== false
}

export function stageText(stage: string, status?: string): string {
  if (stage === 'planning') return '策划大纲中'
  if (stage === 'generating') return '生成图片中'
  if (status === 'cancelled') return '已取消'
  if (stage === 'failed') return '失败'
  if (stage === 'outline') return '待确认大纲'
  if (stage === 'result') return status === 'failed' ? '部分失败' : '已完成'
  return stage
}

export function formatTime(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
