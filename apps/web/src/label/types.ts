/** 标贴套图工作台（docs/16）· 前端类型契约。 */

export type LabelStage = 'designing' | 'review' | 'rendering' | 'completed' | 'failed' | 'cancelled'
export type LabelItemStatus = 'pending' | 'generating' | 'qa' | 'ok' | 'failed'

export interface LabelDesignSpec {
  index?: number
  title?: string
  subject_elements?: string[]
  composition?: string
  paper?: string
  typography?: string
  label_text?: string
  prompt?: string
  regenerated?: number
}

export interface SceneMeta {
  key?: string
  name?: string
  scene?: string
  product?: string
  placement?: string
  props?: string[]
  lighting?: string
  palette?: string[]
  camera?: string
  reason?: string
  role?: string
}

export interface LabelQA {
  pass?: boolean
  pass_?: boolean
  label_visible?: boolean
  label_shape_ok?: boolean
  text_ok?: boolean
  style_match?: boolean
  watermark?: boolean
  score?: number
  issues?: string[]
  skipped?: boolean
  master_warning?: string
}

export interface LabelUsage {
  model?: string
  calls?: number
  tokens?: number
  promptTokens?: number
  completionTokens?: number
  images?: number
  cost?: number
  platformCost?: number | null
  display?: number
  unit?: string
  raw?: Record<string, unknown>
}

export interface LabelEvent {
  id: string
  designId?: string
  idx?: number
  event: string
  data: Record<string, unknown>
  createdAt: string
}

export interface LabelImageItem {
  id: string
  jobId: string
  designId: string
  idx: number
  kind: 'white' | 'scene' | string
  sceneKey: string
  title: string
  prompt: string
  meta: SceneMeta
  status: LabelItemStatus | string
  assetId: string
  attempts: number
  qa: LabelQA | null
  usage?: LabelUsage | null
  error: string
  updatedAt: string
}

export interface LabelDesign {
  id: string
  jobId: string
  idx: number
  title: string
  spec: LabelDesignSpec
  prompt: string
  status: LabelItemStatus | string
  assetId: string
  masterAssetId: string
  selected: boolean
  attempts: number
  qa: LabelQA | null
  usage?: LabelUsage | null
  error: string
  updatedAt: string
  images: LabelImageItem[]
}

export interface LabelJob {
  id: string
  title: string
  topic: string
  promptExtra: string
  category: string
  categories: string[]
  language: string
  shape: string
  designCount: number
  sceneCount: number
  outputSize: string
  motifs: string[]
  scenePrompt: string
  applyScene: string
  fig3Spec: string
  fig4Spec: string
  sceneGuide?: Record<string, unknown>
  referenceAssetIds: string[]
  styleSummary: string
  stage: LabelStage | string
  status: string
  error: string
  designs: LabelDesign[]
  createdAt: string
  updatedAt: string
  running?: boolean
}

export interface LabelJobItem {
  id: string
  topic: string
  category: string
  designCount: number
  sceneCount: number
  stage: LabelStage | string
  status: string
  coverAssetId: string
  createdAt: string
  updatedAt: string
}

export interface LabelMotif {
  id: string
  name: string
}

export interface LabelMotifItem extends LabelMotif {
  builtin?: boolean
}

export interface LabelLimit {
  min: number
  max: number
  presets: number[]
}

export interface TemuIntegration {
  configured?: boolean
  reserved?: boolean
  mode?: string
  sellerCenterUrl?: string
  note?: string
}

export interface LabelCostPolicy {
  version: string
  imageSize: string
  imageRequestSize: string
  directRefImages: number
  refImageMaxSide: number
  refSheetMaxSide: number
  masterRefMaxSide: number
  qaMode: string
  qaSmartSceneIndexes: number[]
  qaSmartRoles?: string[]
  mandatoryFigImages?: boolean
  autoRetryOnQaFail: boolean
  concurrency: number
  reuseSceneGuide: boolean
  singleDesignSkipPlanner: boolean
  highlights: string[]
}

export interface LabelMeta {
  categories: { id: string; name: string }[]
  shapes: { id: string; name: string }[]
  languages: { id: string; name: string }[]
  outputSizes: { id: string; name: string }[]
  motifs: LabelMotif[]
  limits?: { designCount: LabelLimit; sceneCount: LabelLimit }
  integrations?: { temu?: TemuIntegration }
  costPolicy?: LabelCostPolicy
  defaults: {
    category: string; language: string; designCount: number; sceneCount: number; outputSize: string
    fig3Spec?: string; fig4Spec?: string
  }
  promptExample: string
  bindings: { image: string; chat: string; vision: string }
}

export interface LabelRenderConfig {
  sceneCount: number
  scenePrompt: string
  applyScene: string
  fig3Spec: string
  fig4Spec: string
  resetExisting?: boolean
}

export interface LabelExportFolderResult {
  folderName: string
  dateCode: string
  count: number
  files: { name: string; base64: string }[]
}

export interface TemuPublishResult {
  ok: boolean
  configured: boolean
  reserved?: boolean
  message?: string
  sellerCenterUrl?: string
  statusCode?: number
  response?: unknown
}

export interface LabelDraft {
  topic: string
  promptExtra: string
  category: string
  categories: string[]
  language: string
  designCount: number
  sceneCount: number
  outputSize: string
  motifs: string[]
  shape: 'round' | 'square'
  referenceAssetIds: string[]
}

export const FALLBACK_META: LabelMeta = {
  categories: [
    { id: 'spice', name: '香料 / 调味料' },
    { id: 'coffee_tea', name: '咖啡 / 茶饮' },
    { id: 'bakery', name: '烘焙 / 甜点' },
    { id: 'skincare', name: '护肤 / 美妆' },
    { id: 'candle', name: '香薰 / 蜡烛' },
    { id: 'stationery', name: '文具 / 手账' },
    { id: 'gift', name: '手工 / 礼品' },
    { id: 'other', name: '其它 / 通用' },
  ],
  shapes: [{ id: 'round', name: '圆形' }, { id: 'square', name: '方形' }],
  languages: [
    { id: 'en', name: 'English' },
    { id: 'zh', name: '中文' },
    { id: 'bilingual', name: '英文 + 中文' },
  ],
  outputSizes: [
    { id: '800x800', name: '800 × 800（1:1 · 全局固定）' },
  ],
  motifs: [
    { id: 'ornament', name: '欧式花纹' },
    { id: 'scepter', name: '权杖' },
    { id: 'bird', name: '飞鸟' },
    { id: 'crown', name: '皇冠' },
    { id: 'laurel', name: '月桂叶' },
    { id: 'shield', name: '盾徽' },
    { id: 'vine', name: '藤蔓' },
    { id: 'star', name: '星芒' },
    { id: 'sun', name: '太阳纹' },
    { id: 'feather', name: '羽饰' },
  ],
  limits: {
    designCount: { min: 1, max: 100, presets: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
    sceneCount: { min: 1, max: 30, presets: [3, 4, 5, 6, 7, 8, 9, 10] },
  },
  integrations: { temu: { configured: false, reserved: true, sellerCenterUrl: 'https://seller.temu.com/' } },
  costPolicy: {
    version: 'v1', imageSize: '800x800', imageRequestSize: '1024x1024', directRefImages: 1, refImageMaxSide: 512,
    refSheetMaxSide: 640, masterRefMaxSide: 512, qaMode: 'smart', qaSmartSceneIndexes: [3, 4], qaSmartRoles: ['fig3', 'fig4'], mandatoryFigImages: true,
    autoRetryOnQaFail: false, concurrency: 3, reuseSceneGuide: true, singleDesignSkipPlanner: true,
    highlights: [
      '800×800 成品统一（上游按 1024×1024 请求满足最小面积，本地压回 800×800）',
      '主参考仅直传 1 张 512px；多参考图拼版做一次风格分析并缓存',
      '母版参考每款编码一次复用全部场景，输入 512px 省图像 token',
      '智能质检：常规场景本地校验免 VLM，仅图3 / 图4 文字标注启用 VLM',
      '质检不自动重绘，避免算力翻倍',
    ],
  },
  defaults: {
    category: 'spice', language: 'en', designCount: 1, sceneCount: 5, outputSize: '800x800',
    fig3Spec: '48 Pcs ；1.8inch 4.5cm', fig4Spec: '96 Pcs ；1.8inch 4.5cm',
  },
  promptExample: '参考图再生成 10 张香料主题圆形贴纸，创意设计，符合西式审美，注意跟前面生成的区分开避免同质化，增加主体相关元素画面',
  bindings: { image: '', chat: '', vision: '' },
}

export function qaFailed(qa: LabelQA | null | undefined): boolean {
  if (!qa) return false
  const v = qa.pass ?? qa.pass_
  if (v === false) return true
  return !!(qa.issues && qa.issues.length > 0)
}

export function labelStageText(stage: string, status?: string): string {
  if (status === 'cancelled') return '已取消'
  if (stage === 'designing') return '生成设计稿中'
  if (stage === 'review') return '待选稿'
  if (stage === 'rendering') return '生成套图中'
  if (stage === 'completed') return status === 'failed' ? '部分失败' : '已完成'
  if (stage === 'failed') return '失败'
  return stage
}

export function formatTime(iso: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
