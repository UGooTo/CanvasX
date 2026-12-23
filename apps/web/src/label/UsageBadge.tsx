/** 贴纸图定制 · 单次 / 累计算力消耗展示（以平台返回 usage 为准）。 */
import type { LabelUsage } from './types'

export function formatUsageNumber(n: number): string {
  if (!Number.isFinite(n)) return '0'
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

function primaryValue(u: LabelUsage): { value: number; unit: string } | null {
  if (u.platformCost != null && Number.isFinite(Number(u.platformCost))) {
    return { value: Number(u.platformCost), unit: 'credits' }
  }
  if (Number(u.tokens || 0) > 0) return { value: Number(u.tokens), unit: 'tokens' }
  if (Number(u.cost || 0) > 0) return { value: Number(u.cost), unit: 'credits' }
  const disp = Number(u.display || 0)
  if (disp > 0) return { value: disp, unit: u.unit || 'count' }
  const calls = Number(u.calls || 0) || Number(u.images || 0)
  if (calls > 0) return { value: calls, unit: 'count' }
  return null
}

export function usageText(u?: LabelUsage | null, prefix = '已消耗'): string {
  if (!u) return ''
  const p = primaryValue(u)
  if (!p) return ''
  if (p.unit === 'tokens') return `${prefix} ✧ ${formatUsageNumber(p.value)} tokens`
  if (p.unit === 'count') return `${prefix} ✧ ${formatUsageNumber(p.value)} 次`
  return `${prefix} ✧ ${formatUsageNumber(p.value)}`
}

export function usageTitle(u?: LabelUsage | null): string {
  if (!u) return ''
  const parts: string[] = []
  if (u.model) parts.push(`模型：${u.model}`)
  if (u.calls) parts.push(`调用：${u.calls} 次`)
  if (u.tokens) parts.push(`tokens：${u.promptTokens || 0} + ${u.completionTokens || 0} = ${u.tokens}`)
  if (u.platformCost != null) parts.push(`平台计费输出：${u.platformCost}`)
  else if (u.cost) parts.push(`积分：${u.cost}`)
  return parts.join(' · ') || '算力消耗'
}

export function sumUsageText(list: Array<LabelUsage | null | undefined>, prefix = '本任务已累计消耗'): string {
  let total = 0
  let unit = ''
  for (const u of list) {
    if (!u) continue
    const p = primaryValue(u)
    if (!p) continue
    total += p.value
    if (!unit) unit = p.unit
  }
  if (total <= 0) return ''
  if (unit === 'tokens') return `${prefix} ✧ ${formatUsageNumber(total)} tokens`
  if (unit === 'count') return `${prefix} ✧ ${formatUsageNumber(total)} 次`
  return `${prefix} ✧ ${formatUsageNumber(total)}`
}

export default function UsageBadge({ usage, local, prefix = '已消耗' }: {
  usage?: LabelUsage | null
  local?: boolean
  prefix?: string
}) {
  if (local) return <span className="lb-usage-badge local">本地合成 · 不耗算力</span>
  const text = usageText(usage, prefix)
  if (!text) return null
  return <span className="lb-usage-badge" title={usageTitle(usage)}>{text}</span>
}
