import { useCallback, useEffect, useState } from 'react'
import { api } from './api/client'
import CanvasListPage from './pages/CanvasListPage'
import BatchBoard from './pages/BatchBoard'
import AssetsPage from './pages/AssetsPage'
import SettingsPanel from './pages/SettingsPanel'
import PluginsPage from './pages/PluginsPage'
import TeamPage from './pages/TeamPage'
import { usePrefs } from './ui/prefs'
import GuideWindow from './ui/GuideWindow'
import ChatPage from './chat/ChatPage'
import RedbookPage from './redbook/RedbookPage'
import type { AppConfig, Me, Page } from './types'

type NavItem = { id: Page; label: string; ico: string }

export default function App() {
  const { t, lang, setLang, theme, setTheme } = usePrefs()
  const [page, setPage] = useState<Page>('chat')
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [me, setMe] = useState<Me | null>(null)
  const [ready, setReady] = useState<'boot' | 'ok' | 'fail'>('boot')
  const [bootErr, setBootErr] = useState('')
  const [showSettings, setShowSettings] = useState(false)
  const [keyReady, setKeyReady] = useState(false)
  /* 《一分钟上手指南》：nonce 递增用于从入口重新展开（最小化后再点入口即还原） */
  const [guideOpen, setGuideOpen] = useState(false)
  const [guideNonce, setGuideNonce] = useState(0)
  const openGuide = useCallback(() => { setGuideNonce(n => n + 1); setGuideOpen(true) }, [])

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
      { id: 'chat', label: t('nav_chat'), ico: '＋' },
      { id: 'redbook', label: t('nav_redbook'), ico: '▣' },
      { id: 'canvas', label: t('nav_canvas'), ico: '◇' },
      { id: 'batch', label: t('nav_batch'), ico: '▦' },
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
    batch: t('nav_batch'), canvas: t('nav_canvas'), chat: t('nav_chat'), redbook: t('nav_redbook'), 'project-create': t('nav_create'),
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
          <button className="guide-entry" onClick={openGuide} title="打开 CanvasX 操作手册">
            {t('nav_guide')}
          </button>
          <div className="foot-links">
            <a href="https://www.ugooto.cn/" target="_blank" rel="noreferrer">访问官网</a>
            <a href="https://api.ugooto-ai.com" target="_blank" rel="noreferrer">官方算力池</a>
            <a href="https://github.com/UGooTo" target="_blank" rel="noreferrer">Github开源总站</a>
            <span className="foot-copy">CanvasX © 2026 鱼骨智能</span>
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

        <main className="content">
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
              {page === 'canvas' && <CanvasListPage />}
              {page === 'chat' && <ChatPage onJumpBatch={() => setPage('batch')} />}
              {page === 'redbook' && <RedbookPage />}
              {page === 'assets-mine' && <AssetsPage initial="mine" />}
              {page === 'assets-online' && <AssetsPage initial="online" />}
              {page === 'workspace-canvas' && (
                <TeamPage onCreateGroup={() => setPage('project-create')} onGoCanvas={() => setPage('canvas')} />
              )}
              {page === 'vip' && <Placeholder title={t('nav_vip')} note="本版本不做扣费与订阅，仅保留入口。" />}
              {page === 'plugins' && <Plugins />}
              {page === 'project-create' && <ProjectCreate />}
            </>
          )}
        </main>
      </div>

      {guideOpen && <GuideWindow key={guideNonce} onClose={() => setGuideOpen(false)} />}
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
  return <PluginsPage />
}

function ProjectCreate() {
  const [name, setName] = useState('')
  const [list, setList] = useState<{ id: string; name: string; order: number }[]>([])
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const r = await api.get<{ groups: { id: string; name: string; order: number }[] }>('/canvas-groups')
      setList([...(r.groups || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)))
    } catch { /* 后端未就绪时留空 */ }
  }, [])
  useEffect(() => { void load() }, [load])

  const add = async () => {
    if (!name.trim()) return
    setBusy(true)
    try {
      await api.post('/canvas-groups', { name: name.trim() })
      setName(''); setMsg('已创建，可在「共享工作台 → 团队协作」里管理')
      await load()
    } catch (e) { setMsg(String((e as Error).message || e)) }
    finally { setBusy(false) }
  }

  const rename = async (g: { id: string; name: string }) => {
    const t = window.prompt('重命名项目组', g.name)
    if (!t?.trim() || t.trim() === g.name) return
    try { await api.patch(`/canvas-groups/${g.id}`, { name: t.trim() }); await load() }
    catch (e) { setMsg(String((e as Error).message || e)) }
  }

  const del = async (g: { id: string; name: string }) => {
    if (!window.confirm(`删除项目组「${g.name}」？组内画布会变为「未分组」，不会被删除。`)) return
    try { await api.del(`/canvas-groups/${g.id}`); await load() }
    catch (e) { setMsg(String((e as Error).message || e)) }
  }

  return (
    <>
      <section className="card hero">
        <h2>创建项目组</h2>
        <p>把同一批 SKU / 画布归到一个项目里，便于复现与交接；项目组与「团队协作」共用同一份注册表，建完立刻可管。</p>
      </section>
      <section className="card">
        <div className="row">
          <div className="field"><label className="label">项目组名称</label>
            <input className="input" value={name} onChange={e => setName(e.target.value)} placeholder="例如 双十一保温杯主图" /></div>
        </div>
        <button className="btn btn-primary" disabled={busy} onClick={() => void add()}>创建</button>
        {msg && <div className="note" style={{ marginTop: 10 }}>{msg}</div>}
        <div className="divider" />
        <h2>已创建（{list.length}）</h2>
        <div className="team-grid">
          {list.map(g => (
            <div className="team-row" key={g.id}>
              <div className="team-row-main"><b>{g.name}</b><small className="muted">项目组 · 可在团队协作里展开管理</small></div>
              <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void rename(g)}>重命名</button>
              <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void del(g)}>删除</button>
            </div>
          ))}
        </div>
        {!list.length && <div className="muted small" style={{ padding: 20 }}>还没有项目组，先在上面输入名称创建。</div>}
      </section>
    </>
  )
}

