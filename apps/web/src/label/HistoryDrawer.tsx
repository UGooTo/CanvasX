/** 标贴套图 · 历史任务抽屉（恢复 / 删除）。 */
import { useCallback, useEffect, useState } from 'react'
import type { MouseEvent } from 'react'
import { errText, labelApi } from './api'
import LabelImage from './LabelImage'
import { formatTime, labelStageText } from './types'
import type { LabelJobItem, LabelMeta } from './types'

interface Props {
  open: boolean
  currentId: string
  meta: LabelMeta
  onClose: () => void
  onOpen: (id: string) => Promise<void>
  onNew: () => void
  onDeleted: (id: string) => void
}

export default function HistoryDrawer({ open, currentId, meta, onClose, onOpen, onNew, onDeleted }: Props) {
  const [items, setItems] = useState<LabelJobItem[]>([])
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [openingId, setOpeningId] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const r = await labelApi.listJobs(50, 0)
      setItems(r.items || [])
    } catch (e) {
      setErr(errText(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  const openItem = async (id: string) => {
    if (openingId) return
    setOpeningId(id)
    setErr('')
    try {
      await onOpen(id)
    } catch (e) {
      setErr(errText(e))
    } finally {
      setOpeningId('')
    }
  }

  const delItem = async (e: MouseEvent, it: LabelJobItem) => {
    e.stopPropagation()
    if (!window.confirm(`删除任务「${it.topic.slice(0, 18)}」？资产库中的图片不会删除。`)) return
    setErr('')
    try {
      await labelApi.deleteJob(it.id)
      setItems(list => list.filter(x => x.id !== it.id))
      onDeleted(it.id)
    } catch (er) {
      setErr(errText(er))
    }
  }

  if (!open) return null
  const catName = (id: string) => meta.categories.find(c => c.id === id)?.name || id

  return (
    <div className="lb-drawer-mask" onClick={onClose}>
      <aside className="lb-drawer" onClick={e => e.stopPropagation()}>
        <div className="lb-drawer-head">
          <div>
            <div className="lb-card-title" style={{ marginBottom: 2 }}>历史任务</div>
            <div className="muted small">共 {items.length} 条 · 点击恢复</div>
          </div>
          <div className="lb-actions">
            <button type="button" className="btn" onClick={onNew}>＋ 新建</button>
            <button type="button" className="lb-icon-btn" onClick={onClose}>×</button>
          </div>
        </div>

        <div className="lb-drawer-body">
          {err && <div className="lb-alert err">{err}</div>}
          {loading ? (
            <div className="lb-center" style={{ padding: 24 }}>
              <div className="lb-spinner" />
              <span className="muted small">加载中…</span>
            </div>
          ) : items.length === 0 ? (
            <div className="lb-empty-mini">
              <div className="muted small">还没有贴纸图定制任务，点击「新建」开始第一组。</div>
            </div>
          ) : (
            items.map(it => {
              const st = labelStageText(it.stage, it.status)
              const cls = it.status === 'cancelled' ? 'err'
                : it.stage === 'completed' ? 'ok'
                  : it.stage === 'failed' ? 'err'
                    : it.stage === 'designing' || it.stage === 'rendering' ? 'busy' : ''
              return (
                <div
                  key={it.id}
                  role="button"
                  tabIndex={0}
                  className={`lb-hist ${currentId === it.id ? 'on' : ''}`}
                  onClick={() => void openItem(it.id)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void openItem(it.id) } }}
                >
                  <div className="lb-hist-cover">
                    {it.coverAssetId
                      ? <LabelImage assetId={it.coverAssetId} alt={it.topic} loadingText="" />
                      : <span>无图</span>}
                  </div>
                  <div className="lb-hist-main">
                    <div className="lb-hist-topic">{it.topic}</div>
                    <div className="lb-hist-meta">
                      <span className={`lb-hist-stage ${cls}`}>{st}</span>
                      <span>{it.designCount} 款 × {it.sceneCount} 场景</span>
                      <span>{catName(it.category)}</span>
                    </div>
                    <div className="lb-hist-meta">
                      <span>{formatTime(it.updatedAt)}</span>
                      {openingId === it.id && <span>打开中…</span>}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="lb-icon-btn lb-hist-del"
                    title="删除任务"
                    onClick={e => void delItem(e, it)}
                  >✕</button>
                </div>
              )
            })
          )}
        </div>
      </aside>
    </div>
  )
}
