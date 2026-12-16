import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, shell } from '../api/client'

type Tab = 'mine' | 'online'

type LibItem = {
  id: string; kind: string; title: string; prompt?: string; promptRole?: string
  groupId?: string | null; tags?: string[]; source?: string
  media?: { assetId?: string; url?: string }
}
type LibDoc = { version: number; items: LibItem[]; groups: { id: string; name: string }[] }

type OnlineAsset = {
  id: string; kind: string; title: string; category: string; tags: string[]; prompt: string
  sourceUrl: string; license: string; thumbUrl?: string; imageUrl?: string
  demoUrl?: string; demoText?: string
  voice?: { voiceId: string; language: string; gender: string; ageGroup: string }
}

const KINDS = [
  { key: 'all', label: '全部' }, { key: 'image', label: '图片' }, { key: 'video', label: '视频' },
  { key: 'prompt', label: '提示词' }, { key: 'workflow', label: '工作流' },
  { key: 'reference', label: '关联素材' }, { key: 'audio', label: '音频' },
  { key: 'ecommerce', label: '电商专类' },
]
const ONLINE_KINDS = [
  { key: 'all', label: '全部素材' }, { key: 'portrait', label: '角色' },
  { key: 'costume', label: '服装' }, { key: 'pose', label: '姿势' },
  { key: 'voice', label: '音色' }, { key: 'ecommerce', label: '电商素材' },
]

/* 电商素材：5 套提示词模板 + 17 条平台规格（数据来自 /templates 与 /platform-presets） */
type EcomTpl = { id: string; name: string; category: string; content: string; variables: string }
type EcomPreset = { id: string; platform: string; shot_type: string; width: number; height: number; ratio: string; background: string }

/* 音色筛选枚举（拆解规范 3）：未命中映射原样显示 */
const VOICE_GENDERS = [
  { v: '', l: '全部性别' }, { v: 'Male', l: '男声' }, { v: 'Female', l: '女声' }, { v: 'Character', l: '角色音色' },
]
const VOICE_AGES = [
  { v: '', l: '全部年龄' }, { v: 'Child', l: '儿童' }, { v: 'Youth', l: '青年' },
  { v: 'Adult', l: '成年' }, { v: 'Elder', l: '老年' }, { v: 'N/A', l: '不限年龄' },
]

export default function AssetsPage({ initial }: { initial: 'mine' | 'online' }) {
  const [tab, setTab] = useState<Tab>(initial)
  useEffect(() => setTab(initial), [initial])
  return (
    <div className="assets-page">
      <div className="lib-switch">
        <button className={tab === 'mine' ? 'on' : ''} onClick={() => setTab('mine')}>我的资产库</button>
        <button className={tab === 'online' ? 'on' : ''} onClick={() => setTab('online')}>在线资产库</button>
      </div>
      {tab === 'mine' ? <MineLibrary /> : <OnlineLibrary />}
    </div>
  )
}

/* ── 我的资产库 ─────────────────────────────────────────── */
function MineLibrary() {
  const [doc, setDoc] = useState<LibDoc>({ version: 0, items: [], groups: [] })
  const [kind, setKind] = useState('all')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [editing, setEditing] = useState<LibItem | null>(null)
  const [genOpen, setGenOpen] = useState(false)
  const [genPrompt, setGenPrompt] = useState('')
  const [genSize, setGenSize] = useState('1024x1024')
  const [genBusy, setGenBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    const d = await api.get<LibDoc>('/asset-library').catch(() => ({ version: 1, items: [] as LibItem[], groups: [] }))
    setDoc(d)
  }, [])
  useEffect(() => { void load() }, [load])

  // 计数必须在 kind 过滤之前算（总纲红线 #1）
  const counts = useMemo(() => {
    const m: Record<string, number> = { all: doc.items.length }
    for (const it of doc.items) m[it.kind] = (m[it.kind] || 0) + 1
    return m
  }, [doc])

  const visible = useMemo(() => {
    let list = doc.items
    const ql = q.trim().toLowerCase()
    if (ql) list = list.filter(i => (i.title + (i.prompt || '') + (i.tags || []).join(' ')).toLowerCase().includes(ql))
    if (kind !== 'all') list = list.filter(i => i.kind === kind)
    return list
  }, [doc, q, kind])

  const save = async (items: LibItem[]) => {
    setBusy(true); setMsg('')
    try {
      const d = await api.put<LibDoc>('/asset-library', { version: doc.version, items, groups: doc.groups })
      setDoc(d)
    } catch (e) {
      setMsg(String((e as Error).message || e))
      void load()
    } finally { setBusy(false) }
  }

  const newPrompt = async () => {
    const it: LibItem = { id: `p-${Date.now().toString(36)}`, kind: 'prompt', title: '未命名提示词', prompt: '', source: 'user' }
    const items = [it, ...doc.items]
    await save(items)
    setEditing(it)
  }

  const del = async (id: string) => {
    if (!window.confirm('删除这条资产？不会影响画布中的引用。')) return
    await save(doc.items.filter(i => i.id !== id))
  }

  const onPick = async (f: File) => {
    setMsg('')
    const buf = new Uint8Array(await f.arrayBuffer())
    let bin = ''; const CH = 0x8000
    for (let i = 0; i < buf.length; i += CH) bin += String.fromCharCode(...buf.subarray(i, i + CH))
    try {
      const r = await api.post<{ asset: { id: string } }>('/assets', { name: f.name, data_base64: btoa(bin), mime: f.type || 'image/png' })
      const it: LibItem = { id: `img-${Date.now().toString(36)}`, kind: 'image', title: f.name, media: { assetId: r.asset.id }, source: 'user' }
      await save([it, ...doc.items])
      setMsg('已上传')
    } catch (e) { setMsg(String((e as Error).message || e)) }
  }

  const genAsset = async () => {
    if (!genPrompt.trim()) { setMsg('请先输入生成提示词'); return }
    setGenBusy(true); setMsg('生成中…')
    try {
      const r = await api.post<{ asset: { id: string } }>('/generate-asset', { prompt: genPrompt, size: genSize })
      const it: LibItem = { id: `img-${Date.now().toString(36)}`, kind: 'image', title: '生成资产', media: { assetId: r.asset.id }, source: 'app' }
      await save([it, ...doc.items])
      setMsg('已生成并入库'); setGenOpen(false); setGenPrompt('')
    } catch (e) { setMsg(String((e as Error).message || e)) }
    finally { setGenBusy(false) }
  }

  const saveEdit = async () => {
    if (!editing) return
    await save(doc.items.map(i => i.id === editing.id ? editing : i))
    setEditing(null)
  }

  return (
    <>
      <div className="assets-head">
        <div>
          <div className="eyebrow">ASSET LIBRARY</div>
          <h1 className="big">我的资产库</h1>
          <div className="muted small">● 全部资产 · {counts.all || 0} 项资产</div>
        </div>
        <div className="row tight">
          <input className="input" style={{ width: 180 }} placeholder="搜索名称、标签…" value={q} onChange={e => setQ(e.target.value)} />
          <button className="btn" onClick={() => setGenOpen(true)}>✦ 生成资产</button>
          <button className="btn btn-primary" onClick={() => fileRef.current?.click()}>⬆ 上传素材</button>
          <input ref={fileRef} type="file" accept="image/*" style={{ display: 'none' }}
            onChange={e => { const f = e.target.files?.[0]; if (f) void onPick(f); e.target.value = '' }} />
          <button className="btn" onClick={() => void newPrompt()}>＋ 新建</button>
        </div>
      </div>

      <div className="kind-tabs">
        {KINDS.map(k => (
          <button key={k.key} className={kind === k.key ? 'on' : ''} onClick={() => setKind(k.key)}>
            {k.label} <span className="cnt">{counts[k.key] || 0}</span>
          </button>
        ))}
      </div>
      <div className="status-line">{visible.length} 项资产 {msg && <span className="muted">· {msg}</span>}</div>

      <div className="asset-grid">
        {visible.map(it => (
          <div className="asset-card" key={it.id}>
            <div className="card-top">
              {it.kind === 'prompt' && <span className="badge">PROMPT</span>}
              {it.kind === 'workflow' && <span className="badge">WORKFLOW</span>}
              {it.kind === 'image' && <span className="badge">IMAGE</span>}
              {it.kind === 'ecommerce' && <span className="badge">ECOM</span>}
              {!['prompt', 'workflow', 'image', 'ecommerce'].includes(it.kind) && <span className="badge">{it.kind.toUpperCase()}</span>}
            </div>
            <div className="card-title">{it.title || '未命名'}</div>
            {it.prompt && <div className="card-body">{it.prompt.slice(0, 160)}</div>}
            {it.kind === 'image' && it.media?.assetId && <AssetThumb id={it.media.assetId} />}
            {it.kind === 'reference' && it.media?.url && <img src={it.media.url} alt="" loading="lazy" className="card-media" onError={e => (e.currentTarget.style.display = 'none')} />}
            <div className="card-foot">
              <span className="muted small">{it.source === 'system' ? '系统' : it.source === 'app' ? '应用' : '我'}</span>
              <span className="spacer" />
              <button className="btn" style={{ padding: '2px 8px' }} onClick={() => setEditing(it)}>编辑</button>
              <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void del(it.id)}>删除</button>
            </div>
          </div>
        ))}
      </div>
      {!visible.length && <div className="muted small" style={{ padding: 40, textAlign: 'center' }}>
        还没有{kind === 'all' ? '' : KINDS.find(k => k.key === kind)?.label}资产，点右上角「新建」或「上传素材」添加。</div>}

      {genOpen && (
        <div className="modal-mask" onClick={() => setGenOpen(false)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <h3>生成资产</h3>
            <label className="label">提示词</label>
            <textarea className="textarea" rows={5} value={genPrompt} onChange={e => setGenPrompt(e.target.value)} placeholder="描述要生成的图片…" />
            <label className="label" style={{ marginTop: 12 }}>尺寸</label>
            <select className="select" value={genSize} onChange={e => setGenSize(e.target.value)}>
              {['1024x1024', '1340x1785', '800x800', '750x2000'].map(sz => <option key={sz} value={sz}>{sz}</option>)}
            </select>
            <div className="row tight" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setGenOpen(false)}>取消</button>
              <button className="btn btn-primary" disabled={genBusy} onClick={() => void genAsset()}>{genBusy ? '生成中…' : '生成并入库'}</button>
            </div>
          </div>
        </div>
      )}

      {editing && (
        <div className="modal-mask" onClick={() => setEditing(null)}>
          <div className="modal" onClick={e => e.stopPropagation()}>
            <h3>编辑资产</h3>
            <label className="label">标题</label>
            <input className="input" value={editing.title} onChange={e => setEditing({ ...editing, title: e.target.value })} />
            {(editing.kind === 'prompt' || editing.kind === 'workflow' || editing.kind === 'ecommerce') && (
              <>
                <label className="label" style={{ marginTop: 12 }}>内容</label>
                <textarea className="textarea" rows={6} value={editing.prompt || ''} onChange={e => setEditing({ ...editing, prompt: e.target.value })} />
              </>
            )}
            <div className="row tight" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setEditing(null)}>取消</button>
              <button className="btn btn-primary" onClick={() => void saveEdit()}>保存</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function AssetThumb({ id }: { id: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    void api.get<{ mime: string; base64: string }>(`/assets/${id}/data`)
      .then(d => setSrc(`data:${d.mime};base64,${d.base64}`)).catch(() => setSrc(''))
  }, [id])
  if (!src) return <div className="thumb-miss">…</div>
  return <img src={src} alt="" className="card-media" />
}

/* ── 音色卡（拆解规范 5.2 逐层照实现）────────────────────────── */
const VOICE_BARS = [12, 20, 14, 30, 22, 36, 18, 26, 40, 24, 16, 32, 22, 36, 28, 18, 38, 26, 14, 32, 22, 40, 18, 28, 36, 20, 30, 16, 24, 12]

function fmt(sec: number) {
  if (!isFinite(sec) || sec < 0) return '0:00'
  const m = Math.floor(sec / 60)
  const s = Math.floor(sec % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

/** base64 → Blob（音色样音走 IPC 取回，桌面壳里没有可直连的 URL/端口） */
function b64ToBlob(b64: string, mime: string): Blob {
  const bin = atob(b64)
  const len = bin.length
  const buf = new Uint8Array(len)
  for (let i = 0; i < len; i++) buf[i] = bin.charCodeAt(i)
  return new Blob([buf], { type: mime || 'audio/mpeg' })
}

function VoiceAssetCard({ a, favSet, busy, playingRef, onFav, onToCanvas }: {
  a: OnlineAsset; favSet: Set<string>; busy: boolean
  playingRef: React.MutableRefObject<HTMLAudioElement | null>
  onFav: () => void; onToCanvas: () => void
}) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const blobRef = useRef('')
  const [st, setSt] = useState<'idle' | 'pending' | 'playing' | 'failed'>('idle')
  const [cur, setCur] = useState(0)
  const [dur, setDur] = useState(0)
  const [failMsg, setFailMsg] = useState('')
  const sub = [a.category, ...(a.tags || [])].filter(Boolean).join(' · ')
  /* 样音懒加载：点播放才拉一次（preload=none 的等价效果，不预取整页音频） */
  const ensureSrc = useCallback(async () => {
    if (blobRef.current) return blobRef.current
    if (a.demoUrl && !a.demoUrl.startsWith('/')) { blobRef.current = a.demoUrl; return blobRef.current }
    const r = await api.get<{ base64: string; mime: string }>(`/online-assets/${a.id}/sample`)
    if (!r.base64) throw new Error('后端未返回音频数据')
    blobRef.current = URL.createObjectURL(b64ToBlob(r.base64, r.mime))
    return blobRef.current
  }, [a.id, a.demoUrl])

  const stop = useCallback(() => {
    const el = audioRef.current
    if (!el) return
    el.pause()
    el.currentTime = 0
    if (playingRef.current === el) playingRef.current = null
    setSt('idle'); setCur(0)
  }, [playingRef])

  /** 播放（含二次兜底：blob 被 CSP 拦时改走 data: 直出，最后才报失败） */
  const startWith = useCallback(async (el: HTMLAudioElement, url: string) => {
    el.src = url
    el.load()
    await el.play()
  }, [])

  const play = useCallback(async () => {
    const el = audioRef.current
    if (!el) return
    if (st === 'playing') { stop(); return }
    // 试听互斥：先停掉别卡
    if (playingRef.current && playingRef.current !== el) {
      const other = playingRef.current
      other.pause(); other.currentTime = 0
      other.dispatchEvent(new Event('voice-stop'))
    }
    setSt('pending'); setFailMsg('')
    try {
      const url = await ensureSrc()
      try {
        await startWith(el, url)
      } catch (firstErr) {
        // 兜底 1：blob: 被拦（旧版 CSP）→ 直接用 data: URL 再试一次
        const r2 = await api.get<{ base64: string; mime: string }>(`/online-assets/${a.id}/sample`)
        await startWith(el, `data:${r2.mime || 'audio/mpeg'};base64,${r2.base64}`)
        setFailMsg('')
        void firstErr
      }
      playingRef.current = el
      setSt('playing')
    } catch (err) {
      const name = (err as { name?: string }).name || ''
      if (name === 'AbortError') { setSt('idle'); return }
      setSt('failed')
      setFailMsg(String((err as Error).message || name || '未知错误'))
    }
  }, [st, stop, playingRef, ensureSrc, startWith, a.id])

  useEffect(() => {
    const el = audioRef.current
    if (!el) return
    const onStop = () => { setSt('idle'); setCur(0) }
    const onEnd = () => { setSt('idle'); setCur(0); if (playingRef.current === el) playingRef.current = null }
    el.addEventListener('voice-stop', onStop)
    el.addEventListener('ended', onEnd)
    return () => {
      el.removeEventListener('voice-stop', onStop)
      el.removeEventListener('ended', onEnd)
      // 卸载即停（拆解规范 5.2.2）
      if (!el.paused) el.pause()
      if (playingRef.current === el) playingRef.current = null
      if (blobRef.current) { URL.revokeObjectURL(blobRef.current); blobRef.current = '' }
    }
  }, [playingRef])

  const progress = dur > 0 ? (cur / dur) * 100 : 0
  const playedBar = Math.floor((progress / 100) * VOICE_BARS.length)

  return (
    <div className={`asset-card voice-card ${st === 'playing' ? 'playing' : ''} ${st === 'failed' ? 'failed' : ''}`}>
      <div className="voice-head">
        <div className="voice-ico">♪</div>
        <div className="voice-head-txt">
          <div className="card-title" title={`${a.title} · ${a.voice?.voiceId || ''}`}>{a.title}</div>
          <div className="muted small">{sub || '音色'}</div>
        </div>
      </div>
      <div className="voice-play">
        <audio ref={audioRef} preload="none"
          onTimeUpdate={e => setCur(e.currentTarget.currentTime)}
          onDurationChange={e => setDur(e.currentTarget.duration)}
          onError={() => setSt(s => (s === 'pending' || s === 'playing' ? 'failed' : s))} />
        <button className={`voice-btn ${st === 'playing' ? 'on' : ''} ${st === 'pending' ? 'pending' : ''}`}
          onClick={() => void play()}
          aria-label={st === 'playing' ? `暂停 ${a.title}` : st === 'failed' ? `重试试听 ${a.title}` : `试听 ${a.title}`}
          aria-pressed={st === 'playing'} aria-busy={st === 'pending'}>
          {st === 'pending' ? '◌' : st === 'playing' ? 'Ⅱ' : '▶'}
        </button>
        <div className="voice-bars" aria-hidden="true">
          {VOICE_BARS.map((h, i) => (
            <span key={i} className={i < playedBar ? 'passed' : ''} style={{ height: h }} />
          ))}
        </div>
        <div className="voice-time">
          {dur > 0 ? `${fmt(cur)} / ${fmt(dur)}` : '试听'}
        </div>
      </div>
      {st === 'failed' && <div className="voice-fail" role="alert">{failMsg ? `音频加载失败：${failMsg}` : '音频加载失败，点击播放重试'}</div>}
      <div className="card-foot">
        <button className="btn" style={{ padding: '2px 8px' }} onClick={onFav} title={favSet.has(a.id) ? '已收藏到「我的资产库」，可在音频分组查看' : '收藏'}>
          {favSet.has(a.id) ? '已收藏' : '♡ 收藏'}
        </button>
        <button className="btn btn-primary" style={{ padding: '2px 8px' }} onClick={onToCanvas} disabled={busy} title="发送到画布（音频节点）">
          {busy ? '合成中…' : '▣ 发到画布'}
        </button>
      </div>
    </div>
  )
}

/* ── 在线资产库 ─────────────────────────────────────────── */
function OnlineLibrary() {
  const [kind, setKind] = useState('all')
  const [q, setQ] = useState('')
  const [voiceGender, setVoiceGender] = useState('')
  const [voiceAge, setVoiceAge] = useState('')
  const [assets, setAssets] = useState<OnlineAsset[]>([])
  const [total, setTotal] = useState(0)
  const [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(false)
  const [meta, setMeta] = useState<{ source: string; license: string; metadataOnly: boolean } | null>(null)
  const [preview, setPreview] = useState('')
  const [favSet, setFavSet] = useState<Set<string>>(new Set())
  const [voiceBusy, setVoiceBusy] = useState('')
  const sentinel = useRef<HTMLDivElement>(null)
  const seq = useRef(0)
  /* 试听互斥：父组件持当前在播引用，新播放前 pause 旧的（拆解规范 5.2/坑 5） */
  const playingRef = useRef<HTMLAudioElement | null>(null)
  /* 电商素材：模板 + 平台规格 + 发到画布 */
  const [ecomTpls, setEcomTpls] = useState<EcomTpl[]>([])
  const [ecomPresets, setEcomPresets] = useState<EcomPreset[]>([])
  const [ecomBusy, setEcomBusy] = useState('')
  /* 平台规格切换：每个平台组内独立切换 商品主图 / 详情图（shot_type 归类） */
  const [platTab, setPlatTab] = useState<Record<string, 'main' | 'detail'>>({})
  const [ecomFavs, setEcomFavs] = useState<Set<string>>(new Set())

  useEffect(() => {
    if (kind !== 'ecommerce') return
    api.get<{ templates: EcomTpl[] }>('/templates').then(r => setEcomTpls(r.templates || [])).catch(() => setEcomTpls([]))
    api.get<{ presets: EcomPreset[] }>('/platform-presets').then(r => setEcomPresets(r.presets || [])).catch(() => setEcomPresets([]))
  }, [kind])

  const MAIN_TYPES = ['商品主图', '竖版主图', '主图 MAIN', '服装主图', '第5张白底图']
  const PLATFORMS_ORDER = ['拼多多', 'Temu', 'TikTok Shop', '抖音小店', '亚马逊', '淘宝', '京东', '微信小店']
  /* 按平台分组（保持预设顺序），每组内再按 主图/详情 归类 */
  const platformGroups = useMemo(() => PLATFORMS_ORDER
    .map(plat => ({ plat, items: ecomPresets.filter(p => p.platform === plat) }))
    .filter(g => g.items.length > 0), [ecomPresets])
  /* 平台分组内切 tab：主图 = MAIN_TYPES 命中，详情 = 其余（副图/详情长图等） */
  const tabItems = (items: EcomPreset[], tab: 'main' | 'detail') => tab === 'main'
    ? items.filter(p => MAIN_TYPES.includes(p.shot_type))
    : items.filter(p => !MAIN_TYPES.includes(p.shot_type))

  const fav = async (a: OnlineAsset) => {
    try {
      await api.post(`/online-assets/${a.id}/import`, { destination: 'favorites' })
      setFavSet(prev => new Set(prev).add(a.id))
    } catch { /* 提示可忽略 */ }
  }

  /* 音色发送到画布：落 audio-asset 节点素材（在画布打开时由 CanvasWorkspace 轮询插入） */
  const voiceToCanvas = async (a: OnlineAsset) => {
    setVoiceBusy(a.id)
    try {
      const r = await api.post<{ ok: boolean; asset: { id: string; mime: string }; voice: { voiceId: string; title: string } }>(
        `/online-assets/${a.id}/canvas`, { title: a.title, voice_id: a.voice?.voiceId || '', position: {} })
      if (r.ok && r.asset) {
        localStorage.setItem('canvasx.voice-drop',
          JSON.stringify({ assetId: r.asset.id, mime: r.asset.mime, title: r.voice?.title || a.title, voiceId: r.voice?.voiceId || '', ts: Date.now() }))
        window.alert(`音色「${r.voice?.title || a.title}」已生成音频素材，打开画布即自动放置到中心。`)
      }
    } catch (e) { window.alert(`发送失败：${String((e as Error).message || e)}`) }
    finally { setVoiceBusy('') }
  }

  /* 电商模板发到画布：落 prompt 节点（挂起标记，画布轮询插入） */
  const ecomToCanvas = async (tpl: EcomTpl) => {
    setEcomBusy(tpl.id)
    try {
      const text = tpl.content.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => `【${k}】`)
      localStorage.setItem('canvasx.ecom-drop',
        JSON.stringify({ kind: 'prompt', title: tpl.name, text, ts: Date.now() }))
      window.alert(`模板「${tpl.name}」已准备好，打开画布即自动放置提示词节点（变量保留为【占位】）。`)
    } finally { setEcomBusy('') }
  }

  /* 电商模板收藏到「我的资产库」电商专类（幂等） */
  const ecomFav = async (tpl: EcomTpl) => {
    setEcomBusy(tpl.id)
    try {
      await api.post(`/templates/${tpl.id}/favorite`, {})
      setEcomFavs(prev => new Set(prev).add(tpl.id))
      window.alert(`模板「${tpl.name}」已收藏到「我的资产库 → 电商专类」。`)
    } catch (e) { window.alert(`收藏失败：${String((e as Error).message || e)}`) }
    finally { setEcomBusy('') }
  }

  const fetchPage = useCallback(async (reset: boolean) => {
    setLoading(true)
    const s = ++seq.current
    const off = reset ? 0 : offset
    try {
      const vg = kind === 'voice' ? `&voiceGender=${encodeURIComponent(voiceGender)}&voiceAge=${encodeURIComponent(voiceAge)}` : ''
      const r = await api.get<{ assets: OnlineAsset[]; total: number; source: string; license: string; metadataOnly: boolean; warning?: string }>(
        `/online-assets/catalog?kind=${kind === 'all' ? '' : kind}&q=${encodeURIComponent(q)}&offset=${off}&limit=48${vg}`)
      if (s !== seq.current) return
      setAssets(prev => reset ? r.assets : [...prev, ...r.assets])
      setTotal(r.total); setOffset(off + r.assets.length)
      setMeta({ source: r.source, license: r.license, metadataOnly: r.metadataOnly })
    } catch { /* 忽略 */ }
    finally { if (s === seq.current) setLoading(false) }
  }, [kind, q, offset, voiceGender, voiceAge])

  useEffect(() => { if (kind !== 'ecommerce') void fetchPage(true) }, [kind, q, voiceGender, voiceAge]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = sentinel.current
    if (!el) return
    const io = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting && assets.length < total && !loading) void fetchPage(false)
    }, { rootMargin: '320px' })
    io.observe(el)
    return () => io.disconnect()
  }, [assets.length, total, loading, fetchPage])

  return (
    <>
      <div className="assets-head">
        <div>
          <div className="eyebrow">ONLINE COLLECTION</div>
          <h1 className="big">在线资产库</h1>
          <div className="muted small">浏览角色、服装、姿势与音色参考（元数据模式，版权归原作者，只展示索引与原站链接，不批量下载图片）。</div>
        </div>
        <div className="row tight">
          <button className="btn" onClick={() => void shell.open(meta?.source || 'https://github.com/anhao/ai-pose-gallery-zh')}>图片素材来源</button>
          <button className="btn" onClick={() => { setOffset(0); void fetchPage(true) }}>刷新目录</button>
        </div>
      </div>

      <div className="kind-tabs">
        {ONLINE_KINDS.map(k => (
          <button key={k.key} className={kind === k.key ? 'on' : ''} onClick={() => { setKind(k.key); setOffset(0) }}>{k.label}</button>
        ))}
        <span className="spacer" />
        <input className="input" style={{ width: 200 }} placeholder="搜索名称、标签、音色 ID…" value={q}
          onChange={e => { setQ(e.target.value); setOffset(0) }} />
      </div>

      {kind === 'voice' && (
        <div className="voice-filters">
          <select className="select" value={voiceGender} onChange={e => { setVoiceGender(e.target.value); setOffset(0) }}>
            {VOICE_GENDERS.map(g => <option key={g.v} value={g.v}>{g.l}</option>)}
          </select>
          <select className="select" value={voiceAge} onChange={e => { setVoiceAge(e.target.value); setOffset(0) }}>
            {VOICE_AGES.map(g => <option key={g.v} value={g.v}>{g.l}</option>)}
          </select>
        </div>
      )}

      {kind === 'ecommerce' && (
        <div className="ecom-panel">
          <section className="ecom-sec">
            <h3>提示词模板 <span className="tag">{ecomTpls.length} 套 · 发到画布自动生成提示词节点 · 收藏进入「我的资产库 → 电商专类」</span></h3>
            <div className="asset-grid">
              {ecomTpls.map(t => (
                <div className="asset-card ecom-tpl" key={t.id}>
                  <div className="card-top"><span className="badge">模板</span><span className="badge">{t.category}</span></div>
                  <div className="card-title">{t.name}</div>
                  <div className="card-body">{t.content}</div>
                  <div className="card-foot">
                    <span className="muted small">变量：{(t.variables || '').replace(/[\[\]"]/g, '').split(',').join(' / ') || '无'}</span>
                    <span className="spacer" />
                    <button className="btn" style={{ padding: '2px 8px' }} disabled={ecomBusy === t.id} onClick={() => void ecomFav(t)}>
                      {ecomFavs.has(t.id) ? '已收藏' : '♡ 收藏'}
                    </button>
                    <button className="btn btn-primary" style={{ padding: '2px 8px' }} disabled={ecomBusy === t.id} onClick={() => void ecomToCanvas(t)}>
                      {ecomBusy === t.id ? '准备中…' : '发到画布'}
                    </button>
                  </div>
                </div>
              ))}
              {!ecomTpls.length && <div className="muted small">模板加载中…</div>}
            </div>
          </section>

          <section className="ecom-sec">
            <h3 className="spec-head">平台图片规格 <span className="tag">{ecomPresets.length} 条 · 8 大平台</span></h3>
            <div className="plat-groups">
              {platformGroups.map(g => {
                const tab = platTab[g.plat] ?? 'main'
                const items = tabItems(g.items, tab)
                return (
                  <div className="plat-group" key={g.plat}>
                    <div className="plat-head">
                      <span className="plat-name">{g.plat}</span>
                      <div className="spec-tabs" role="tablist">
                        <button role="tab" aria-selected={tab === 'main'} className={`spec-tab ${tab === 'main' ? 'on' : ''}`}
                          onClick={() => setPlatTab(prev => ({ ...prev, [g.plat]: 'main' }))}>商品主图</button>
                        <button role="tab" aria-selected={tab === 'detail'} className={`spec-tab ${tab === 'detail' ? 'on' : ''}`}
                          onClick={() => setPlatTab(prev => ({ ...prev, [g.plat]: 'detail' }))}>详情图</button>
                      </div>
                    </div>
                    {items.length ? (
                      <div className="asset-grid ecom-presets">
                        {items.map(p => (
                          <div className="asset-card" key={p.id}>
                            <div className="card-top"><span className="badge">{p.shot_type}</span></div>
                            <div className="card-title size">
                              {p.shot_type.includes('详情') || p.ratio.includes('固定宽')
                                ? <>{p.width} × ≥{p.height}<span className="muted small">（宽 {p.width} 固定，高可调）</span></>
                                : <>{p.width} × {p.height}</>}
                            </div>
                            <div className="card-body">比例 {p.ratio} · {p.background}</div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="muted small plat-empty">该平台暂无此分类的预设规格。</div>
                    )}
                  </div>
                )
              })}
              {!ecomPresets.length && <div className="muted small">规格加载中…</div>}
            </div>
          </section>

          <section className="card ecom-src">
            <h2>电商素材源 <span className="tag">外部免费图库 · 各自遵守许可</span></h2>
            <p className="muted small">以下为可商用的开源/免费电商图库，点击直达原站，图片不上传、不打包。</p>
            <div className="grid three" style={{ marginTop: 12 }}>
              {[
                { n: 'Unsplash', u: 'https://unsplash.com/', d: '通用免费图库，Unsplash License' },
                { n: 'Pexels', u: 'https://www.pexels.com/', d: '免费图片与视频，Pexels License' },
                { n: 'Burst（Shopify）', u: 'https://burst.shopify.com/', d: '电商向免费图库' },
                { n: 'Pixabay', u: 'https://pixabay.com/', d: '免费图片/插画/矢量' },
                { n: 'Kaboompics', u: 'https://kaboompics.com/', d: '免费生活方式与产品图' },
                { n: 'Foodiesfeed', u: 'https://www.foodiesfeed.com/', d: '免费美食摄影' },
              ].map(x => (
                <a className="tile" key={x.n} href={x.u} target="_blank" rel="noreferrer"
                  style={{ textDecoration: 'none', color: 'var(--text)' }}>
                  <b>{x.n}</b>
                  <div className="muted small" style={{ marginTop: 4 }}>{x.d}</div>
                </a>
              ))}
            </div>
          </section>
        </div>
      )}

      {kind !== 'ecommerce' && (
        <div className="status-line">{total} 项 · 已加载 {assets.length} 项</div>
      )}

      {kind !== 'ecommerce' && (
        <>
          <div className="asset-grid">
            {assets.map(a => (
              a.kind === 'voice'
                ? <VoiceAssetCard key={a.id} a={a} favSet={favSet} busy={voiceBusy === a.id}
                    playingRef={playingRef} onFav={() => void fav(a)} onToCanvas={() => void voiceToCanvas(a)} />
                : (
              <div className="asset-card" key={a.id}>
                {a.thumbUrl && <img src={a.thumbUrl} alt="" loading="lazy" className="card-media online-thumb"
                  onClick={() => setPreview(a.imageUrl || a.thumbUrl || '')}
                  onError={e => (e.currentTarget.style.display = 'none')} />}
                <div className="card-top"><span className="badge">{a.kind}</span><span className="badge">{a.category}</span>{favSet.has(a.id) && <span className="badge ok">已收藏</span>}</div>
                <div className="card-title">{a.title}</div>
                <div className="card-body">{a.prompt?.slice(0, 80)}</div>
                <div className="card-foot">
                  <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void fav(a)}>{favSet.has(a.id) ? '已收藏' : '收藏'}</button>
                  <button className="btn" style={{ padding: '2px 8px' }} onClick={() => void shell.open(a.imageUrl || a.sourceUrl)}>下载</button>
                </div>
              </div>
                )
            ))}
          </div>
          <div ref={sentinel} style={{ height: 1 }} />
          {preview && <div className="modal-mask" onClick={() => setPreview('')}><div className="modal wide" onClick={e => e.stopPropagation()}><img src={preview} alt="" style={{ width: '100%', borderRadius: 8 }} /></div></div>}
          {!assets.length && !loading && <div className="muted small" style={{ padding: 40, textAlign: 'center' }}>没有匹配的素材，试试换个关键词或分类。</div>}
          {assets.length < total && (
            <div style={{ textAlign: 'center', padding: 16 }}>
              <button className="btn" disabled={loading} onClick={() => void fetchPage(false)}>
                {loading ? '加载中…' : '加载更多'}
              </button>
            </div>
          )}
        </>
      )}
    </>
  )
}
