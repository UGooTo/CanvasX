/** 红绿书 · 阶段 3：生成中（封面优先 + 内容页并发进度）。 */
import AssetImage from './AssetImage'
import { PAGE_TYPE_LABEL } from './types'
import type { RedbookPageStatus, RedbookSession } from './types'

const STATUS_TEXT: Record<RedbookPageStatus, string> = {
  pending: '排队中',
  generating: '生成中…',
  qa: '质检中…',
  ok: '已完成',
  failed: '失败',
  skipped: '已跳过',
}

interface Props {
  session: RedbookSession
  cancelling: boolean
  onCancel: () => void
}

export default function GeneratingStage({ session, cancelling, onCancel }: Props) {
  const pages = [...session.pages].sort((a, b) => a.idx - b.idx)
  const total = pages.length || session.pageCount || 0
  const done = pages.filter(p => p.status === 'ok').length
  const failed = pages.filter(p => p.status === 'failed').length
  const active = pages.filter(p => p.status === 'generating' || p.status === 'qa').length
  const finished = done + failed
  const percent = total ? Math.round((finished / total) * 100) : 0
  const coverOk = pages[0]?.status === 'ok'

  return (
    <>
      <div className="rb-card rb-gen-head">
        <div>
          <div className="rb-card-title" style={{ marginBottom: 4 }}>
            <span className="rb-spinner rb-spinner-sm" /> 正在生成图文
          </div>
          <div className="muted small">{session.topic}</div>
        </div>
        <div className="rb-gen-stats">
          <span>已完成 <b>{done}</b>/{total}</span>
          {active > 0 && <span>进行中 <b>{active}</b></span>}
          {failed > 0 && <span className="rb-err-text">失败 <b>{failed}</b></span>}
          <button type="button" className="btn" disabled={cancelling} onClick={onCancel}>
            {cancelling ? '正在取消…' : '取消生成'}
          </button>
        </div>
      </div>

      <div className="rb-card rb-gen-progress">
        <div className="progress" style={{ margin: 0 }}>
          <i style={{ width: `${percent}%` }} />
        </div>
        <div className="muted small" style={{ marginTop: 8 }}>
          {coverOk
            ? '封面已完成，其余页面以封面为风格参考并行生成'
            : '先生成封面作为整组图的风格锚点，随后并行生成内容页'}
          {failed > 0 ? ' · 失败页不阻塞其他页，结束后可单独重试' : ''}
        </div>
      </div>

      <div className="rb-gen-grid">
        {pages.map(p => (
          <div key={p.idx} className="rb-img-card">
            <div className="rb-img-wrap">
              {p.status === 'ok' && p.assetId ? (
                <AssetImage assetId={p.assetId} alt={p.title || `第 ${p.idx + 1} 页`} />
              ) : (
                <div className="rb-img-ph">
                  {(p.status === 'generating' || p.status === 'qa' || p.status === 'pending') && (
                    <span className="rb-spinner rb-spinner-sm" />
                  )}
                  <span>
                    {STATUS_TEXT[p.status] || p.status}
                    {p.status === 'failed' && p.error ? `：${p.error}` : ''}
                  </span>
                </div>
              )}
              <span className={`rb-img-badge ${p.type}`}>{PAGE_TYPE_LABEL[p.type] || '内容'}</span>
              <span className={`rb-img-idx ${p.status}`}>P{p.idx + 1} · {STATUS_TEXT[p.status] || p.status}</span>
            </div>
            <div className="rb-img-meta">
              <div className="rb-img-title">{p.title || `第 ${p.idx + 1} 页`}</div>
              {p.subtitle && <div className="rb-img-sub">{p.subtitle}</div>}
            </div>
          </div>
        ))}
      </div>
    </>
  )
}
