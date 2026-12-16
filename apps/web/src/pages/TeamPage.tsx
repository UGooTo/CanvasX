import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from '../api/client'

/** 团队画布协作：与「创建项目组」共用后端 /canvas-groups 注册表（同一份数据，双向联动）。 */

type CanvasMeta = {
  id: string; title: string; groupId: string | null
  createdAt: number; updatedAt: number; cardCount: number; bytes: number
  deletedAt?: number; cover?: string; owner?: string
}
type Group = { id: string; name: string; order: number }
type GroupMode = 'all' | 'group' | 'perm'

const ROLE_KEY = 'canvasx.team.roles'
const ROLES = [
  { v: 'owner', l: '管理员', d: '可改名 / 删除项目组、管理组内画布' },
  { v: 'edit', l: '可编辑', d: '可查看并编辑组内画布' },
  { v: 'view', l: '只读', d: '仅查看，不能修改画布' },
] as const
type Role = typeof ROLES[number]['v']

function rel(ts: number) {
  const d = Date.now() - ts
  const m = Math.floor(d / 60000)
  if (m < 1) return '刚刚'
  if (m < 60) return `${m} 分钟前`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} 小时前`
  return `${Math.floor(h / 24)} 天前`
}

function loadRoles(): Record<string, Role> {
  try {
    const raw = JSON.parse(localStorage.getItem(ROLE_KEY) || '{}') as Record<string, Role>
    return raw && typeof raw === 'object' ? raw : {}
  } catch { return {} }
}

export default function TeamPage({ onCreateGroup, onGoCanvas }: {
  onCreateGroup: () => void; onGoCanvas: () => void
}) {
  const [groups, setGroups] = useState<Group[]>([])
  const [canvases, setCanvases] = useState<CanvasMeta[]>([])
  const [mode, setMode] = useState<GroupMode>('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [roles, setRoles] = useState<Record<string, Role>>(() => loadRoles())

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ canvases: CanvasMeta[]; groups: Group[] }>('/canvases?sort=updated')
      setGroups([...r.groups].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)))
      setCanvases(r.canvases || [])
    } catch (e) { setMsg(String((e as Error).message || e)) }
  }, [])
  useEffect(() => { void load() }, [load])

  const saveRole = (gid: string, role: Role) => {
    const next = { ...roles, [gid]: role }
    setRoles(next)
    localStorage.setItem(ROLE_KEY, JSON.stringify(next))
  }

  const ql = q.trim().toLowerCase()
  const hit = (s: string) => !ql || s.toLowerCase().includes(ql)

  /* 搜索命中：分组名命中 → 整组；画布名命中 → 整组（并保留组内全部画布，便于管理） */
  const visibleGroups = useMemo(() => groups.filter(g => {
    if (!ql) return true
    if (hit(g.name)) return true
    return canvases.some(c => c.groupId === g.id && hit(c.title))
  }), [groups, canvases, ql])

  const ungrouped = useMemo(() => canvases.filter(c => !c.groupId && hit(c.title)), [canvases, ql])
  const byGroup = (gid: string) => canvases.filter(c => c.groupId === gid)

  const toggle = (gid: string) => setOpen(prev => ({ ...prev, [gid]: !prev[gid] }))

  const createGroup = async () => {
    const name = window.prompt('新建项目组名称')
    if (!name?.trim()) return
    setBusy(true)
    try {
      await api.post('/canvas-groups', { name: name.trim() })
      await load(); setMsg('项目组已创建')
    } catch (e) { setMsg(String((e as Error).message || e)) }
    finally { setBusy(false) }
  }

  const renameGroup = async (g: Group) => {
    const name = window.prompt('重命名项目组', g.name)
    if (!name?.trim() || name.trim() === g.name) return
    setBusy(true)
    try {
      await api.patch(`/canvas-groups/${g.id}`, { name: name.trim() })
      await load(); setMsg(`已重命名为「${name.trim()}」`)
    } catch (e) { setMsg(String((e as Error).message || e)) }
    finally { setBusy(false) }
  }

  const delGroup = async (g: Group) => {
    const n = byGroup(g.id).length
    if (!window.confirm(`删除项目组「${g.name}」？组内 ${n} 张画布会变为「未分组」，不会被删除。`)) return
    setBusy(true)
    try {
      await api.del(`/canvas-groups/${g.id}`)
      await load(); setMsg(`已删除「${g.name}」`)
    } catch (e) { setMsg(String((e as Error).message || e)) }
    finally { setBusy(false) }
  }

  const moveGroup = async (g: Group, dir: -1 | 1) => {
    const ordered = [...groups]
    const i = ordered.findIndex(x => x.id === g.id)
    const j = i + dir
    if (i < 0 || j < 0 || j >= ordered.length) return
    ;[ordered[i], ordered[j]] = [ordered[j], ordered[i]]
    setGroups(ordered)
    try { await api.post('/canvas-groups/reorder', { ids: ordered.map(x => x.id) }) }
    catch { await load() }
  }

  const moveCanvas = async (c: CanvasMeta, groupId: string | null) => {
    try { await api.post(`/canvases/${c.id}/move`, { groupId }); await load() }
    catch (e) { setMsg(String((e as Error).message || e)) }
  }

  const totalCanvases = canvases.length

  return (
    <div className="team-page">
      <div className="assets-head">
        <div>
          <div className="eyebrow">TEAM WORKSPACE</div>
          <h1 className="big">团队画布协作</h1>
          <div className="muted small">按「项目组」整理团队画布，展开分类即可查看和管理。</div>
        </div>
        <div className="row tight">
          <button className="btn" onClick={() => void load()} disabled={busy}>刷新</button>
          <button className="btn" onClick={onGoCanvas}>全部画布</button>
          <button className="btn btn-primary" onClick={() => { void createGroup() }}>＋ 新建项目组</button>
        </div>
      </div>

      <div className="team-toolbar">
        <div className="team-tabs" role="tablist">
          <button role="tab" aria-selected={mode === 'all'} className={`team-tab ${mode === 'all' ? 'on' : ''}`} onClick={() => setMode('all')}>
            全部 <span className="cnt">{groups.length}</span>
          </button>
          <button role="tab" aria-selected={mode === 'group'} className={`team-tab ${mode === 'group' ? 'on' : ''}`} onClick={() => setMode('group')}>
            分组 <span className="cnt">{groups.length}</span>
          </button>
          <button role="tab" aria-selected={mode === 'perm'} className={`team-tab ${mode === 'perm' ? 'on' : ''}`} onClick={() => setMode('perm')}>
            权限
          </button>
        </div>
        <input className="input team-search" placeholder="搜索项目组、画布名称…" value={q} onChange={e => setQ(e.target.value)} />
      </div>

      {mode === 'perm' ? (
        <>
          <div className="team-note">
            本机按「项目组」记录角色，随项目组一起保存；团队账号与云端成员同步尚未接入，接入后此处直接沿用。
          </div>
          <div className="team-grid">
            {visibleGroups.map(g => {
              const role = roles[g.id] || 'owner'
              return (
                <div className="team-card" key={g.id}>
                  <div className="team-card-head">
                    <span className="team-ico">🔑</span>
                    <div className="team-head-txt">
                      <b>{g.name}</b>
                      <small>{byGroup(g.id).length} 张画布</small>
                    </div>
                    <span className={`badge ${role === 'view' ? '' : 'ok'}`}>{ROLES.find(r => r.v === role)?.l}</span>
                  </div>
                  <div className="team-perm">
                    {ROLES.map(r => (
                      <label className="checkline" key={r.v}>
                        <input type="radio" name={`role-${g.id}`} checked={role === r.v} onChange={() => saveRole(g.id, r.v)} />
                        <span><b>{r.l}</b><span className="muted small"> · {r.d}</span></span>
                      </label>
                    ))}
                  </div>
                </div>
              )
            })}
            {!visibleGroups.length && <div className="muted small team-empty">还没有项目组，先点右上角「＋ 新建项目组」。</div>}
          </div>
        </>
      ) : (
        <>
          <div className="team-stats">
            <span>项目组 <b>{groups.length}</b></span>
            <span>画布 <b>{totalCanvases}</b></span>
            <span>未分组 <b>{canvases.filter(c => !c.groupId).length}</b></span>
            <span className="spacer" />
            {msg && <span className="muted small">{msg}</span>}
          </div>

          <div className="team-grid">
            {visibleGroups.map((g, i) => {
              const list = byGroup(g.id)
              const isOpen = open[g.id] ?? (i === 0)
              return (
                <div className={`team-card ${isOpen ? 'open' : ''}`} key={g.id}>
                  <div className="team-card-head" onClick={() => toggle(g.id)}>
                    <span className="team-ico">{isOpen ? '▾' : '▸'}</span>
                    <div className="team-head-txt">
                      <b>{g.name}</b>
                      <small>{list.length} 张画布 · 更新于 {list.length ? rel(Math.max(...list.map(c => c.updatedAt))) : '—'}</small>
                    </div>
                    <div className="team-actions" onClick={e => e.stopPropagation()}>
                      {mode === 'group' && <>
                        <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void moveGroup(g, -1)} title="上移">↑</button>
                        <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void moveGroup(g, 1)} title="下移">↓</button>
                      </>}
                      <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void renameGroup(g)}>重命名</button>
                      <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void delGroup(g)}>删除</button>
                    </div>
                  </div>

                  {isOpen && (
                    <div className="team-body">
                      {list.map(c => (
                        <div className="team-row" key={c.id}>
                          <div className="team-row-main">
                            <b>{c.title}</b>
                            <small className="muted">{c.cardCount} 个节点 · {rel(c.updatedAt)}</small>
                          </div>
                          <select className="select team-select" value={c.groupId || ''} onChange={e => void moveCanvas(c, e.target.value || null)}>
                            <option value="">未分组</option>
                            {groups.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                          </select>
                          <button className="btn" style={{ padding: '2px 8px' }} onClick={onGoCanvas}>打开</button>
                        </div>
                      ))}
                      {!list.length && <div className="muted small team-empty">该组还没有画布，去「全部画布」把画布拖进这个项目组。</div>}
                    </div>
                  )}
                </div>
              )
            })}

            {ungrouped.length > 0 && (
              <div className="team-card open">
                <div className="team-card-head">
                  <span className="team-ico">▤</span>
                  <div className="team-head-txt"><b>未分组</b><small>{ungrouped.length} 张画布待归类</small></div>
                </div>
                <div className="team-body">
                  {ungrouped.map(c => (
                    <div className="team-row" key={c.id}>
                      <div className="team-row-main">
                        <b>{c.title}</b>
                        <small className="muted">{c.cardCount} 个节点 · {rel(c.updatedAt)}</small>
                      </div>
                      <select className="select team-select" value="" onChange={e => void moveCanvas(c, e.target.value || null)}>
                        <option value="">未分组</option>
                        {groups.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                      </select>
                      <button className="btn" style={{ padding: '2px 8px' }} onClick={onGoCanvas}>打开</button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {!visibleGroups.length && !ungrouped.length && (
            <div className="team-empty-big">
              <div className="team-empty-ico">👥</div>
              <h2>还没有团队项目组</h2>
              <p className="muted small">创建项目组后，可按「项目组」整理团队画布，展开分类即可查看和管理。</p>
              <div className="row tight" style={{ justifyContent: 'center', marginTop: 12 }}>
                <button className="btn btn-primary" onClick={() => void createGroup()}>＋ 新建项目组</button>
                <button className="btn" onClick={onCreateGroup}>去「创建项目组」页</button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
