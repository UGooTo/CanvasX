import { useCallback, useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { api, shell } from '../api/client'
import CanvasWorkspace from '../canvas/CanvasWorkspace'
import ErrorBoundary from '../ui/ErrorBoundary'
import { loadRegistry, pluginTemplates } from '../plugins/registry'
import { templateToGraph } from '../canvas/graph'

type CanvasMeta = {
  id: string; title: string; groupId: string | null
  createdAt: number; updatedAt: number; cardCount: number; bytes: number
  deletedAt?: number; cover?: string; owner?: string
}
type Group = { id: string; name: string; order: number }

function rel(ts: number) {
  const d = Date.now() - ts
  const m = Math.floor(d / 60000)
  if (m < 1) return '刚刚'
  if (m < 60) return `${m} 分钟前`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时前`
  return `${Math.floor(h / 24)} 天前`
}

/** 体积格式化：一位小数 MB，小于 1MB 显示 KB */
function fmtBytes(b: number) {
  if (!b) return '0 KB'
  if (b < 1024) return `${b} B`
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`
  return `${(b / 1024 / 1024).toFixed(1)} MB`
}

export default function CanvasListPage() {
  const [canvases, setCanvases] = useState<CanvasMeta[]>([])
  const [groups, setGroups] = useState<Group[]>([])
  const [filter, setFilter] = useState<string>('all') // all | groupId
  const [ownerFilter, setOwnerFilter] = useState<'all' | 'mine' | 'shared'>('all')
  const [sort, setSort] = useState<'updated' | 'name'>('updated')
  const [open, setOpen] = useState<CanvasMeta | null>(null)
  const [busy, setBusy] = useState(false)
  const [showTrash, setShowTrash] = useState(false)
  const [trash, setTrash] = useState<CanvasMeta[]>([])
  const [trashMulti, setTrashMulti] = useState(false)
  const [trashSel, setTrashSel] = useState<string[]>([])
  const importRef = useRef<HTMLInputElement>(null)
  const [templates, setTemplates] = useState<ReturnType<typeof pluginTemplates>>([])

  const load = useCallback(async () => {
    const r = await api.get<{ canvases: CanvasMeta[]; groups: Group[] }>(`/canvases?sort=${sort}`)
    setCanvases(r.canvases); setGroups(r.groups)
  }, [sort])
  useEffect(() => { void load() }, [load])

  /* 插件模板（P2）：加载 enabled 插件模板，供「从模板新建」铺画布 */
  useEffect(() => {
    let alive = true
    loadRegistry().then(() => { if (alive) setTemplates(pluginTemplates()) }).catch(() => { if (alive) setTemplates([]) })
    return () => { alive = false }
  }, [])

  /* 从插件模板新建画布：模板 → nodes/edges → /canvases/import */
  const createFromTemplate = async (tplId: string) => {
    const t = templates.find(x => x.id === tplId)
    if (!t) return
    setBusy(true)
    try {
      const { nodes, edges } = templateToGraph(t)
      const c = await api.post<CanvasMeta>('/canvases/import', {
        title: t.title || '插件模板', nodes, edges, viewport: { x: 0, y: 0, scale: 1 },
      })
      await load()
      setOpen(c)
    } catch (e) {
      window.alert(`模板铺画布失败：${(e as Error).message || e}`)
    } finally { setBusy(false) }
  }

  const loadTrash = useCallback(async () => {
    const r = await api.get<{ canvases: CanvasMeta[] }>('/canvases/trash')
    setTrash(r.canvases)
  }, [])

  const create = async () => {
    setBusy(true)
    try {
      const c = await api.post<CanvasMeta>('/canvases', { title: '未命名画布' })
      await load()
      setOpen(c)
    } finally { setBusy(false) }
  }

  const createGroup = async () => {
    const name = window.prompt('分组名称')
    if (!name?.trim()) return
    await api.post('/canvas-groups', { name })
    await load()
  }

  const delGroup = async (id: string) => {
    if (!window.confirm('删除该分组？分组内的画布会变为「未分组」，不会被删除。')) return
    await api.del(`/canvas-groups/${id}`)
    await load()
  }

  const moveGroup = async (id: string, dir: -1 | 1) => {
    const ordered = [...groups].sort((a, b) => a.order - b.order)
    const i = ordered.findIndex(g => g.id === id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= ordered.length) return
    ;[ordered[i], ordered[j]] = [ordered[j], ordered[i]]
    await api.post('/canvas-groups/reorder', { ids: ordered.map(g => g.id) })
    await load()
  }

  const rename = async (c: CanvasMeta) => {
    const t = window.prompt('画布名称', c.title)
    if (!t?.trim()) return
    await api.post(`/canvases/${c.id}/rename`, { title: t })
    await load()
  }

  const move = async (c: CanvasMeta, groupId: string | null) => {
    await api.post(`/canvases/${c.id}/move`, { groupId })
    await load()
  }

  const remove = async (c: CanvasMeta) => {
    if (!window.confirm(`把「${c.title}」移入回收站？可在回收站恢复。`)) return
    await api.del(`/canvases/${c.id}`)
    await load(); await loadTrash()
  }

  const restore = async (c: CanvasMeta) => {
    await api.post(`/canvases/${c.id}/restore`, {})
    setTrashSel(prev => prev.filter(id => id !== c.id))
    await load(); await loadTrash()
  }

  const purge = async (c: CanvasMeta) => {
    if (!window.confirm(`彻底删除「${c.title}」？不可恢复。`)) return
    await api.post(`/canvases/${c.id}/purge`, {})
    setTrashSel(prev => prev.filter(id => id !== c.id))
    await loadTrash()
  }

  /** 回收站批量/全部清理：ids 缺省 = 全部清理；仅作用于已删除画布。 */
  const purgeTrashBatch = async (ids?: string[]) => {
    const targets = ids ? trash.filter(c => ids.includes(c.id)) : trash
    if (!targets.length) return
    const label = ids ? `所选 ${targets.length} 个画布` : `回收站全部 ${targets.length} 个画布`
    if (!window.confirm(`彻底清理${label}？将同时移除画布文档与封面，不可恢复。`)) return
    await api.post('/canvases/trash/clear', ids ? { ids: targets.map(c => c.id) } : {})
    setTrashSel([])
    await loadTrash()
    await load()
  }

  const toggleTrashSel = (id: string) => {
    setTrashSel(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]))
  }

  const exportJson = async (c: CanvasMeta) => {
    const d = await api.get<{ viewport?: unknown; nodes: unknown[]; edges: unknown[] }>(`/canvas/${c.id}`)
    const doc = {
      format: 'canvasx-canvas/v1', title: c.title,
      viewport: d.viewport || { x: 0, y: 0, scale: 1 },
      nodes: d.nodes || [], edges: d.edges || [], exportedAt: Date.now(),
    }
    const json = JSON.stringify(doc, null, 2)
    const b64 = btoa(unescape(encodeURIComponent(json)))
    const path = await invoke<string>('cx_export_file', { name: `${c.title || 'canvasx'}.canvasx.json`, contentBase64: b64 })
    window.alert(`已导出到：${path}`)
  }

  const importCanvas = async (f: File) => {
    let doc: { format?: string; title?: string; nodes?: unknown[]; edges?: unknown[]; viewport?: unknown }
    try { doc = JSON.parse(await f.text()) } catch { window.alert('不是合法的 JSON 文件'); return }
    if (doc.format !== 'canvasx-canvas/v1' && !Array.isArray(doc.nodes)) { window.alert('格式不支持：请导入由本应用导出的 .canvasx.json 文件'); return }
    await api.post('/canvases/import', {
      title: doc.title || f.name.replace(/\.json$/i, ''), nodes: doc.nodes || [], edges: doc.edges || [], viewport: doc.viewport || {},
    })
    await load()
  }

  const visible = (filter === 'all' ? canvases : canvases.filter(c => c.groupId === filter))
    .filter(c => ownerFilter === 'all' ? true : (c.owner || 'mine') === ownerFilter)

  if (showTrash) {
    const allSelected = trash.length > 0 && trashSel.length === trash.length
    return (
      <div className="canvas-list">
        <div className="assets-head">
          <div><div className="eyebrow">WORKSPACE</div><h1 className="big">回收站</h1>
            <div className="muted small">已删除的画布可在此恢复、多选彻底清理或全部清理（不可恢复）。</div></div>
          <div className="trash-bar">
            <button className="btn" onClick={() => { setShowTrash(false); setTrashMulti(false); setTrashSel([]) }}>返回画布</button>
            <button
              className={`btn ${trashMulti ? 'btn-primary' : ''}`}
              onClick={() => { setTrashMulti(v => !v); setTrashSel([]) }}
            >{trashMulti ? '退出多选' : '多选'}</button>
            {trashMulti && (
              <>
                <button
                  className="btn"
                  disabled={!trash.length}
                  onClick={() => setTrashSel(allSelected ? [] : trash.map(c => c.id))}
                >{allSelected ? '取消全选' : '全选'}</button>
                <button
                  className="btn btn-danger"
                  disabled={!trashSel.length}
                  onClick={() => void purgeTrashBatch(trashSel)}
                >清理所选（{trashSel.length}）</button>
                <span className="trash-sel-count">已选 {trashSel.length}/{trash.length}</span>
              </>
            )}
            <button
              className="btn btn-danger"
              disabled={!trash.length}
              onClick={() => void purgeTrashBatch()}
            >全部清理</button>
          </div>
        </div>
        <div className="asset-grid">
          {trash.map(c => {
            const picked = trashSel.includes(c.id)
            return (
              <div
                className={`asset-card trash-card ${trashMulti ? 'selectable' : ''} ${picked ? 'selected' : ''}`}
                key={c.id}
                onClick={trashMulti ? () => toggleTrashSel(c.id) : undefined}
              >
                {trashMulti && (
                  <input
                    type="checkbox"
                    className="trash-check"
                    checked={picked}
                    aria-label={`选择 ${c.title}`}
                    onClick={e => e.stopPropagation()}
                    onChange={() => toggleTrashSel(c.id)}
                  />
                )}
                <div className="card-title">{c.title}</div>
                <div className="muted small">{c.cardCount} 个节点 · {rel(c.deletedAt || c.updatedAt)}</div>
                <div className="card-foot" onClick={e => e.stopPropagation()}>
                  <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void restore(c)}>恢复</button>
                  <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void purge(c)}>彻底删除</button>
                </div>
              </div>
            )
          })}
        </div>
        {!trash.length && <div className="muted small" style={{ padding: 40, textAlign: 'center' }}>回收站为空。</div>}
      </div>
    )
  }

  if (open) {
    return (
      <div className="canvas-editor-full">
        <ErrorBoundary><CanvasWorkspace
          docId={open.id} title={open.title}
          onBack={() => { setOpen(null); void load() }}
          onRename={t => { open.title = t; void api.post(`/canvases/${open.id}/rename`, { title: t }).catch(() => {}) }}
        /></ErrorBoundary>
      </div>
    )
  }

  return (
    <div className="canvas-list">
      <div className="assets-head">
        <div>
          <div className="eyebrow">WORKSPACE</div>
          <h1 className="big">全部画布</h1>
          <div className="muted small">管理画布，让生成成果归档在一个可检索空间。</div>
        </div>
        <div className="row tight">
          <button className="btn" onClick={() => void shell.open('https://github.com/UGooTo/CanvasX')}>帮助</button>
          <button className="btn" onClick={() => { setOwnerFilter('shared'); window.alert('云端画布尚未接入账本，接入后此处显示协作画布。') }}>☁ 云端画布</button>
          <button className="btn" onClick={() => { setShowTrash(false); void load() }}>{showTrash ? '返回画布' : '全部画布'}</button>
          <button className="btn" onClick={() => { setShowTrash(true); setTrashMulti(false); setTrashSel([]); void loadTrash() }}>回收站</button>
          <button className="btn" onClick={() => importRef.current?.click()}>导入画布</button>
          <input ref={importRef} type="file" accept=".json" style={{ display: 'none' }}
            onChange={e => { const f = e.target.files?.[0]; if (f) void importCanvas(f); e.target.value = '' }} />
          {templates.length > 0 && (
            <select className="select" style={{ padding: '6px 8px' }} value=""
              onChange={e => { const v = e.target.value; if (v) void createFromTemplate(v) }}>
              <option value="">▤ 从插件模板新建…</option>
              {templates.map(t => <option key={t.id} value={t.id}>{t.title || t.id}</option>)}
            </select>
          )}
          <button className="btn btn-primary" disabled={busy} onClick={() => void create()}>＋ 新建画布</button>
        </div>
      </div>

      <div className="group-row">
        <button className={`gchip ${filter === 'all' ? 'on' : ''}`} onClick={() => setFilter('all')}>全部画布</button>
        {groups.map(g => (
          <span className="gchip-wrap" key={g.id}>
            <button className={`gchip ${filter === g.id ? 'on' : ''}`} onClick={() => setFilter(g.id)}>{g.name}</button>
            <button className="gchip-mini" onClick={() => void moveGroup(g.id, -1)}>↑</button>
            <button className="gchip-mini" onClick={() => void moveGroup(g.id, 1)}>↓</button>
            <button className="gchip-mini" onClick={() => void delGroup(g.id)}>×</button>
          </span>
        ))}
        <button className="gchip add" onClick={() => void createGroup()}>＋ 新建分组</button>
        <span className="spacer" />
        <button className={`gchip ${ownerFilter === 'all' ? 'on' : ''}`} onClick={() => setOwnerFilter('all')}>全部归属</button>
        <button className={`gchip ${ownerFilter === 'mine' ? 'on' : ''}`} onClick={() => setOwnerFilter('mine')}>我的</button>
        <button className={`gchip ${ownerFilter === 'shared' ? 'on' : ''}`} onClick={() => setOwnerFilter('shared')}>协作</button>
        <span className="spacer" />
        <button className={`btn ${sort === 'updated' ? 'btn-primary' : ''}`} onClick={() => setSort('updated')}>按时间</button>
        <button className={`btn ${sort === 'name' ? 'btn-primary' : ''}`} onClick={() => setSort('name')}>按名称</button>
      </div>

      <div className="asset-grid">
        {visible.map(c => (
          <div className="asset-card canvas-card" key={c.id} onClick={() => setOpen(c)}>
            <div className="card-preview">
              {c.cover
                ? <img src={c.cover} alt="" className="card-cover" loading="lazy" />
                : <div className="card-preview-empty">◇</div>}
            </div>
            <div className="card-title">{c.title}</div>
            <div className="muted small">{c.cardCount} 个节点 · {fmtBytes(c.bytes)} · {rel(c.updatedAt)}</div>
            <div className="card-foot" onClick={e => e.stopPropagation()}>
              <select className="select" style={{ flex: 1, minWidth: 0, padding: '4px 8px', fontSize: 12 }} value={c.groupId || ''}
                onChange={e => void move(c, e.target.value || null)}>
                <option value="">未分组</option>
                {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
              </select>
            </div>
            <div className="card-actions" onClick={e => e.stopPropagation()}>
              <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void rename(c)}>重命名</button>
              <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void exportJson(c)}>导出</button>
              <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void remove(c)}>删除</button>
            </div>
          </div>
        ))}
      </div>

      {!visible.length && (
        <div style={{ textAlign: 'center', padding: 60 }} className="muted">
          <div style={{ fontSize: 40 }}>◇</div>
          <div style={{ margin: '12px 0' }}>还没有画布</div>
          <button className="btn btn-primary" onClick={() => void create()}>新建画布</button>
        </div>
      )}
    </div>
  )
}
