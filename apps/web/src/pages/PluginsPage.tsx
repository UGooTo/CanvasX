/**
 * 插件页（P3）：cx-plugin/v1 插件的管理界面。
 *
 * 四状态分组（active / disabled / incompatible / missing）、启停开关、
 * 节点/模板清单、错误详情（500 字截断）、卸载（保留/清除数据，二次确认）、
 * 版本回滚、导入校验面板（选目录 → validate → checks → install）、
 * 开发文档入口（guide 用 Markdown 渲染）、空态。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { invalidateRegistry } from '../plugins/registry'
import { Markdown } from '../ui/Markdown'
import DevWizard from '../plugins/DevWizard'

type PluginStatus = 'active' | 'disabled' | 'incompatible' | 'missing'

type PluginMeta = {
  id: string
  name: string
  version: string
  format: string
  min_app_ver: string
  description: string
  author: string
  license: string
  status: PluginStatus
  enabled: number
  error: string
  sha256: string
  install_path: string
  manifest: string
  installed_at: string
  updated_at: string
  node_count: number
  template_count: number
}

type PluginDetail = PluginMeta & {
  versions: { id: string; version: string; sha256: string; created_at: string }[]
  nodes: { type: string; definition: string }[]
  templates: { tid: string; definition: string }[]
}

type Check = { id: string; level: 'pass' | 'fail'; label: string; detail: string }

type BuiltinPack = {
  id: string
  name: string
  version: string
  description: string
  author: string
  ok: boolean
  nodeCount: number
  templateCount: number
}

const STATUS_META: Record<PluginStatus, { label: string; badge: string; hint: string }> = {
  active: { label: '已启用', badge: 'ok', hint: '运行中，节点与模板可用' },
  disabled: { label: '已停用', badge: 'warn', hint: '节点与模板已从菜单隐藏' },
  incompatible: { label: '不兼容', badge: 'err', hint: '清单校验失败，节点未注册' },
  missing: { label: '缺失', badge: 'warn', hint: '安装记录暂不可用，数据未删除' },
}

const STATUS_ORDER: PluginStatus[] = ['active', 'disabled', 'incompatible', 'missing']

function parseDef<T>(s: string): T | null {
  try { return JSON.parse(s) as T } catch { return null }
}

function nodeTitle(def: string, type: string): string {
  const d = parseDef<{ title?: string }>(def)
  return d?.title || type
}

function shortError(e: string): string {
  return (e || '').slice(0, 500)
}

export default function PluginsPage() {
  const [plugins, setPlugins] = useState<PluginMeta[]>([])
  const [view, setView] = useState<'list' | 'import' | 'docs' | 'dev'>('list')
  const [banner, setBanner] = useState('')
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [detail, setDetail] = useState<PluginDetail | null>(null)
  const detailBusy = useRef(false)

  const load = useCallback(async () => {
    const r = await api.get<{ plugins: PluginMeta[] }>('/plugins')
    setPlugins(r.plugins || [])
  }, [])

  useEffect(() => { void load().catch(() => setPlugins([])) }, [load])

  const toggle = async (p: PluginMeta) => {
    const next = p.status === 'active' ? false : true
    setBusy(true)
    try {
      await api.post(`/plugins/${p.id}/enabled`, { enabled: next })
      invalidateRegistry()
      setBanner(next ? `已启用「${p.name}」` : `已停用「${p.name}」`)
      await load()
    } catch (e) {
      setBanner(`操作失败：${(e as Error).message || e}`)
    } finally { setBusy(false) }
  }

  const openDetail = async (id: string) => {
    if (expanded === id) { setExpanded(null); setDetail(null); return }
    setExpanded(id)
    setDetail(null)
    if (detailBusy.current) return
    detailBusy.current = true
    try {
      const d = await api.get<PluginDetail>(`/plugins/${id}`)
      setDetail(d)
    } catch (e) {
      setBanner(`加载详情失败：${(e as Error).message || e}`)
    } finally { detailBusy.current = false }
  }

  const uninstall = async (p: PluginMeta, purge: boolean) => {
    const msg = purge
      ? `彻底删除「${p.name}」？将同时删除版本历史与全部用户数据，不可恢复。`
      : `卸载「${p.name}」？插件节点将降级为只读占位，用户数据保留。`
    if (!window.confirm(msg)) return
    setBusy(true)
    try {
      await api.post(`/plugins/${p.id}/uninstall`, { purgeData: purge })
      invalidateRegistry()
      setExpanded(null); setDetail(null)
      setBanner(purge ? `已彻底删除「${p.name}」` : `已卸载「${p.name}」（数据保留）`)
      await load()
    } catch (e) {
      setBanner(`卸载失败：${(e as Error).message || e}`)
    } finally { setBusy(false) }
  }

  const rollback = async (p: PluginMeta, version: string) => {
    if (!window.confirm(`回滚「${p.name}」到版本 ${version}？`)) return
    setBusy(true)
    try {
      await api.post(`/plugins/${p.id}/rollback`, { version })
      invalidateRegistry()
      setBanner(`已回滚「${p.name}」到 ${version}`)
      await load()
      await openDetail(p.id)
    } catch (e) {
      setBanner(`回滚失败：${(e as Error).message || e}`)
    } finally { setBusy(false) }
  }

  const grouped = (status: PluginStatus) => plugins.filter(p => p.status === status)

  return (
    <div className="plugins-page">
      <div className="assets-head">
        <div>
          <div className="eyebrow">PLUGINS</div>
          <h1 className="big">插件与开发</h1>
          <div className="muted small">安装声明式插件包，为画布增加新节点与模板；全部为 JSON 声明，不含可执行代码。</div>
        </div>
        <div className="row tight">
          <button className={`btn ${view === 'list' ? 'btn-primary' : ''}`} onClick={() => setView('list')}>插件列表</button>
          <button className={`btn ${view === 'dev' ? 'btn-primary' : ''}`} onClick={() => setView('dev')}>开发者中心</button>
          <button className={`btn ${view === 'import' ? 'btn-primary' : ''}`} onClick={() => setView('import')}>导入插件</button>
          <button className={`btn ${view === 'docs' ? 'btn-primary' : ''}`} onClick={() => setView('docs')}>开发文档</button>
        </div>
      </div>

      {banner && <div className="alert">{banner}</div>}

      {view === 'list' && (
        <>
          <BuiltinPanel installed={plugins.map(p => p.id)} onDone={() => { setBanner('内置电商插件已安装'); void load(); invalidateRegistry() }} />

          {plugins.length === 0 && (
            <section className="card">
              <div style={{ textAlign: 'center', padding: 30 }} className="muted">
                <div style={{ fontSize: 36 }}>◈</div>
                <div style={{ margin: '10px 0' }}>还没有安装任何插件</div>
                <button className="btn btn-primary" onClick={() => setView('import')}>导入第一个插件</button>
              </div>
            </section>
          )}

          {STATUS_ORDER.map(status => {
            const list = grouped(status)
            if (!list.length) return null
            const meta = STATUS_META[status]
            return (
              <section className="card" key={status}>
                <h2>
                  {meta.label}
                  <span className="tag">{list.length}</span>
                  <span className={`badge ${meta.badge}`} style={{ marginLeft: 'auto' }}>{meta.hint}</span>
                </h2>
                <div className="plugin-list">
                  {list.map(p => (
                    <div className={`plugin-item ${expanded === p.id ? 'open' : ''}`} key={p.id}>
                      <div className="plugin-row" onClick={() => void openDetail(p.id)}>
                        <div className="plugin-main">
                          <div className="plugin-name">
                            {p.name}
                            <span className="muted small">v{p.version}</span>
                            <span className={`badge ${meta.badge}`}>{meta.label}</span>
                          </div>
                          <div className="muted small">
                            {p.description || p.id} · {p.node_count} 节点 · {p.template_count} 模板
                          </div>
                        </div>
                        <div className="row tight" onClick={e => e.stopPropagation()}>
                          <button className="btn" style={{ padding: '4px 10px' }}
                            disabled={p.status === 'missing' || busy}
                            onClick={() => void toggle(p)}>
                            {p.status === 'active' ? '停用' : '启用'}
                          </button>
                        </div>
                      </div>

                      {p.error && <div className="cx-err">{shortError(p.error)}</div>}

                      {expanded === p.id && (
                        <div className="plugin-detail">
                          {!detail && <div className="muted small">加载中…</div>}
                          {detail && (
                            <>
                              <div className="plugin-detail-row">
                                <span className="muted small">作者</span><span>{detail.author || '—'}</span>
                                <span className="muted small">协议</span><span>{detail.license || '—'}</span>
                                <span className="muted small">最低应用版本</span><span>{detail.min_app_ver || '—'}</span>
                              </div>

                              {detail.nodes.length > 0 && (
                                <div className="plugin-sec">
                                  <div className="label">节点（{detail.nodes.length}）</div>
                                  <div className="tiles">
                                    {detail.nodes.map(n => (
                                      <div className="tile" key={n.type} title={n.type}>
                                        <b className="small">{nodeTitle(n.definition, n.type)}</b>
                                        <div className="muted small" style={{ wordBreak: 'break-all' }}>{n.type}</div>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}

                              {detail.templates.length > 0 && (
                                <div className="plugin-sec">
                                  <div className="label">模板（{detail.templates.length}）</div>
                                  <div className="tiles">
                                    {detail.templates.map(t => {
                                      const d = parseDef<{ title?: string }>(t.definition)
                                      return (
                                        <div className="tile" key={t.tid}>
                                          <b className="small">{d?.title || t.tid}</b>
                                          <div className="muted small">{t.tid}</div>
                                        </div>
                                      )
                                    })}
                                  </div>
                                </div>
                              )}

                              {detail.versions.length > 1 && (
                                <div className="plugin-sec">
                                  <div className="label">版本历史</div>
                                  <div className="row tight">
                                    {detail.versions.map(v => (
                                      <button key={v.id} className="btn" style={{ padding: '4px 10px' }}
                                        disabled={v.version === detail.version || busy}
                                        onClick={() => void rollback(p, v.version)}>
                                        {v.version}{v.version === detail.version ? '（当前）' : ''}
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              )}

                              <div className="divider" />
                              <div className="row tight">
                                <button className="btn" style={{ padding: '6px 12px' }} disabled={busy}
                                  onClick={() => void uninstall(p, false)}>卸载（保留数据）</button>
                                <button className="btn" style={{ padding: '6px 12px', color: 'var(--err)' }} disabled={busy}
                                  onClick={() => void uninstall(p, true)}>彻底删除（清数据）</button>
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )
          })}
        </>
      )}

      {view === 'import' && <ImportPanel onDone={() => { setBanner('插件已安装'); void load(); invalidateRegistry(); setView('list') }} />}
      {view === 'docs' && <DocsPanel />}
      {view === 'dev' && <DevWizard />}
    </div>
  )
}

/* ── 导入校验面板 ─────────────────────────────────────────── */
function ImportPanel({ onDone }: { onDone: () => void }) {
  const [files, setFiles] = useState<Record<string, string> | null>(null)
  const [checks, setChecks] = useState<Check[] | null>(null)
  const [digest, setDigest] = useState('')
  const [ok, setOk] = useState(false)
  const [fileNames, setFileNames] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const dirRef = useRef<HTMLInputElement>(null)

  const pickDir = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fs = Array.from(e.target.files || [])
    e.target.value = ''
    if (!fs.length) return
    setErr(''); setChecks(null); setDigest(''); setOk(false)
    try {
      let items = await Promise.all(fs.map(async f => ({
        path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
        text: await f.text(),
      })))
      // 剥离所选目录的顶层段（webkitRelativePath 含目录名）
      const segs = items.map(i => i.path.split('/'))
      if (segs.length && segs.every(s => s[0] === segs[0][0]) && segs.some(s => s.length > 1)) {
        items = items.map(i => ({ ...i, path: i.path.split('/').slice(1).join('/') }))
      }
      const map: Record<string, string> = {}
      for (const i of items) map[i.path] = i.text
      setFiles(map)
      setFileNames(Object.keys(map))
      setBusy(true)
      const r = await api.post<{ ok: boolean; checks: Check[]; digest: { sha256: string } }>('/plugins/validate', { files: map })
      setChecks(r.checks || [])
      setOk(r.ok)
      setDigest(r.digest?.sha256 || '')
    } catch (ex) {
      setErr(String((ex as Error).message || ex))
    } finally { setBusy(false) }
  }

  const install = async () => {
    if (!files || !digest) return
    if (!window.confirm('安装此插件？安装前会重新校验摘要，仅安装「共享插件」到当前账号。')) return
    setBusy(true); setErr('')
    try {
      await api.post('/plugins/install', { files, sha256: digest, confirm: true })
      onDone()
    } catch (ex) {
      setErr(String((ex as Error).message || ex))
    } finally { setBusy(false) }
  }

  return (
    <section className="card">
      <h2>导入插件</h2>
      <p className="muted small">选择一个插件包目录（含 cx-plugin.json）。仅支持 .json / .md / .txt 文本文件，1–64 个、总计 ≤ 1MiB。</p>
      <div className="row tight" style={{ marginTop: 10 }}>
        <button className="btn btn-primary" onClick={() => dirRef.current?.click()} disabled={busy}>选择插件目录</button>
        <input ref={dirRef} type="file" style={{ display: 'none' }}
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          onChange={e => void pickDir(e)} />
        {fileNames.length > 0 && <span className="muted small">已读 {fileNames.length} 个文件</span>}
      </div>

      {err && <div className="cx-err" style={{ marginTop: 10 }}>{err}</div>}

      {checks && (
        <div className="plugin-sec" style={{ marginTop: 14 }}>
          <div className="label">校验结果（{checks.filter(c => c.level === 'pass').length}/{checks.length} 通过）</div>
          <div className="plugin-checks">
            {checks.map(c => (
              <div key={c.id} className={`plugin-check ${c.level}`}>
                <span className="plugin-check-mark">{c.level === 'pass' ? '✓' : '×'}</span>
                <span className="plugin-check-label">{c.label}</span>
                {c.level === 'fail' && <span className="plugin-check-detail muted small">{c.detail}</span>}
              </div>
            ))}
          </div>
        </div>
      )}

      {checks && ok && (
        <button className="btn btn-primary" style={{ marginTop: 14 }} disabled={busy} onClick={() => void install()}>
          安装插件（需确认）
        </button>
      )}
    </section>
  )
}

/* ── 开发文档面板 ─────────────────────────────────────────── */
function DocsPanel() {
  const [guide, setGuide] = useState('')
  const [limits, setLimits] = useState<Record<string, unknown> | null>(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    api.get<{ guide: string; starterFiles: Record<string, string>; limits: Record<string, unknown> }>('/plugins/dev/docs')
      .then(r => { setGuide(r.guide); setLimits(r.limits) })
      .catch(e => setErr(String((e as Error).message || e)))
  }, [])

  return (
    <section className="card">
      <h2>插件开发协议（cx-plugin/v1）</h2>
      {err && <div className="cx-err">{err}</div>}
      {limits && (
        <div className="row tight" style={{ marginBottom: 8 }}>
          <span className="badge">协议 {String(limits.protocol || '')}</span>
          <span className="badge">应用版本 {String(limits.appVersion || '')}</span>
          <span className="badge">≤{Number(limits.maxTotalBytes) / 1024} KiB</span>
          <span className="badge">≤{String(limits.maxFiles)} 文件</span>
        </div>
      )}
      {guide ? <Markdown source={guide} /> : <div className="muted small">加载中…</div>}
    </section>
  )
}

/* ── 内置电商插件包（P5）───────────────────────────────────── */
function BuiltinPanel({ installed, onDone }: { installed: string[]; onDone: () => void }) {
  const [packs, setPacks] = useState<BuiltinPack[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState('')

  useEffect(() => {
    api.get<{ packs: BuiltinPack[] }>('/plugins/builtin')
      .then(r => setPacks(r.packs || []))
      .catch(e => setErr(String((e as Error).message || e)))
  }, [])

  const install = async (p: BuiltinPack) => {
    if (!window.confirm(`安装内置插件「${p.name}」？将新增 ${p.nodeCount} 个节点与 ${p.templateCount} 套模板到画布菜单。`)) return
    setBusy(p.id); setErr('')
    try {
      await api.post(`/plugins/install-builtin/${p.id}`, { confirm: true })
      onDone()
    } catch (e) {
      setErr(String((e as Error).message || e))
    } finally { setBusy(null) }
  }

  if (err && !packs) return <section className="card"><div className="cx-err">{err}</div></section>
  if (!packs) return <section className="card"><div className="muted small">加载内置电商插件…</div></section>

  return (
    <section className="card">
      <h2>内置电商插件</h2>
      <p className="muted small">贴纸 / 3C 数码 / 服装三大类目，共 9 个节点 + 3 套工作流模板，一键装进画布（运行计费，需逐次确认）。</p>
      <div className="plugin-list">
        {packs.map(p => {
          const isInstalled = installed.includes(p.id)
          return (
            <div className="plugin-item" key={p.id}>
              <div className="plugin-row">
                <div className="plugin-main">
                  <div className="plugin-name">
                    {p.name}
                    <span className="muted small">v{p.version}</span>
                    {!p.ok && <span className="badge err">校验未通过</span>}
                  </div>
                  <div className="muted small">{p.description} · {p.nodeCount} 节点 · {p.templateCount} 模板</div>
                </div>
                <div className="row tight">
                  {isInstalled
                    ? <span className="badge ok">已安装</span>
                    : <button className="btn btn-primary" style={{ padding: '4px 12px' }} disabled={busy === p.id || !p.ok}
                        onClick={() => void install(p)}>{busy === p.id ? '安装中…' : '一键安装'}</button>}
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
