/** 贴纸图定制 · 生成过程直播（阶段步骤 + 实时事件流，避免界面像卡死）。 */
import type { LabelEvent, LabelJob } from './types'

interface Props {
  events: LabelEvent[]
  job: LabelJob
  mode: 'design' | 'render'
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function eventTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function eventText(e: LabelEvent, job: LabelJob): string {
  const d = (e.data || {}) as Record<string, unknown>
  const idx = Number(d.idx ?? -1)
  const title = String(d.title || '')
  switch (e.event) {
    case 'job_created': return '任务已创建，准备开始'
    case 'job_revised': return '已按新输入重新开始任务'
    case 'job_start': return '开始处理任务'
    case 'reference_analyzing': return Number(d.refs || 0) > 0 ? '正在分析参考图风格…' : '正在准备主题风格…'
    case 'style_ready': return '参考图 / 主题风格分析完成'
    case 'variants_planning': return `正在规划 ${d.count ?? job.designCount} 张差异化标准设计图…`
    case 'designs_planned': return `已规划 ${d.count ?? ''} 张设计图，开始并行生图`
    case 'design_start': return `正在生成第 ${idx + 1} 张标准贴纸图${title ? `：${title}` : ''}`
    case 'design_done': return `第 ${idx + 1} 张标准贴纸图已完成`
    case 'design_failed': return `第 ${idx + 1} 张标准设计图失败${d.error ? `：${String(d.error).slice(0, 40)}` : ''}`
    case 'design_regen_start': return '正在重绘标准设计图…'
    case 'design_regen_done': return d.ok ? '标准设计图重绘完成' : '标准设计图重绘失败'
    case 'render_start': return `开始生成场景套图（每款 ${d.sceneCount ?? job.sceneCount} 张场景）`
    case 'render_config': return `场景配置：每款 ${d.sceneCount ?? job.sceneCount} 张场景图`
    case 'scene_understanding': return '正在后台理解场景提示词与应用载体…'
    case 'scene_guide_ready': return '场景与载体需求理解完成，开始规划场景'
    case 'scenes_planning': return '正在规划场景与载体搭配…'
    case 'scenes_planned': return `场景规划完成（${d.count ?? ''} 张）`
    case 'image_start': return d.kind === 'white' ? '正在合成模糊背景主图（本地）' : `正在生成场景图：${title || '场景图'}`
    case 'image_done': return d.kind === 'white' ? '模糊背景主图合成完成' : `场景图已完成：${title || '场景图'}`
    case 'image_failed': return `生成失败${title ? `：${title}` : ''}`
    case 'image_regen_start': return '正在重绘单张图片…'
    case 'render_done': return `套图生成完成（成功 ${d.ok ?? 0} 张）`
    case 'job_cancelled': return '任务已取消'
    case 'job_recovered': return '已从中断中恢复任务'
    case 'render_plan_failed': return '场景规划失败，稍后可在结果页重试'
    default: return e.event
  }
}

export default function ActivityFeed({ events, job, mode }: Props) {
  const names = new Set(events.map(e => e.event))
  const designs = job.designs || []
  const total = job.designCount || designs.length || 0
  const okDesigns = designs.filter(d => d.status === 'ok').length
  const doneDesigns = designs.filter(d => d.status === 'ok' || d.status === 'failed').length

  const groups = designs.filter(d => d.selected || (d.images || []).length > 0)
  const allImages = groups.flatMap(d => d.images || [])
  const whiteDone = allImages.filter(i => i.kind === 'white' && i.status === 'ok').length
  const sceneDone = allImages.filter(i => i.kind === 'scene' && i.status === 'ok').length
  const sceneTarget = Math.max(groups.length, 1) * (job.sceneCount || 5)
  const hasSceneReq = !!(job.scenePrompt || '').trim() || !!(job.applyScene || '').trim()

  const designSteps = [
    {
      label: '分析参考图 / 主题风格',
      done: names.has('style_ready') || okDesigns > 0 || doneDesigns > 0,
      active: !names.has('style_ready') && doneDesigns === 0,
    },
    {
      label: `规划 ${job.designCount} 张差异化设计图`,
      done: names.has('designs_planned'),
      active: names.has('style_ready') && !names.has('designs_planned'),
    },
    {
      label: `生成标准贴纸图（${okDesigns}/${total || job.designCount}）`,
      done: total > 0 && doneDesigns >= total,
      active: names.has('designs_planned') || (designs.length > 0 && doneDesigns < total),
    },
  ]
  const renderSteps = [
    ...(hasSceneReq ? [{
      label: '后台理解场景提示词与应用载体（静默）',
      done: names.has('scene_guide_ready') || names.has('scenes_planning') || names.has('scenes_planned'),
      active: !names.has('scene_guide_ready') && !names.has('scenes_planning') && !names.has('scenes_planned'),
    }] : []),
    {
      label: '规划每款场景与载体搭配',
      done: names.has('scenes_planned') || allImages.length > 0,
      active: names.has('scenes_planning') && !names.has('scenes_planned'),
    },
    {
      label: `合成模糊背景主图（${whiteDone}/${Math.max(groups.length, 1)}）`,
      done: whiteDone >= Math.max(groups.length, 1),
      active: names.has('scenes_planned') && whiteDone < Math.max(groups.length, 1),
    },
    {
      label: `生成场景贴图（${sceneDone}/${sceneTarget}）`,
      done: sceneDone >= sceneTarget && sceneTarget > 0,
      active: whiteDone > 0 && sceneDone < sceneTarget,
    },
  ]
  const steps = mode === 'design' ? designSteps : renderSteps
  const recent = events.slice(-6)
  const runningText = mode === 'design' ? 'AI 正在设计标准贴纸图' : 'AI 正在生成场景套图'

  return (
    <div className="lb-activity">
      <div className="lb-activity-head">
        <span className="lb-live-dot" aria-hidden="true" />
        <b>{runningText}</b>
        <span className="lb-activity-sub">过程实时更新，请稍候…</span>
      </div>
      <div className="lb-activity-steps">
        {steps.map((st, i) => (
          <div key={i} className={`lb-activity-step ${st.done ? 'done' : ''} ${st.active ? 'active' : ''}`}>
            <span className="lb-activity-step-no">{st.done ? '✓' : i + 1}</span>
            <span>{st.label}</span>
            {st.active && <span className="lb-dots" aria-hidden="true"><i /><i /><i /></span>}
          </div>
        ))}
      </div>
      <div className="lb-activity-feed" aria-live="polite">
        {recent.length === 0 ? (
          <div className="lb-activity-line active">
            <span className="lb-activity-time">--:--:--</span>
            <span>任务已提交，正在连接模型…</span>
            <span className="lb-dots" aria-hidden="true"><i /><i /><i /></span>
          </div>
        ) : recent.map((e, i) => (
          <div key={e.id || i} className={`lb-activity-line ${i === recent.length - 1 ? 'active' : ''}`}>
            <span className="lb-activity-time">{eventTime(e.createdAt)}</span>
            <span>{eventText(e, job)}</span>
            {i === recent.length - 1 && <span className="lb-dots" aria-hidden="true"><i /><i /><i /></span>}
          </div>
        ))}
      </div>
    </div>
  )
}
