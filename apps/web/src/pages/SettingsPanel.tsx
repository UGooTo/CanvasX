import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, shell } from '../api/client'
import { checkForUpdate } from '../update'
import type { Lang, Theme } from '../ui/prefs'
import type { ApiSetting, AppConfig, Me } from '../types'

/** 三类模型的默认绑定（未保存过绑定时自动预选；模型目录里不存在则保持为空） */
const DEFAULT_MODELS = {
  chat: 'deepseek-v4.1-flash-1214',
  image: 'doubao-seedream-5-5-261028',
  vision: 'wan3.0-video',
} as const

type Tab = 'api' | 'more' | 'account' | 'vip'

export default function SettingsPanel({ me, config, lang, theme, onLang, onTheme, onChanged }: {
  me: Me | null
  config: AppConfig | null
  lang: Lang
  theme: Theme
  onLang: (l: Lang) => void
  onTheme: (t: Theme) => void
  onChanged: () => void
}) {
  const [tab, setTab] = useState<Tab>('api')
  return (
    <div className="settings">
      <div className="settings-tabs">
        <button className={`stab ${tab === 'api' ? 'on' : ''}`} onClick={() => setTab('api')}>API 设置</button>
        <button className={`stab ${tab === 'more' ? 'on' : ''}`} onClick={() => setTab('more')}>更多设置</button>
        <button className={`stab ${tab === 'account' ? 'on' : ''}`} onClick={() => setTab('account')}>账号</button>
        <button className={`stab ${tab === 'vip' ? 'on' : ''}`} onClick={() => setTab('vip')}>VIP 与积分</button>
      </div>
      <div className="settings-body">
        {tab === 'api' && <ApiTab config={config} onChanged={onChanged} />}
        {tab === 'more' && <MoreTab lang={lang} theme={theme} onLang={onLang} onTheme={onTheme} />}
        {tab === 'account' && <AccountTab me={me} config={config} onChanged={onChanged} />}
        {tab === 'vip' && <VipTab />}
      </div>
    </div>
  )
}

/* ── API 设置 ───────────────────────────────────────────── */
function ApiTab({ config, onChanged }: { config: AppConfig | null; onChanged: () => void }) {
  const [st, setSt] = useState<ApiSetting | null>(null)
  const [base, setBase] = useState('')
  const [key, setKey] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  // 模型目录（带官方定价目录的真实分类：对话 / 图像 / 音视频）
  const [modelRows, setModelRows] = useState<{ id: string; category: string }[]>([])
  const [askCode, setAskCode] = useState(false)
  const [code, setCode] = useState('')
  const [localUnlocked, setLocalUnlocked] = useState(false)
  const [bind, setBind] = useState({ image: '', chat: '', vision: '' })
  const bindRef = useRef(bind)
  bindRef.current = bind

  const load = useCallback(async () => {
    try {
      const s = await api.get<ApiSetting>('/settings/api')
      setSt(s); setBase(s.base_url); setBind(s.bindings)
      bindRef.current = s.bindings
    } catch (e) { setMsg(String((e as Error).message || e)) }
  }, [])
  useEffect(() => { void load() }, [load])

  const saveKey = async () => {
    setBusy(true); setMsg('')
    try {
      const body: Record<string, string> = {}
      if (key.trim()) body.api_key = key.trim()
      const r = await api.post<{ ok: boolean; detail: string; model_count: number; base_url: string }>('/settings/api', body)
      setMsg(r.ok ? `连接正常，可用模型 ${r.model_count} 个` : `连接失败：${r.detail}`)
      if (r.ok) {
        setKey('')           // Key 只留在后端内存，前端立刻丢弃
        await load(); onChanged()
        if (r.model_count) await pullModels()
      }
    } catch (e) {
      setMsg(String((e as Error).message || e))
    } finally { setBusy(false) }
  }

  const pullModels = async () => {
    try {
      const r = await api.get<{ models: { model_id: string; category?: string; model_type?: string }[] }>('/models')
      const seen = new Set<string>()
      const rows: { id: string; category: string }[] = []
      for (const m of r.models || []) {
        const id = String(m.model_id || '').trim()
        if (!id || seen.has(id)) continue
        seen.add(id)
        rows.push({ id, category: String(m.category || m.model_type || '').trim() })
      }
      setModelRows(rows)
      /* 默认模型预选：仅在当前未绑定时生效，且模型目录里必须存在该模型 */
      const idsOf = (cat: string) => rows.filter(x => x.category === cat).map(x => x.id)
      const chatIds = idsOf('对话')
      const imageIds = idsOf('图像')
      const avIds = idsOf('音视频')
      const cur = bindRef.current
      const next = {
        chat: cur.chat || (chatIds.includes(DEFAULT_MODELS.chat) ? DEFAULT_MODELS.chat : ''),
        image: cur.image || (imageIds.includes(DEFAULT_MODELS.image) ? DEFAULT_MODELS.image : ''),
        vision: cur.vision || (avIds.includes(DEFAULT_MODELS.vision) ? DEFAULT_MODELS.vision : ''),
      }
      const changed = next.chat !== cur.chat || next.image !== cur.image || next.vision !== cur.vision
      if (changed) {
        setBind(next)
        bindRef.current = next
        try {
          await api.post('/settings/models', next)
        } catch { /* 默认绑定保存失败不阻塞：用户仍可手动点「保存模型绑定」 */ }
      }
    } catch (e) { setMsg(String((e as Error).message || e)) }
  }

  // 按真实分类归组；每类独立下拉，互不混入
  const groups = useMemo(() => {
    const pick = (cat: string) => modelRows.filter(m => m.category === cat).map(m => m.id)
    return { chat: pick('对话'), image: pick('图像'), av: pick('音视频') }
  }, [modelRows])

  const clearKey = async () => {
    setBusy(true); setMsg('')
    try {
      await api.post('/settings/api', { api_key: '' })
      setKey(''); setMsg('已清除 API Key')
      await load(); onChanged()
    } catch (e) { setMsg(String((e as Error).message || e)) }
    finally { setBusy(false) }
  }

  const unlock = async () => {
    try {
      await api.post('/settings/unlock', { code })
      setAskCode(false); setCode('')
      setLocalUnlocked(true)
      setMsg('已解锁，现在可以修改请求地址，改完点「保存」')
    } catch (e) { setMsg(`验证码不正确：${(e as Error).message}`) }
  }

  const saveUrl = async () => {
    setBusy(true); setMsg('')
    try {
      await api.post<{ base_url: string }>('/settings/api', { base_url: base })
      setLocalUnlocked(false)
      setMsg('API 中转站地址已更新')
      await load(); onChanged()
    } catch (e) { setMsg(String((e as Error).message || e)) }
    finally { setBusy(false) }
  }

  const saveBindings = async () => {
    try {
      // 只发送新的绑定结构，不包含video字段
      await api.post('/settings/models', {
        image: bind.image,
        chat: bind.chat,
        vision: bind.vision
      })
      setMsg('模型绑定已保存')
    } catch (e) { setMsg(String((e as Error).message || e)) }
  }

  /** 应用内弹出鱼骨API 注册 / 登录页（内置窗口带刷新按钮；失败时回退系统浏览器） */
  const openAuthInApp = async () => {
    setMsg('')
    try {
      await shell.openAuthWindow('https://api.ugooto-ai.com/console')
    } catch (e) {
      const reason = String((e as Error)?.message || e)
      try {
        await shell.open('https://api.ugooto-ai.com/console')
        setMsg(`应用内窗口打开失败（${reason}），已在默认浏览器打开注册 / 登录页`)
      } catch (e2) {
        setMsg(`打开注册 / 登录页失败：${reason}；${String((e2 as Error)?.message || e2)}`)
      }
    }
  }

  /** 用默认浏览器打开鱼骨API 控制台 */
  const openConsoleInBrowser = async () => {
    setMsg('')
    try {
      await shell.open('https://api.ugooto-ai.com')
    } catch (e) {
      setMsg(`打开默认浏览器失败：${String((e as Error)?.message || e)}`)
    }
  }

  return (
    <div className="settings-grid">
      <aside className="settings-side">
        <div className="sx">平台列表</div>
        <button className="platform-item on">
          <img className="platform-logo" src="/logo.png" alt="" />
          <div><b>鱼骨API</b><small>{st?.base_url || '—'}</small></div>
        </button>
        <div className="sx">CLI 设置</div>
        <div className="cli-flag">未启用 · 桌面版不依赖本地 CLI</div>
      </aside>

      <div className="settings-main">
        <section className="card">
          <h2>平台信息 <span className="tag">Key 只存内存，不落盘、不记录</span></h2>
          <div className="api-register-box">
            <span className="api-register-ico">🔑</span>
            <span className="api-register-body">
              <b>还没有 API Key？</b>
              <small className="api-register-steps">
                操作：前往「鱼骨API」官方算力池：注册账号 / 登录后进入「控制台」-「API令牌」-「添加令牌」
                <br />
                选「智能自动」- 提交 - 复制并保存「专属 API Key」- 粘贴进来
              </small>
            </span>
            <span className="api-register-actions">
              <button
                type="button"
                className="btn btn-primary api-register-btn"
                title="在应用内打开鱼骨API 注册 / 登录页（窗口右下角带刷新按钮）"
                onClick={() => void openAuthInApp()}
              >注册/登录</button>
              <button
                type="button"
                className="btn api-register-btn"
                title="在默认浏览器打开鱼骨API 控制台 https://api.ugooto-ai.com"
                onClick={() => void openConsoleInBrowser()}
              >去控制台操作</button>
            </span>
          </div>
          <div className="row">
            <div className="field"><label className="label">平台名称</label><input className="input" value="鱼骨API" readOnly /></div>
            <div className="field"><label className="label">平台 ID</label><input className="input mono" value="ugooto-token-pool" readOnly /></div>
          </div>
          <div className="field">
            <label className="label">默认官方算力池，更换请联系交流群获取验证码</label>
            <div className="row tight">
              <input className="input" value={base} onChange={e => setBase(e.target.value)}
                disabled={!localUnlocked} style={{ flex: 1 }} />
              {localUnlocked
                ? <button className="btn btn-primary" disabled={busy} onClick={() => void saveUrl()}>保存</button>
                : <button className="btn" onClick={() => setAskCode(true)}>解锁</button>}
            </div>
            <div className="muted small" style={{ marginTop: 6 }}>
              默认：https://api.ugooto-ai.com/v1（官方算力池） · {localUnlocked ? '已解锁，可编辑' : '已锁定'}
            </div>
          </div>
          <div className="field">
            <label className="label">API Key（必填，否则无法拉取模型与生图）</label>
            <div className="row tight">
              <input className="input" type="password" value={key} onChange={e => setKey(e.target.value)}
                placeholder={st?.has_key ? `已配置 ${st.key_hint}（已安全保存在本机，更新后无需重填）` : '粘贴你的中转站 Key'} style={{ flex: 1 }} />
              <button className="btn btn-primary" disabled={busy} onClick={() => void saveKey()}>验证并保存</button>
              {st?.has_key && (
                <button className="btn" disabled={busy} onClick={() => void clearKey()}>清除</button>
              )}
            </div>
          </div>
          {msg && <div className="note">{msg}</div>}
        </section>

        <section className="card">
          <h2>模型列表
            <span className="tag">{modelRows.length
              ? `对话 ${groups.chat.length} · 图像 ${groups.image.length} · 音视频 ${groups.av.length}`
              : '拉取后按类别绑定'}</span>
            <button className="btn" style={{ marginLeft: 'auto' }} onClick={() => void pullModels()} disabled={!st?.has_key}>拉取模型</button>
          </h2>
          {(['chat', 'image', 'vision'] as const).map(k => {
            const list = k === 'chat' ? groups.chat : k === 'image' ? groups.image : groups.av
            const cur = bind[k]
            const label = k === 'chat' ? '对话模型' : k === 'image' ? '图像模型' : '音视频模型'
            return (
              <div className="field" key={k}>
                <label className="label">
                  {label} <span className="muted small">{list.length ? `（${list.length} 个）` : ''}</span>
                </label>
                <select className="select" value={cur} onChange={e => setBind(b => ({ ...b, [k]: e.target.value }))}>
                  <option value="">{list.length ? '未选择' : (modelRows.length ? '该类别暂无模型' : '暂无模型，先拉取')}</option>
                  {cur && !list.includes(cur) && <option value={cur}>{cur}（当前绑定）</option>}
                  {list.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
            )
          })}
          <button className="btn btn-primary" onClick={() => void saveBindings()}>保存模型绑定</button>
        </section>

        {config && (
          <section className="card">
            <h2>说明</h2>
            <p className="muted small">
              平台母密钥不下发客户端；你填的是自己的中转站 Key，仅保存在本进程内存。
              画布与批量任务共用这里的模型绑定。{config.billing.endpoint_configured ? '已接入云端账本。' : '未接入云端账本时走本机模式。'}
            </p>
          </section>
        )}
      </div>

      {askCode && (
        <div className="modal-mask" onClick={() => setAskCode(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <h3>修改 API 地址</h3>
            <p className="muted small">需要验证 API 的合规性，请输入验证码</p>
            <input className="input" value={code} onChange={e => setCode(e.target.value)} placeholder="请输入验证码" autoFocus />
            <div className="row tight" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setAskCode(false)}>取消</button>
              <button className="btn btn-primary" onClick={() => void unlock()} disabled={!code}>确定</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/* ── VIP 与积分（从主导航移入设置，位于「账号」之后） ── */
function VipTab() {
  return (
    <section className="card hero">
      <h2>VIP 与积分</h2>
      <p>本版本不做扣费与订阅，仅保留入口。</p>
    </section>
  )
}

/* ── 更多设置 ───────────────────────────────────────────── */
function MoreTab({ lang, theme, onLang, onTheme }: {
  lang: Lang; theme: Theme; onLang: (l: Lang) => void; onTheme: (t: Theme) => void
}) {
  const [snap, setSnap] = useState(() => localStorage.getItem('canvasx.snap') !== '0')
  const [autosave, setAutosave] = useState(() => localStorage.getItem('canvasx.autosave') !== '0')
  const [updBusy, setUpdBusy] = useState(false)
  const [updMsg, setUpdMsg] = useState('')
  const [updUrl, setUpdUrl] = useState('')
  const doCheckUpdate = async () => {
    setUpdBusy(true); setUpdMsg(''); setUpdUrl('')
    try {
      const r = await checkForUpdate()
      setUpdMsg(r.message)
      if (r.status === 'error') setUpdUrl(r.downloadUrl)
    } finally { setUpdBusy(false) }
  }
  return (
    <div className="settings-grid">
      <aside className="settings-side">
        <div className="sx">更多设置</div>
        <div className="cli-flag">外观 / 语言 / 工作流</div>
      </aside>
      <div className="settings-main">
        <section className="card">
          <h2>外观</h2>
          <div className="row tight">
            <button className={`btn ${theme === 'dark' ? 'btn-primary' : ''}`} onClick={() => onTheme('dark')}>🌙 暗黑</button>
            <button className={`btn ${theme === 'light' ? 'btn-primary' : ''}`} onClick={() => onTheme('light')}>☀ 明亮</button>
          </div>
        </section>
        <section className="card">
          <h2>语言</h2>
          <div className="row tight">
            <button className={`btn ${lang === 'zh' ? 'btn-primary' : ''}`} onClick={() => onLang('zh')}>🌐 中文</button>
            <button className={`btn ${lang === 'en' ? 'btn-primary' : ''}`} onClick={() => onLang('en')}>🌐 English</button>
          </div>
        </section>
        <section className="card">
          <h2>工作流设置</h2>
          <label className="checkline">
            <input type="checkbox" checked={snap} onChange={e => { setSnap(e.target.checked); localStorage.setItem('canvasx.snap', e.target.checked ? '1' : '0') }} />
            画布网格吸附（16px）
          </label>
          <label className="checkline">
            <input type="checkbox" checked={autosave} onChange={e => { setAutosave(e.target.checked); localStorage.setItem('canvasx.autosave', e.target.checked ? '1' : '0') }} />
            自动保存画布到本机
          </label>
          <p className="muted small" style={{ marginTop: 8 }}>节点默认参数（模型 / 尺寸）在画布右侧检查器里改，改动随画布一起保存。</p>
        </section>
        <section className="card">
          <h2>项目主页 / 教程</h2>
          <div className="row tight">
            <button className="btn" onClick={() => void shell.open('https://github.com/UGooTo/CanvasX')}>打开 GitHub</button>
            <button className="btn" onClick={() => void shell.open('https://github.com/UGooTo/CanvasX/tree/main/docs')}>阅读文档</button>
          </div>
        </section>
        <section className="card">
          <h2>版本更新</h2>
          <div className="row tight">
            <button className="btn" disabled={updBusy} onClick={() => void doCheckUpdate()}>
              {updBusy ? '检查中…' : '检查更新'}
            </button>
          </div>
          {updMsg && <p className="muted small" style={{ marginTop: 8 }}>{updMsg}</p>}
          {updUrl && (
            <button className="btn" style={{ marginTop: 8 }} onClick={() => void shell.open(updUrl)}>
              前往下载页面手动更新 ↗
            </button>
          )}
          <p className="muted small" style={{ marginTop: 8 }}>更新源为 GitHub Release；安装只替换程序文件，本地资源与 API Key 保留。无法联网时请点上方按钮手动下载。</p>
        </section>
      </div>
    </div>
  )
}

/* ── 账号 ───────────────────────────────────────────────── */
function AccountTab({ me, config, onChanged }: { me: Me | null; config: AppConfig | null; onChanged: () => void }) {
  const [status, setStatus] = useState('idle')
  const [msg, setMsg] = useState('')
  const [name, setName] = useState(me?.name || '')
  const [avatar, setAvatar] = useState(me?.avatar || '')

  useEffect(() => { setName(me?.name || ''); setAvatar(me?.avatar || '') }, [me])

  const login = async () => {
    setMsg(''); setStatus('pending')
    try {
      const r = await api.post<{ authorize_url: string }>('/auth/login/start', {})
      await shell.open(r.authorize_url)
      setMsg('已打开浏览器，完成授权后会自动回到这里…')
      const started = Date.now()
      const timer = window.setInterval(async () => {
        try {
          const s = await api.get<{ status: string; error: string; logged_in: boolean }>('/auth/login/status')
          if (s.status === 'ok' || s.logged_in) {
            window.clearInterval(timer); setStatus('ok'); setMsg('登录成功'); onChanged()
          } else if (s.status === 'error') {
            window.clearInterval(timer); setStatus('error'); setMsg(s.error || '登录失败')
          } else if (Date.now() - started > 150000) {
            window.clearInterval(timer); setStatus('idle'); setMsg('登录超时，请重试')
          }
        } catch { /* 忽略瞬时错误 */ }
      }, 1200)
    } catch (e) { setStatus('error'); setMsg(String((e as Error).message || e)) }
  }

  const logout = async () => {
    try { await api.post('/auth/logout', {}); setMsg('已退出登录'); onChanged() }
    catch (e) { setMsg(String((e as Error).message || e)) }
  }

  const saveProfile = async () => {
    try { await api.post('/me/profile', { name, avatar }); setMsg('资料已更新'); onChanged() }
    catch (e) { setMsg(String((e as Error).message || e)) }
  }

  return (
    <div className="settings-grid">
      <aside className="settings-side">
        <div className="sx">账号</div>
        <div className="cli-flag">{me?.logged_in ? '已登录' : '未登录'}</div>
      </aside>
      <div className="settings-main">
        <section className="card">
          <h2>在线账号 <span className="tag">Casdoor · 公开客户端（无 client_secret）</span></h2>
          {!me?.logged_in ? (
            <>
              <p className="muted small">登录与注册都在浏览器完成，授权后会自动回到应用。</p>
              <div className="row tight" style={{ marginTop: 12 }}>
                <button className="btn btn-primary" onClick={() => void login()} disabled={status === 'pending'}>
                  {status === 'pending' ? '等待浏览器授权…' : '登录'}
                </button>
                <button className="btn" onClick={() => void shell.open(config?.casdoor.signup_url || 'https://auth.ugooto.cn/signup/canvasx')}>
                  注册新账号
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="row" style={{ alignItems: 'center' }}>
                <div className="avatar">{avatar ? <img src={avatar} alt="" /> : (me.name || 'U').slice(0, 1)}</div>
                <div>
                  <b>{me.name || me.sub}</b>
                  <div className="muted small">{me.email || '未绑定邮箱'} · {me.dev ? '本机模式' : '云端账号'}</div>
                </div>
                <button className="btn" style={{ marginLeft: 'auto' }} onClick={() => void logout()}>退出登录</button>
              </div>
              <div className="divider" />
              <div className="row">
                <div className="field"><label className="label">昵称</label>
                  <input className="input" value={name} onChange={e => setName(e.target.value)} /></div>
                <div className="field"><label className="label">头像地址</label>
                  <input className="input" value={avatar} onChange={e => setAvatar(e.target.value)} placeholder="https://…" /></div>
              </div>
              <button className="btn btn-primary" onClick={() => void saveProfile()}>保存资料</button>
            </>
          )}
          {msg && <div className="note" style={{ marginTop: 12 }}>{msg}</div>}
        </section>
        <section className="card">
          <h2>说明</h2>
          <p className="muted small">
            本版本只做账号的登录 / 注册 / 昵称头像管理，不做钱包、积分与扣费。
            登录令牌保存在本进程内存，退出应用即失效。
          </p>
        </section>
      </div>
    </div>
  )
}
