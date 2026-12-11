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
          <div className="foot-links">
            <span>CanvasX © 2026 鱼骨智能（UGooTo）</span>
            <a href="https://www.ugooto.cn/" target="_blank" rel="noreferrer">官网</a>
            <a href="https://github.com/UGooTo" target="_blank" rel="noreferrer">Github开源总站</a>
          </div>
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
              {page === 'assets-online' && <AssetsOnline />}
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

type AssetRow = { id: string; kind: string; path: string; meta: string; created_at: string }

function AssetsMine() {
  const [rows, setRows] = useState<AssetRow[]>([])
  const [msg, setMsg] = useState('')
  const [imgs, setImgs] = useState<Record<string, string>>({})
  const reload = useCallback(async () => {
    const r = await api.get<{ assets: AssetRow[] }>('/assets').catch(() => ({ assets: [] as AssetRow[] }))
    setRows(r.assets)
    const map: Record<string, string> = {}
    await Promise.all(r.assets.map(async a => {
      try {
        const d = await api.get<{ mime: string; base64: string }>(`/assets/${a.id}/data`)
        map[a.id] = `data:${d.mime};base64,${d.base64}`
      } catch { /* 文件缺失跳过 */ }
    }))
    setImgs(map)
  }, [])
  useEffect(() => { void reload() }, [reload])

  const name = (a: AssetRow) => { try { return (JSON.parse(a.meta) as { name?: string }).name || a.id } catch { return a.id } }

  const onPick = async (f: File) => {
    setMsg('')
    const buf = new Uint8Array(await f.arrayBuffer())
    let bin = ''
    const CHUNK = 0x8000
    for (let i = 0; i < buf.length; i += CHUNK) bin += String.fromCharCode(...buf.subarray(i, i + CHUNK))
    try {
      await api.post('/assets', { name: f.name, data_base64: btoa(bin), mime: f.type || 'image/png' })
      setMsg('已上传'); reload()
    } catch (e) { setMsg(String((e as Error).message || e)) }
  }

  const del = async (id: string) => {
    try { await api.post(`/assets/${id}`, {}); reload() } catch (e) { setMsg(String((e as Error).message || e)) }
  }

  return (
    <>
      <section className="card hero">
        <h2>我的资产库</h2>
        <p>上传的图片落地本机，路径登记在本地数据库；删除会同时移除文件。</p>
      </section>
      <section className="card">
        <div className="row tight">
          <label className="btn btn-primary">
            上传素材
            <input type="file" accept="image/*" style={{ display: 'none' }}
              onChange={e => { const f = e.target.files?.[0]; if (f) void onPick(f); e.target.value = '' }} />
          </label>
          <span className="muted small">{rows.length} 项 · {msg}</span>
        </div>
        <div className="divider" />
        <div className="tiles">
          {rows.map(a => (
            <div className="tile" key={a.id}>
              {imgs[a.id]
                ? <img src={imgs[a.id]} alt="" style={{ width: '100%', aspectRatio: '1', objectFit: 'cover', borderRadius: 6, border: '1px solid var(--line)' }} />
                : <div style={{ width: '100%', aspectRatio: '1', borderRadius: 6, background: 'var(--panel-2)', display: 'grid', placeItems: 'center', color: 'var(--muted)' }}>…</div>}
              <div className="small" style={{ marginTop: 6, wordBreak: 'break-all' }}>{name(a)}</div>
              <div className="row tight" style={{ marginTop: 6 }}>
                <span className="muted small mono">{a.created_at?.slice(0, 10)}</span>
                <button className="btn" style={{ marginLeft: 'auto', padding: '3px 8px' }} onClick={() => void del(a.id)}>删除</button>
              </div>
            </div>
          ))}
        </div>
        {!rows.length && <p className="muted small">暂无素材，上传一张试试。</p>}
      </section>
    </>
  )
}

function AssetsOnline() {
  const [info, setInfo] = useState<{ name: string; repo: string; demo: string; license_note: string; categories: { name: string; count: number; url: string }[] } | null>(null)
  useEffect(() => { void api.get<typeof info>('/online-assets').then(setInfo).catch(() => setInfo(null)) }, [])
  return (
    <>
      <section className="card hero">
        <h2>在线资产库</h2>
        <p>接入开源图库 {info?.name || 'anhao/ai-pose-gallery-zh'}（仅元数据与来源，图片不批量下载）。</p>
      </section>
      {info && (
        <>
          <section className="card">
            <div className="row tight">
              <button className="btn" onClick={() => window.open(info.demo, '_blank')}>打开在线演示</button>
              <button className="btn" onClick={() => window.open(info.repo, '_blank')}>GitHub 仓库</button>
            </div>
            <p className="note" style={{ marginTop: 12 }}>{info.license_note}</p>
          </section>
          <div className="grid three">
            {info.categories.map(c => (
              <section className="card" key={c.name}>
                <h2>{c.name} <span className="tag">{c.count} 组</span></h2>
                <button className="btn" onClick={() => window.open(c.url, '_blank')}>打开原站</button>
              </section>
            ))}
          </div>
        </>
      )}
      {!info && <section className="card"><p className="muted small">在线资产库加载失败，请稍后重试。</p></section>}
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
