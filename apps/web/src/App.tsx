import { useCallback, useEffect, useState } from 'react'
import { api } from './api/client'
import CanvasWorkspace from './canvas/CanvasWorkspace'
import BatchBoard from './pages/BatchBoard'
import SettingsPanel from './pages/SettingsPanel'
import { usePrefs } from './ui/prefs'
import type { AppConfig, Me, Page } from './types'

type NavItem = { id: Page; label: string; ico: string }

export default function App() {
  const { t, lang, setLang, theme, setTheme } = usePrefs()
  const [page, setPage] = useState<Page>('batch')
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [me, setMe] = useState<Me | null>(null)
  const [ready, setReady] = useState<'boot' | 'ok' | 'fail'>('boot')
  const [bootErr, setBootErr] = useState('')
  const [showSettings, setShowSettings] = useState(false)
  const [keyReady, setKeyReady] = useState(false)

  /* 后端由桌面壳在窗口之前拉起，IPC 内部自带重试，这里只等结果 */
  const boot = useCallback(async () => {
    try {
      await api.get('/health')
      setReady('ok'); setBootErr('')
    } catch (e) {
      setReady('fail'); setBootErr(String((e as Error).message || e))
    }
  }, [])

  const refresh = useCallback(async () => {
    try {
      const [c, m, cfg] = await Promise.all([
        api.get<{ has_key: boolean }>('/settings/api'),
        api.get<Me>('/me'),
        api.get<AppConfig>('/config'),
      ])
      setKeyReady(c.has_key); setMe(m); setConfig(cfg)
    } catch { /* 未登录 / 未配置时静默 */ }
  }, [])

  useEffect(() => { void (async () => { await boot(); await refresh() })() }, [boot, refresh])

  const groups: { title: string; items: NavItem[] }[] = [
    { title: '', items: [
      { id: 'batch', label: t('nav_batch'), ico: '▦' },
      { id: 'canvas', label: t('nav_canvas'), ico: '◇' },
    ] },
    { title: t('group_project'), items: [{ id: 'project-create', label: t('nav_create'), ico: '＋' }] },
    { title: t('group_assets'), items: [
      { id: 'assets-mine', label: t('nav_assets_mine'), ico: '▤' },
      { id: 'assets-online', label: t('nav_assets_online'), ico: '☁' },
    ] },
    { title: t('group_workspace'), items: [
      { id: 'workspace-canvas', label: t('nav_ws_canvas'), ico: '⊞' },
      { id: 'vip', label: t('nav_vip'), ico: '◈' },
    ] },
    { title: t('group_ext'), items: [{ id: 'plugins', label: t('nav_plugins'), ico: '</>' }] },
  ]

  const titles: Record<Page, string> = {
    batch: t('nav_batch'), canvas: t('nav_canvas'), 'project-create': t('nav_create'),
    'assets-mine': t('nav_assets_mine'), 'assets-online': t('nav_assets_online'),
    'workspace-canvas': t('nav_ws_canvas'), vip: t('nav_vip'), plugins: t('nav_plugins'),
    settings: t('settings'),
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <img className="brand-logo" src="/logo.png" alt="CanvasX" />
          <div className="brand-text"><b>CanvasX</b><small>{t('tagline')}</small></div>
        </div>

        <nav className="nav">
          {groups.map((g, gi) => (
            <div className="nav-group" key={gi}>
              {g.title && <div className="nav-title">{g.title}</div>}
              {g.items.map(n => (
                <button
                  key={n.id}
                  className={`nav-item ${page === n.id && !showSettings ? 'active' : ''}`}
                  onClick={() => { setPage(n.id); setShowSettings(false) }}
                >
                  <span className="ico">{n.ico}</span>{n.label}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-foot">
          <button className={`btn ${showSettings ? 'btn-primary' : ''}`} style={{ width: '100%' }} onClick={() => setShowSettings(true)}>
            ⚙ {t('settings')}
          </button>
          <div style={{ marginTop: 10 }}>CanvasX v0.1.0 · yuguding</div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <h1>{showSettings ? t('settings') : titles[page]}</h1>
          <div className="status">
            <span className={`dot ${ready === 'ok' ? '' : 'off'}`} />
            <span>{ready === 'ok' ? t('ready') : ready === 'boot' ? t('preparing') : t('not_ready')}</span>
            <span className="divider" style={{ width: 1, height: 18, margin: '0 6px' }} />
            {me?.dev && !me?.logged_in
              ? <span className="badge">本机模式</span>
              : <span className="badge">{me?.name || t('login')}</span>}
          </div>
        </header>

        <main className={`content ${page === 'canvas' && !showSettings ? 'content-flush' : ''}`}>
          {ready === 'fail' && (
            <div className="alert err">
              {t('not_ready')}：{bootErr}
              <button className="btn" style={{ marginLeft: 12 }} onClick={() => { setReady('boot'); void boot() }}>重试</button>
            </div>
          )}

          {showSettings ? (
            <SettingsPanel
              me={me} config={config} lang={lang} theme={theme}
              onLang={setLang} onTheme={setTheme}
              onChanged={refresh}
            />
          ) : (
            <>
              {page === 'batch' && <BatchBoard config={config} keyReady={keyReady} onNeedKey={() => setShowSettings(true)} />}
              {page === 'canvas' && <CanvasWorkspace />}
              {page === 'assets-mine' && <AssetsMine />}
              {page === 'assets-online' && <Placeholder title={t('nav_assets_online')} note="云端资产库接入账号后开放，本地资产不受影响。" />}
              {page === 'workspace-canvas' && <WorkspaceCanvas />}
              {page === 'vip' && <Placeholder title={t('nav_vip')} note="本版本不做扣费与订阅，仅保留入口。" />}
              {page === 'plugins' && <Plugins />}
              {page === 'project-create' && <ProjectCreate />}
            </>
          )}
        </main>
      </div>
    </div>
  )
}

function Placeholder({ title, note }: { title: string; note: string }) {
  return (
    <section className="card hero">
      <h2>{title}</h2>
      <p>{note}</p>
    </section>
  )
}

function Plugins() {
  return (
    <>
      <section className="card hero"><h2>插件与开发</h2><p>扩展入口预留：模型适配器、工作流节点、批量导出器。</p></section>
      <div className="grid three">
        {['模型适配器', '自定义节点', '批量导出器'].map(x => (
          <section className="card" key={x}><h2>{x}</h2><p className="muted small">预留位 · 后续版本开放</p></section>
        ))}
      </div>
    </>
  )
}

function ProjectCreate() {
  const [name, setName] = useState('')
  const [list, setList] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('canvasx.projects') || '[]') as string[] } catch { return [] }
  })
  const add = () => {
    if (!name.trim()) return
    const next = [...list, name.trim()]
    setList(next)
    localStorage.setItem('canvasx.projects', JSON.stringify(next))
    setName('')
  }
  return (
    <>
      <section className="card hero"><h2>创建项目组</h2><p>把同一批 SKU / 画布归到一个项目里，便于复现与交接。</p></section>
      <section className="card">
        <div className="row">
          <div className="field"><label className="label">项目组名称</label>
            <input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="例如 双十一保温杯主图" /></div>
        </div>
        <button className="btn btn-primary" onClick={add}>创建</button>
        <div className="divider" />
        <h2>已创建（{list.length}）</h2>
        <div className="tiles">{list.map((p, i) => <div className="tile" key={i}>{p}</div>)}</div>
      </section>
    </>
  )
}

function AssetsMine() {
  const [rows, setRows] = useState<{ id: string; kind: string; path: string }[]>([])
  useEffect(() => {
    void api.get<{ assets: typeof rows }>('/assets').then(r => setRows(r.assets)).catch(() => setRows([]))
  }, [])
  return (
    <>
      <section className="card hero"><h2>我的资产库</h2><p>生成结果落地本机，路径登记在本地数据库。</p></section>
      <section className="card">
        <h2>最近（{rows.length}）</h2>
        <div className="tiles">
          {rows.map(a => (
            <div className="tile" key={a.id}>
              <span className="badge">{a.kind}</span>
              <div className="mono small" style={{ marginTop: 8, wordBreak: 'break-all' }}>{a.path}</div>
            </div>
          ))}
        </div>
        {!rows.length && <p className="muted small">暂无素材，去批量任务台跑一批。</p>}
      </section>
    </>
  )
}

function WorkspaceCanvas() {
  const [n, setN] = useState(0)
  useEffect(() => {
    try {
      const g = JSON.parse(localStorage.getItem('canvasx.graph.v2') || '{}') as { nodes?: unknown[] }
      setN(g.nodes?.length || 0)
    } catch { setN(0) }
  }, [])
  return (
    <>
      <section className="card hero"><h2>管理画布</h2><p>当前只有一张主画布；多画布与云端同步在后续版本开放。</p></section>
      <section className="card">
        <div className="stats">
          <div className="stat"><b>{n ? 1 : 0}</b><span>画布数量</span></div>
          <div className="stat"><b>{n}</b><span>节点数</span></div>
        </div>
      </section>
    </>
  )
}
