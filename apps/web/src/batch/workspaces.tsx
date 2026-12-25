/** 批量任务台 · 工作区注册表（工作区标签栏与对话「＋ → 添加批量任务」共用，新增模块只改这里）。 */
import type { ReactElement } from 'react'

export interface BatchWorkspace {
  id: string
  label: string
  desc: string
  /** 对话自动批量：后端 `/api/chat/batch/modules` 支持时可用 */
  Icon: (props: { size?: number }) => ReactElement
}

export function IconGrid({ size = 19 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="7.5" height="7.5" rx="2" />
      <rect x="13.5" y="3" width="7.5" height="7.5" rx="2" />
      <rect x="3" y="13.5" width="7.5" height="7.5" rx="2" />
      <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" />
    </svg>
  )
}

export function IconSticker({ size = 19 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.5 12a8.5 8.5 0 1 1-8.5-8.5 8.5 8.5 0 0 1 8.5 8.5Z" />
      <path d="M20.5 12h-4.2a4.3 4.3 0 0 1-4.3-4.3V3.5" />
    </svg>
  )
}

/** 工作区（二级导航）配置：后续新增功能只需在此数组追加一项 */
export const BATCH_WORKSPACES: BatchWorkspace[] = [
  { id: 'general', label: '电商批量图', desc: '平台规格 × SKU 批量出图', Icon: IconGrid },
  { id: 'label', label: '贴纸图定制', desc: '设计稿变体 → 主图 + 规格标注 + 场景套图', Icon: IconSticker },
]
