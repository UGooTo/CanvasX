import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api/client'
import { startLogin, submitCallback } from './auth/oidc'
import type { AppConfig, BatchDetail, ModelInfo, Page, Preset, Template, Wallet } from './types'

async function safeGet<T>(p: string, fb: T): Promise<T> {
  try { return await api.get<T>(p) } catch { return fb }
}

const NAV: { id: Page; label: string; ico: string }[] = [
  { id: 'batch', label: '批量任务台', ico: '▦' },
  { id: 'canvas', label: '节点画布', ico: '◇' },
  { id: 'assets', label: '素材库', ico: '▤' },
  { id: 'settings', label: '设置', ico: '⚙' },
  { id: 'wallet', label: '钱包与 VIP', ico: '◈' },
]

function renderTpl(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => vars[k] ?? '')
}

export default function App() {
  const [page, setPage] = useState<Page>('batch')
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [health, setHealth] = useState<{ dev_mode: boolean; provider_locked: boolean; version: string } | null>(null)
  const [me, setMe] = useState<{ name: string; sub: string; dev: boolean } | null>(null)
  const [wallet, setWallet] = useState<Wallet | null>(null)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    const [h, c, m, w] = await Promise.all([
      safeGet<typeof health>('/health', null),
      safeGet<AppConfig | null>('/config', null),
      safeGet<{ name: string; sub: string; dev: boolean } | null>('/me', null),
      safeGet<Wallet | null>('/wallet', null),
    ])
    setHealth(h); setConfig(c); setMe(m); setWallet(w)
    if (!h) setError('本地服务未启动：请在项目目录运行 sidecar（见 README）')
    else setError('')
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  const titles: Record<Page, string> = {
    batch: '批量任务台', canvas: '节点画布', assets: '素材库', settings: '设置', wallet: '钱包与 VIP',
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark">C</div>
          <div className="brand-text"><b>CanvasX</b><small>电商批量出图工作台</small></div>
        </div>
        <nav className="nav">
          {NAV.map(n => (
            <button key={n.id} className={`nav-item ${page === n.id ? 'active' : ''}`} onClick={() => setPage(n.id)}>
              <span className="ico">{n.ico}</span>{n.label}
              {n.id === 'batch' && <span className="badge" style={{ marginLeft: 'auto' }}>主</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div>CanvasX v0.1.0</div>
          <div>作者 yuguding · 已申请著作权</div>
          <div style={{ marginTop: 6 }}>github.com/UGooTo/CanvasX</div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <h1>{titles[page]}</h1>
          <div className="status">
            <span className={`dot ${health ? '' : 'off'}`} />
            <span>{health ? '本地服务已连接' : '本地服务未连接'}</span>
            <span className="divider" style={{ width: 1, height: 18, margin: '0 4px' }} />
            <span className="badge">{health?.dev_mode ? '开发态免登录' : '在线账号'}</span>
            <span className="badge ok">积分 {wallet?.balance_credits?.toFixed(1) ?? '0.0'}</span>
            <span>{me?.name || '未登录'}</span>
          </div>
        </header>
        <main className="content">
          {error && <div className="alert err">{error}</div>}
          {page === 'batch' && <BatchBoard config={config} onChanged={refresh} />}
          {page === 'settings' && <SettingsPage config={config} health={health} refresh={refresh} />}
          {page === 'wallet' && <WalletPage refresh={refresh} />}
          {page === 'assets' && <AssetsPage />}
          {page === 'canvas' && <CanvasPage />}
        </main>
      </div>
    </div>
  )
}

/* ── 批量任务台（第一重点）────────────────────────────────── */
function BatchBoard({ config, onChanged }: { config: AppConfig | null; onChanged: () => void }) {
  const [presets, setPresets] = useState<Preset[]>([])
  const [templates, setTemplates] = useState<Template[]>([])
  const [models, setModels] = useState<ModelInfo[]>([])
  const [platform, setPlatform] = useState('')
  const [presetId, setPresetId] = useState('')
  const [model, setModel] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [skuText, setSkuText] = useState('SKU-001|黑色保温杯 500ml 不锈钢\nSKU-002|奶油色陶瓷马克杯 带盖\nSKU-003|便携折叠收纳箱 大号')
  const [busy, setBusy] = useState(false)
  const [activeId, setActiveId] = useState('')
  const [detail, setDetail] = useState<BatchDetail | null>(null)
  const [err, setErr] = useState('')
  const [modelsErr, setModelsErr] = useState('')
  const stopped = useRef(false)

  useEffect(() => {
    void safeGet<{ presets: Preset[] }>('/platform-presets', { presets: [] }).then(r => setPresets(r.presets))
    void safeGet<{ templates: Template[] }>('/templates', { templates: [] }).then(r => {
      setTemplates(r.templates)
      if (r.templates[0]) setTemplateId(r.templates[0].id)
    })
    void api.get<{ models: ModelInfo[] }>('/models?capability=image_sync')
      .then(r => { setModels(r.models); if (r.models[0]) setModel(r.models[0].model_id) })
      .catch(e => setModelsErr(String((e as Error).message || e)))
  }, [])

  useEffect(() => {
    if (!platform && config?.platforms?.length) setPlatform(config.platforms[0])
  }, [config, platform])

  const platformPresets = presets.filter(p => p.platform === platform)
  useEffect(() => {
    if (!platformPresets.some(p => p.id === presetId)) setPresetId(platformPresets[0]?.id || '')
  }, [platform, presets]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!activeId) return
    stopped.current = false
    const tick = async () => {
      try {
        const d = await api.get<BatchDetail>(`/batches/${activeId}`)
        if (stopped.current) return
        setDetail(d)
        if (['reviewing', 'completed', 'exported'].includes(d.batch.status)) { stopped.current = true; onChanged() }
      } catch (e) { if (!stopped.current) setErr(String((e as Error).message || e)) }
    }
    void tick()
    const t = window.setInterval(() => {
      if (!stopped.current) void tick()
      else window.clearInterval(t)
    }, 1200)
    return () => { stopped.current = true; window.clearInterval(t) }
  }, [activeId, onChanged])

  const submit = async () => {
    setErr(''); setBusy(true); setDetail(null); setActiveId('')
    const preset = presets.find(p => p.id === presetId)
    const size = preset ? `${preset.width}x${preset.height}` : '1024x1024'
    const tpl = templates.find(t => t.id === templateId)?.content || '{{product}} 电商产品图，{{platform}} {{size}}'
    const items = skuText.split('\n').map(s => s.trim()).filter(Boolean).map((line, i) => {
      const parts = line.split(/[|,，\t]/).map(s => s.trim()).filter(Boolean)
      const sku = parts[0] || `SKU-${String(i + 1).padStart(3, '0')}`
      const desc = parts.slice(1).join(' ') || sku
      const prompt = renderTpl(tpl, { product: desc, platform, size, selling_points: desc, scene: '简约棚拍' })
      return { sku, prompt, params: { size, n: 1 } }
    })
    try {
      const r = await api.post<{ batch_id: string }>('/batches', {
        name: `${platform} 批量出图`, platform, template_id: templateId || null,
        model, capability: 'image_sync', items,
      })
      setActiveId(r.batch_id)
    } catch (e) { setErr(String((e as Error).message || e)) }
    finally { setBusy(false) }
  }

  const b = detail?.batch
  const progress = b ? Math.round((detail?.tasks?.[0]?.progress ?? 0) * 100) : 0

  return (
    <>
      <section className="card hero">
        <h2>批量生成产品与详情图 <span className="tag">第一重点 · 电商平台预设已内置</span></h2>
        <p>选平台 → 选规格与模型 → 粘贴 SKU 清单 → 一键批量出图，结果自动落地本地素材库并按用量计费。</p>
      </section>

      <div className="grid two">
        <section className="card">
          <h2>创建批量任务</h2>
          <div className="row">
            <div className="field"><label className="label">目标平台</label>
              <select className="select" value={platform} onChange={e => setPlatform(e.target.value)}>
                {(config?.platforms || []).map(p => <option key={p} value={p}>{p}</option>)}
              </select></div>
            <div className="field"><label className="label">图种 / 规格</label>
              <select className="select" value={presetId} onChange={e => setPresetId(e.target.value)}>
                {platformPresets.map(p => <option key={p.id} value={p.id}>{p.shot_type} · {p.width}×{p.height}</option>)}
              </select></div>
          </div>
          <div className="row">
            <div className="field"><label className="label">图像模型</label>
              <select className="select" value={model} onChange={e => setModel(e.target.value)}>
                {models.map(m => <option key={m.model_id} value={m.model_id}>{m.model_id}</option>)}
              </select></div>
            <div className="field"><label className="label">提示词模板</label>
              <select className="select" value={templateId} onChange={e => setTemplateId(e.target.value)}>
                {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select></div>
          </div>
          {modelsErr && <div className="note" style={{ marginBottom: 12 }}>模型目录未加载：{modelsErr}。请先在设置中配置算力凭据。</div>}
          <div className="field"><label className="label">SKU 清单（每行一个：<span className="mono">SKU|商品描述</span>）</label>
            <textarea className="textarea" value={skuText} onChange={e => setSkuText(e.target.value)} /></div>
          {err && <div className="alert err">{err}</div>}
          <div className="row tight">
            <button className="btn btn-primary" disabled={busy || !model || !itemsCount(skuText)} onClick={() => void submit()}>
              {busy ? '提交中…' : '开始批量生成'}
            </button>
            <span className="muted small">共 {itemsCount(skuText)} 个 SKU · 结果写入本地素材库</span>
          </div>
        </section>

        <section className="card">
          <h2>当前规格约束</h2>
          {presets.filter(p => p.id === presetId).map(p => (
            <div key={p.id}>
              <div className="stats" style={{ marginBottom: 12 }}>
                <div className="stat"><b>{p.width}×{p.height}</b><span>尺寸 / {p.ratio}</span></div>
                <div className="stat"><b>{p.background || '不限'}</b><span>背景要求</span></div>
              </div>
              <div className="small muted mono">{p.constraints}</div>
            </div>
          ))}
          <div className="divider" />
          <h2>运行进度</h2>
          {b ? (
            <>
              <div className="row tight"><span className={`badge ${b.status === 'reviewing' ? 'ok' : ''}`}>{b.status}</span>
                <span className="muted small">{b.succeeded} 成功 / {b.failed} 失败 / 共 {b.total}</span></div>
              <div className="progress"><i style={{ width: `${progress}%` }} /></div>
              <table>
                <thead><tr><th>SKU</th><th>状态</th><th>结果</th></tr></thead>
                <tbody>
                  {(detail?.items || []).map(it => {
                    let url = ''
                    try { const r = JSON.parse(it.result || '{}'); url = r?.data?.[0]?.url || '' } catch { /* ignore */ }
                    return <tr key={it.id}>
                      <td className="mono">{it.sku}</td>
                      <td><span className={`badge ${it.status === 'succeeded' ? 'ok' : it.status === 'failed' ? 'err' : ''}`}>{it.status}</span></td>
                      <td>{url ? <img className="thumb" src={url} alt={it.sku} /> : <span className="muted small">{it.error || (it.status === 'succeeded' ? '已保存本地' : '处理中…')}</span>}</td>
                    </tr>
                  })}
                </tbody>
              </table>
            </>
          ) : <p className="muted small">提交批量任务后，这里会实时显示每个 SKU 的状态、进度与生成图。</p>}
        </section>
      </div>
    </>
  )
}

function itemsCount(text: string) { return text.split('\n').filter(s => s.trim()).length }

/* ── 设置 ──────────────────────────────────────────────────── */
function SettingsPage({ config, health, refresh }: {
  config: AppConfig | null
  health: { dev_mode: boolean } | null
  refresh: () => void
}) {
  const [code, setCode] = useState('')
  const [baseUrl, setBaseUrl] = useState(config?.provider.base_url || '')
  const [unlocked, setUnlocked] = useState(false)
  const [mode, setMode] = useState<'vip' | 'byok'>('vip')
  const [key, setKey] = useState('')
  const [msg, setMsg] = useState('')
  const [loginCode, setLoginCode] = useState('')
  const [loginState, setLoginState] = useState('')

  useEffect(() => { if (config) setBaseUrl(config.provider.base_url) }, [config])

  const unlock = async () => {
    try { await api.post('/settings/unlock', { code }); setUnlocked(true); setMsg('已解锁，10 分钟内可修改中转站地址'); setCode('') }
    catch (e) { setMsg(`解锁失败：${(e as Error).message}`) }
  }
  const saveProvider = async () => {
    try { await api.post('/settings/provider', { base_url: baseUrl }); setMsg('中转站地址已更新'); refresh() }
    catch (e) { setMsg(`保存失败：${(e as Error).message}`) }
  }
  const saveMode = async () => {
    try { await api.post('/settings/credential', { key: mode === 'byok' ? key : '', mode }); setMsg('算力模式已切换'); setKey(''); refresh() }
    catch (e) { setMsg(`保存失败：${(e as Error).message}`) }
  }
  const login = async () => {
    try { const p = await startLogin(); setLoginState(p.state); setMsg('已打开 Casdoor 授权页，请把回调中的 code 填入下方') }
    catch (e) { setMsg(`登录发起失败：${(e as Error).message}`) }
  }
  const finishLogin = async () => {
    try { await submitCallback(loginCode.trim(), loginState); setMsg('登录成功'); refresh() }
    catch (e) { setMsg(`登录失败：${(e as Error).message}`) }
  }

  return (
    <>
      <section className="card hero">
        <h2>设置 <span className="tag">凭据只存内存 / 系统钥匙串，不落盘</span></h2>
        <p>中转站默认锁定；BYOK 与 VIP 两种算力模式可随时切换。</p>
      </section>
      {msg && <div className="alert err" style={{ background: 'var(--panel-2)', color: 'var(--text)', borderColor: 'var(--line)' }}>{msg}</div>}

      <div className="grid two">
        <section className="card">
          <h2>在线账号（Casdoor OIDC · PKCE）</h2>
          <p className="muted small">Issuer：{config?.casdoor.issuer} · Client：{config?.casdoor.client_id} · 公开客户端（无 client_secret）</p>
          <div className="divider" />
          {health?.dev_mode ? (
            <div className="note">当前为本地开发态，免登录即可跑通。生产构建将强制 Casdoor 登录，桌面端用 loopback 回调自动换取令牌。</div>
          ) : (
            <>
              <div className="row tight"><button className="btn" onClick={() => void login()}>发起 Casdoor 登录</button>
                <span className="muted small">系统浏览器打开授权页</span></div>
              <div className="field" style={{ marginTop: 12 }}><label className="label">回调 code（生产由 Tauri 自动填入）</label>
                <input className="input" value={loginCode} onChange={e => setLoginCode(e.target.value)} placeholder="粘贴 code" /></div>
              <button className="btn btn-primary" onClick={() => void finishLogin()}>完成登录</button>
            </>
          )}
        </section>

        <section className="card">
          <h2>钱包 / 变现预留</h2>
          <p className="muted small">VIP 与积分账本的权威余额在云端，本地仅镜像。当前已预留：积分换算、用量三段式扣费、outbox 对账、token-exchange 换短期算力令牌。</p>
          <div className="divider" />
          <p className="small"><b>解锁码用途</b>：仅用于「切换 API 中转站」这一个动作，不参与鉴权、不参与计费。</p>
        </section>
      </div>

      <section className="card">
        <h2>API 中转站</h2>
        <div className="row">
          <div className="field" style={{ flex: 2 }}><label className="label">Base URL</label>
            <input className="input" value={baseUrl} disabled={config?.provider.locked && !unlocked}
              onChange={e => setBaseUrl(e.target.value)} /></div>
          <div className="field"><label className="label">解锁切换</label>
            <div className="row tight">
              <input className="input" type="password" placeholder="输入解锁码" value={code}
                disabled={!config?.provider.unlock_configured} onChange={e => setCode(e.target.value)} style={{ flex: 1 }} />
              <button className="btn" onClick={() => void unlock()} disabled={!code}>解锁</button>
            </div></div>
        </div>
        <div className="row tight">
          <button className="btn" onClick={() => void saveProvider()} disabled={config?.provider.locked && !unlocked}>保存地址</button>
          <span className="muted small">{config?.provider.locked ? '默认锁定' : '未锁定'} · 解锁哈希{config?.provider.unlock_configured ? '已配置' : '未配置'}</span>
        </div>
      </section>

      <section className="card">
        <h2>算力模式</h2>
        <div className="row tight" style={{ marginBottom: 12 }}>
          <button className={`btn ${mode === 'vip' ? 'btn-primary' : ''}`} onClick={() => setMode('vip')}>VIP / 积分代付</button>
          <button className={`btn ${mode === 'byok' ? 'btn-primary' : ''}`} onClick={() => setMode('byok')}>自带 Key（BYOK）</button>
        </div>
        {mode === 'byok' ? (
          <div className="row"><div className="field"><label className="label">你的中转站 Key（sk-…）</label>
            <input className="input" type="password" value={key} onChange={e => setKey(e.target.value)} placeholder="仅存内存 / 系统钥匙串" /></div></div>
        ) : (
          <div className="note">VIP 模式：由云端账本签发短期算力令牌并代付，平台母密钥不下发客户端。上线前需部署云端账本服务（见技术设计 07）。</div>
        )}
        <button className="btn btn-primary" onClick={() => void saveMode()}>应用模式</button>
      </section>
    </>
  )
}

/* ── 钱包 ──────────────────────────────────────────────────── */
function WalletPage({ refresh }: { refresh: () => void }) {
  const [w, setW] = useState<Wallet | null>(null)
  const [rows, setRows] = useState<{ model: string; capability: string; cost_credits: number; created_at: string }[]>([])
  const [amount, setAmount] = useState('100')
  const [msg, setMsg] = useState('')
  const load = useCallback(async () => {
    setW(await safeGet<Wallet | null>('/wallet', null))
    const u = await safeGet<{ usage: typeof rows }>('/usage', { usage: [] })
    setRows(u.usage)
  }, [])
  useEffect(() => { void load() }, [load])
  const grant = async () => {
    try { await api.post('/wallet/grant', { amount: Number(amount), note: '本地开发充值' }); setMsg('已充值（本地镜像）'); void load(); refresh() }
    catch (e) { setMsg(String((e as Error).message || e)) }
  }
  return (
    <>
      <section className="card hero"><h2>钱包与 VIP <span className="tag">后期变现预留</span></h2>
        <p>积分余额、用量明细与三段式扣费已打通；权威账本在云端，本地表为离线镜像。</p></section>
      {msg && <div className="alert err" style={{ background: 'var(--panel-2)', color: 'var(--text)' }}>{msg}</div>}
      <section className="card">
        <div className="stats">
          <div className="stat"><b>{w?.balance_credits?.toFixed(2) ?? '0.00'}</b><span>积分余额（镜像）</span></div>
          <div className="stat"><b>{w?.stats?.calls ?? 0}</b><span>累计调用</span></div>
          <div className="stat"><b>{w?.stats?.images ?? 0}</b><span>生成图片</span></div>
          <div className="stat"><b>{w?.stats?.cost ?? 0}</b><span>累计消耗积分</span></div>
        </div>
        <div className="divider" />
        <div className="row tight">
          <input className="input" style={{ maxWidth: 160 }} value={amount} onChange={e => setAmount(e.target.value)} />
          <button className="btn" onClick={() => void grant()}>开发态充值</button>
          <span className="muted small">生产由 api.ugooto-ai.com 购买积分 / 月度 VIP 后云端下发</span>
        </div>
      </section>
      <section className="card"><h2>用量明细</h2>
        <table><thead><tr><th>时间</th><th>模型</th><th>能力</th><th>消耗积分</th></tr></thead>
          <tbody>{rows.map((r, i) => <tr key={i}><td className="mono">{r.created_at}</td><td className="mono">{r.model}</td><td>{r.capability}</td><td>{r.cost_credits}</td></tr>)}</tbody></table>
        {!rows.length && <p className="muted small">暂无用量记录，先跑一个批量任务试试。</p>}
      </section>
    </>
  )
}

/* ── 素材库 ────────────────────────────────────────────────── */
function AssetsPage() {
  const [assets, setAssets] = useState<{ id: string; kind: string; path: string; meta: string; created_at: string }[]>([])
  useEffect(() => {
    void safeGet<{ assets: typeof assets }>('/assets', { assets: [] }).then(r => setAssets(r.assets))
  }, [])
  return (
    <>
      <section className="card hero"><h2>素材库</h2><p>所有生成结果落地本机，Tauri 下可直接预览；路径与元数据登记在 SQLite。</p></section>
      <section className="card"><h2>最近素材（{assets.length}）</h2>
        <div className="tiles">
          {assets.map(a => <div className="tile" key={a.id}>
            <div className="badge">{a.kind}</div>
            <div className="small mono" style={{ marginTop: 8, wordBreak: 'break-all' }}>{a.path}</div>
            <div className="muted small" style={{ marginTop: 6 }}>{a.created_at}</div>
          </div>)}
        </div>
        {!assets.length && <p className="muted small">暂无素材，去批量任务台生成一批。</p>}
      </section>
    </>
  )
}

/* ── 画布（第二重点）───────────────────────────────────────── */
function CanvasPage() {
  return (
    <>
      <section className="card hero"><h2>节点画布 <span className="tag">第二重点 · 阶段 7</span></h2>
        <p>保留原项目 DAG 的节点 / 连线 / 循环语义，重做为 React Flow 声明式可版本化工作流。</p></section>
      <section className="card">
        <h2>迁移计划</h2>
        <table><thead><tr><th>原能力</th><th>CanvasX 对应</th><th>状态</th></tr></thead>
          <tbody>
            <tr><td>循环节点 / 批量</td><td>批量任务台 + task_items</td><td><span className="badge ok">已实现</span></td></tr>
            <tr><td>提示词模板</td><td>prompt_templates + 变量渲染</td><td><span className="badge ok">已实现</span></td></tr>
            <tr><td>画布 graph JSON</td><td>workflows 表 + React Flow</td><td><span className="badge warn">阶段 7</span></td></tr>
            <tr><td>多模型串联</td><td>Gateway 能力路由 + DAG 编排</td><td><span className="badge warn">阶段 7</span></td></tr>
          </tbody></table>
      </section>
    </>
  )
}
