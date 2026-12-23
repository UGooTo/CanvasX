/** 标贴套图 · 阶段 3：套图生成进度（白底本地合成 + 场景图并行 + 质检）。 */
import ActivityFeed from './ActivityFeed'
import LabelImage from './LabelImage'
import { sumUsageText } from './UsageBadge'
import type { LabelEvent, LabelJob } from './types'

interface Props {
  job: LabelJob
  cancelling: boolean
  events: LabelEvent[]
  onBack: () => void
  onCancel: () => void
}

const STATUS_TEXT: Record<string, string> = {
  pending: '排队中',
  generating: '生成中…',
  qa: '质检中…',
  ok: '已完成',
  failed: '失败',
}

export default function RenderStage({ job, cancelling, events, onBack, onCancel }: Props) {
  const groups = [...job.designs]
    .filter(d => d.selected || d.images.length > 0)
    .sort((a, b) => a.idx - b.idx)
  const allImages = groups.flatMap(d => d.images)
  const done = allImages.filter(i => i.status === 'ok').length
  const failed = allImages.filter(i => i.status === 'failed').length
  const active = allImages.filter(i => i.status === 'generating' || i.status === 'qa' || i.status === 'pending').length
  const target = Math.max(groups.length, 1) * (1 + (job.sceneCount || 5))
  const percent = Math.min(100, Math.round(((done + failed) / target) * 100))
  const selectedCount = groups.length
  const usageTotalText = sumUsageText([
    ...job.designs.map(d => d.usage),
    ...allImages.map(i => i.usage),
  ])

  return (
    <>
      <div className="lb-card lb-design-head">
        <div>
          <div className="lb-card-title" style={{ marginBottom: 4 }}>
            <span className="lb-spinner lb-spinner-sm" /> 正在生成电商套图
          </div>
          <div className="muted small">
            {selectedCount} 款 × （1 白底主图 + {job.sceneCount} 场景图） · 白底本地合成，场景 AI 贴标 + 质检
          </div>
        </div>
        <div className="lb-gen-stats">
          <span>已完成 <b>{done}</b>/{target}</span>
          {active > 0 && <span>进行中 <b>{active}</b></span>}
          {failed > 0 && <span className="lb-err-text">失败 <b>{failed}</b></span>}
          {usageTotalText && <span className="lb-usage-total" title="含设计图与已生成套图的实际调用用量">{usageTotalText}</span>}
          <button
            type="button"
            className="btn"
            disabled={cancelling}
            onClick={() => {
              if (window.confirm('返回上一步将取消当前套图生成（已完成的图片会保留，可在下一步修改场景设置后重新生成），继续？')) onBack()
            }}
          >← 上一步</button>
          <button type="button" className="btn" disabled={cancelling} onClick={onCancel}>
            {cancelling ? '正在取消…' : '取消生成'}
          </button>
        </div>
      </div>

      <div className="lb-card" style={{ padding: '14px 16px' }}>
        <div className="progress" style={{ margin: 0 }}><i style={{ width: `${percent}%` }} /></div>
        <div className="muted small" style={{ marginTop: 8 }}>
          白底主图本地合成（不改标贴文字），随后并行生成场景贴图；单张失败不阻塞其他图，可在结果页单独重试。
        </div>
        {(job.scenePrompt || job.applyScene) && (
          <div className="lb-scene-running">
            {job.scenePrompt && <span><b>场景</b> {job.scenePrompt}</span>}
            {job.applyScene && <span><b>应用载体</b> {job.applyScene}</span>}
            <span className="muted small">已由对话模型后台理解后按需求生图</span>
          </div>
        )}
        <ActivityFeed events={events} job={job} mode="render" />
      </div>

      {groups.length === 0 ? (
        <div className="lb-card lb-center">
          <div className="lb-spinner" />
          <div className="muted small">正在准备套图任务，后台会先理解场景与载体需求，请稍候…</div>
        </div>
      ) : (
        groups.map(d => (
          <div key={d.id} className="lb-card lb-render-group">
            <div className="lb-render-group-head">
              <div>
                <b>#{d.idx + 1} · {d.title}</b>
                <span className="muted small" style={{ marginLeft: 8 }}>
                  {(d.spec?.subject_elements || []).join(' · ')}
                </span>
              </div>
              <span className="muted small">
                已完成 {d.images.filter(i => i.status === 'ok').length}/{d.images.length || (1 + job.sceneCount)} 张
              </span>
            </div>
            <div className="lb-result-grid">
              {(d.images.length ? d.images : []).map(im => {
                const ok = im.status === 'ok' && im.assetId
                return (
                  <div key={im.id} className="lb-shot-card">
                    <div className="lb-shot-wrap square">
                      {ok ? (
                        <LabelImage assetId={im.assetId} alt={im.title} />
                      ) : (
                        <div className="lb-img-ph">
                          {(im.status === 'generating' || im.status === 'qa' || im.status === 'pending') && (
                            <span className="lb-spinner lb-spinner-sm" />
                          )}
                          <span>{STATUS_TEXT[im.status] || im.status}</span>
                        </div>
                      )}
                      <span className={`lb-shot-badge ${im.kind === 'white' ? 'white' : ''}`}>
                        {im.kind === 'white' ? '白底主图' : im.title}
                      </span>
                    </div>
                  </div>
                )
              })}
              {d.images.length === 0 && (
                <div className="lb-shot-card">
                  <div className="lb-shot-wrap square">
                    <div className="lb-img-ph">
                      <span className="lb-spinner lb-spinner-sm" />
                      <span>规划场景中…</span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        ))
      )}
    </>
  )
}
