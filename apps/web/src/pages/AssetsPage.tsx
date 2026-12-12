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
}

const KINDS = [
  { key: 'all', label: '全部' }, { key: 'image', label: '图片' }, { key: 'video', label: '视频' },
  { key: 'prompt', label: '提示词' }, { key: 'workflow', label: '工作流' },
  { key: 'reference', label: '关联素材' }, { key: 'audio', label: '音频' },
]
const ONLINE_KINDS = [
  { key: 'all', label: '全部素材' }, { key: 'portrait', label: '角色' },
  { key: 'costume', label: '服装' }, { key: 'pose', label: '姿势' },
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
              {!['prompt', 'workflow', 'image'].includes(it.kind) && <span className="badge">{it.kind.toUpperCase()}</span>}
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
            {(editing.kind === 'prompt' || editing.kind === 'workflow') && (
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

/* ── 在线资产库 ─────────────────────────────────────────── */
function OnlineLibrary() {
  const [kind, setKind] = useState('all')
  const [q, setQ] = useState('')
  const [assets, setAssets] = useState<OnlineAsset[]>([])
  const [total, setTotal] = useState(0)
  const [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(false)
  const [meta, setMeta] = useState<{ source: string; license: string; metadataOnly: boolean } | null>(null)
  const [preview, setPreview] = useState('')
  const [favSet, setFavSet] = useState<Set<string>>(new Set())
  const sentinel = useRef<HTMLDivElement>(null)
  const seq = useRef(0)

  const fav = async (a: OnlineAsset) => {
    try {
      await api.post(`/online-assets/${a.id}/import`, { destination: 'favorites' })
      setFavSet(prev => new Set(prev).add(a.id))
    } catch { /* 提示可忽略 */ }
  }

  const fetchPage = useCallback(async (reset: boolean) => {
    setLoading(true)
    const s = ++seq.current
    const off = reset ? 0 : offset
    try {
      const r = await api.get<{ assets: OnlineAsset[]; total: number; source: string; license: string; metadataOnly: boolean; warning?: string }>(
        `/online-assets/catalog?kind=${kind === 'all' ? '' : kind}&q=${encodeURIComponent(q)}&offset=${off}&limit=48`)
      if (s !== seq.current) return
      setAssets(prev => reset ? r.assets : [...prev, ...r.assets])
      setTotal(r.total); setOffset(off + r.assets.length)
      setMeta({ source: r.source, license: r.license, metadataOnly: r.metadataOnly })
    } catch { /* 忽略 */ }
    finally { if (s === seq.current) setLoading(false) }
  }, [kind, q, offset])

  useEffect(() => { void fetchPage(true) }, [kind, q]) // eslint-disable-line react-hooks/exhaustive-deps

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
          <div className="muted small">浏览角色、服装与姿势参考（元数据模式，版权归原作者，只展示索引与原站链接，不批量下载图片）。</div>
        </div>
        <div className="row tight">
          <button className="btn" onClick={() => void shell.open(meta?.source || 'https://github.com/anhao/ai-pose-gallery-zh')}>图片素材来源</button>
          <button className="btn" onClick={() => { setOffset(0); void fetchPage(true) }}>刷新目录</button>
        </div>
      </div>

      <div className="kind-tabs">
        {ONLINE_KINDS.map(k => (
          <button key={k.key} className={kind === k.key ? 'on' : ''} onClick={() => setKind(k.key)}>{k.label}</button>
        ))}
        <span className="spacer" />
        <input className="input" style={{ width: 200 }} placeholder="搜索名称、标签、姿势…" value={q}
          onChange={e => { setQ(e.target.value); setOffset(0) }} />
      </div>

      <div className="status-line">{total} 项 · 已加载 {assets.length} 项</div>

      <div className="asset-grid">
        {assets.map(a => (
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

      <section className="card">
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
    </>
  )
}
