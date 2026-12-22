/** 红绿书 · 历史会话抽屉（恢复编辑 / 删除）。 */
import { useCallback, useEffect, useState } from 'react'
import type { MouseEvent } from 'react'
import { errText, redbookApi } from './api'
import AssetImage from './AssetImage'
import { formatTime, stageText } from './types'
import type { RedbookMeta, RedbookSessionItem } from './types'

interface Props {
  open: boolean
  currentId: string
  meta: RedbookMeta | null
  onClose: () => void
  onOpen: (id: string) => Promise<void>
  onNew: () => void
  onDeleted: (id: string) => void
}

export default function HistoryDrawer({ open, currentId, meta, onClose, onOpen, onNew, onDeleted }: Props) {
  const [items, setItems] = useState<RedbookSessionItem[]>([])
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')
  const [openingId, setOpeningId] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setErr('')
    try {
      const r = await redbookApi.listSessions(50, 0)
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

  const delItem = async (e: MouseEvent, item: RedbookSessionItem) => {
    e.stopPropagation()
    if (!window.confirm(`删除会话「${item.topic.slice(0, 18)}」？画布中的图片不受影响。`)) return
    setErr('')
    try {
      await redbookApi.deleteSession(item.id)
      setItems(list => list.filter(x => x.id !== item.id))
      onDeleted(item.id)
    } catch (er) {
      setErr(errText(er))
    }
  }

  if (!open) return null

  const styleName = (id: string) => meta?.styles.find(s => s.id === id)?.name || id

  return (
    <div className="rb-drawer-mask" onClick={onClose}>
      <aside className="rb-drawer" onClick={e => e.stopPropagation()}>
        <div className="rb-drawer-head">
          <div>
            <div className="rb-card-title" style={{ marginBottom: 2 }}>历史会话</div>
            <div className="muted small">共 {items.length} 条 · 点击恢复编辑</div>
          </div>
          <div className="rb-actions">
            <button type="button" className="btn" onClick={onNew}>＋ 新建</button>
            <button type="button" className="rb-icon-btn" onClick={onClose}>×</button>
          </div>
        </div>

        <div className="rb-drawer-body">
          {err && <div className="rb-alert err">{err}</div>}
          {loading ? (
            <div className="rb-center" style={{ padding: 24 }}>
              <div className="rb-spinner" />
              <span className="muted small">加载中…</span>
            </div>
          ) : items.length === 0 ? (
            <div className="rb-empty-mini">
              <div className="muted small">还没有历史会话，点击「新建」开始第一篇红绿书。</div>
            </div>
          ) : (
            items.map(it => {
              const stage = stageText(it.stage, it.status)
              const stageCls = it.stage === 'result' ? 'ok'
                : it.stage === 'failed' || it.status === 'failed' ? 'err'
                  : it.stage === 'planning' || it.stage === 'generating' ? 'busy' : ''
              return (
                <div
                  key={it.id}
                  role="button"
                  tabIndex={0}
                  className={`rb-hist ${currentId === it.id ? 'on' : ''}`}
                  onClick={() => void openItem(it.id)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void openItem(it.id) } }}
                >
                  <div className="rb-hist-cover">
                    {it.coverAssetId
                      ? <AssetImage assetId={it.coverAssetId} alt={it.topic} loadingText="" />
                      : <span>无封面</span>}
                  </div>
                  <div className="rb-hist-main">
                    <div className="rb-hist-topic">{it.topic}</div>
                    <div className="rb-hist-meta">
                      <span className={`rb-hist-stage ${stageCls}`}>{stage}</span>
                      <span>{it.pageCount} 页</span>
                      <span>{styleName(it.stylePreset)}</span>
                    </div>
                    <div className="rb-hist-meta">
                      <span>{formatTime(it.updatedAt)}</span>
                      {openingId === it.id && <span>打开中…</span>}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="rb-icon-btn rb-hist-del"
                    title="删除会话"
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
