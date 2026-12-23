import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import LabelBoard from '../label/LabelBoard'
import type { AppConfig, BatchDetail, ModelInfo, Preset, Template } from '../types'

function renderTpl(tpl: string, vars: Record<string, string>): string {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => vars[k] ?? '')
}

const count = (t: string) => t.split('\n').filter(s => s.trim()).length

function IconGrid() {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="7.5" height="7.5" rx="2" />
      <rect x="13.5" y="3" width="7.5" height="7.5" rx="2" />
      <rect x="3" y="13.5" width="7.5" height="7.5" rx="2" />
      <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" />
    </svg>
  )
}

function IconSticker() {
  return (
    <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20.5 12a8.5 8.5 0 1 1-8.5-8.5 8.5 8.5 0 0 1 8.5 8.5Z" />
      <path d="M20.5 12h-4.2a4.3 4.3 0 0 1-4.3-4.3V3.5" />
    </svg>
  )
}

type BatchMode = 'general' | 'label'

/* 工作区（二级导航）配置：后续新增功能只需在此数组追加一项 */
const WORKSPACE_TABS = [
  { id: 'general' as BatchMode, label: '电商批量图', desc: '平台规格 × SKU 批量出图', Icon: IconGrid },
  { id: 'label' as BatchMode, label: '贴纸图定制', desc: '设计稿变体 → 白底 + 场景套图', Icon: IconSticker },
]

/** 批量任务台：工作区二级导航（电商批量图 / 贴纸图定制，可扩展）。 */
export default function BatchBoard(props: { config: AppConfig | null; keyReady: boolean; onNeedKey: () => void }) {
  const [mode, setMode] = useState<BatchMode>(() => {
    try { return localStorage.getItem('canvasx.batch.mode') === 'label' ? 'label' : 'general' } catch { return 'general' }
  })
  const switchMode = (m: BatchMode) => {
    setMode(m)
    try { localStorage.setItem('canvasx.batch.mode', m) } catch { /* ignore */ }
  }
  return (
    <div className="batch-shell">
      <div className="ws-bar" role="tablist" aria-label="批量任务台工作区">
        <div className="ws-head">
          <span className="ws-head-kicker">WORKSPACE</span>
          <span className="ws-head-title">工作区</span>
        </div>
        <span className="ws-sep" aria-hidden="true" />
        <div className="ws-tabs">
          {WORKSPACE_TABS.map(tab => {
            const TabIcon = tab.Icon
            const active = mode === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                className={`ws-tab ${active ? 'on' : ''}`}
                onClick={() => switchMode(tab.id)}
              >
                <span className="ws-tab-ico"><TabIcon /></span>
                <span className="ws-tab-copy">
                  <b>{tab.label}</b>
                  <small>{tab.desc}</small>
                </span>
              </button>
            )
          })}
        </div>
      </div>
      <div className="batch-body">
        {mode === 'label' ? <LabelBoard /> : <GeneralBatch {...props} />}
      </div>
    </div>
  )
}

function GeneralBatch({ config, keyReady, onNeedKey }: {
  config: AppConfig | null
  keyReady: boolean
  onNeedKey: () => void
}) {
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
    void api.get<{ presets: Preset[] }>('/platform-presets').then(r => setPresets(r.presets)).catch(() => {})
    void api.get<{ templates: Template[] }>('/templates').then(r => {
      setTemplates(r.templates)
      if (r.templates[0]) setTemplateId(r.templates[0].id)
    }).catch(() => {})
    if (!keyReady) return
    void api.get<{ models: ModelInfo[] }>('/models?capability=image_sync')
      .then(r => { setModels(r.models); setModelsErr(''); if (r.models[0]) setModel(r.models[0].model_id) })
      .catch(e => setModelsErr(String((e as Error).message || e)))
  }, [keyReady])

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
        if (['reviewing', 'completed', 'exported'].includes(d.batch.status)) stopped.current = true
      } catch (e) { if (!stopped.current) setErr(String((e as Error).message || e)) }
    }
    void tick()
    const t = window.setInterval(() => { if (!stopped.current) void tick() }, 1500)
    return () => { stopped.current = true; window.clearInterval(t) }
  }, [activeId])

  const submit = useCallback(async () => {
    setErr(''); setBusy(true); setDetail(null); setActiveId('')
    const preset = presets.find(p => p.id === presetId)
    const size = preset ? `${preset.width}x${preset.height}` : '1024x1024'
    const tpl = templates.find(t => t.id === templateId)?.content || '{{product}} 电商产品图，{{platform}} {{size}}'
    const items = skuText.split('\n').map(s => s.trim()).filter(Boolean).map((line, i) => {
      const parts = line.split(/[|,，\t]/).map(s => s.trim()).filter(Boolean)
      const sku = parts[0] || `SKU-${String(i + 1).padStart(3, '0')}`
      const desc = parts.slice(1).join(' ') || sku
      return { sku, prompt: renderTpl(tpl, { product: desc, platform, size, selling_points: desc, scene: '简约棚拍' }), params: { size, n: 1 } }
    })
    try {
      const r = await api.post<{ batch_id: string }>('/batches', {
        name: `${platform} 批量出图`, platform, template_id: templateId || null,
        model, capability: 'image_sync', items,
      })
      setActiveId(r.batch_id)
    } catch (e) { setErr(String((e as Error).message || e)) }
    finally { setBusy(false) }
  }, [presets, presetId, templates, templateId, skuText, platform, model])

  const b = detail?.batch

  return (
    <>
      <section className="card hero">
        <h2>批量生成产品图与详情图 <span className="tag">平台规格已内置</span></h2>
        <p>选平台 → 选规格与模型 → 粘贴 SKU 清单 → 一键批量出图，结果落地本地素材库。</p>
      </section>

      {!keyReady && (
        <div className="alert err">
          还没配置算力 Key：没有 Key 无法拉取模型，也无法生图。
          <button className="btn" style={{ marginLeft: 12 }} onClick={onNeedKey}>去填写 API Key</button>
        </div>
      )}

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
                {!models.length && <option value="">（先配 Key 拉取模型）</option>}
                {models.map(m => <option key={m.model_id} value={m.model_id}>{m.model_id}</option>)}
              </select></div>
            <div className="field"><label className="label">提示词模板</label>
              <select className="select" value={templateId} onChange={e => setTemplateId(e.target.value)}>
                {templates.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select></div>
          </div>
          {modelsErr && <div className="note" style={{ marginBottom: 12 }}>模型目录未加载：{modelsErr}</div>}
          <div className="field"><label className="label">SKU 清单（每行一个：<span className="mono">SKU|商品描述</span>）</label>
            <textarea className="textarea" value={skuText} onChange={e => setSkuText(e.target.value)} /></div>
          {err && <div className="alert err">{err}</div>}
          <div className="row tight">
            <button className="btn btn-primary" disabled={busy || !model || !count(skuText)} onClick={() => void submit()}>
              {busy ? '提交中…' : '开始批量生成'}
            </button>
            <span className="muted small">共 {count(skuText)} 个 SKU · 结果写入本地素材库</span>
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
              <div className="row tight">
                <span className={`badge ${b.status === 'reviewing' ? 'ok' : ''}`}>{b.status}</span>
                <span className="muted small">{b.succeeded} 成功 / {b.failed} 失败 / 共 {b.total}</span>
              </div>
              <table>
                <thead><tr><th>SKU</th><th>状态</th><th>结果</th></tr></thead>
                <tbody>
                  {(detail?.items || []).map(it => {
                    let url = ''
                    try { const r = JSON.parse(it.result || '{}'); url = r?.data?.[0]?.url || '' } catch { /* ignore */ }
                    return (
                      <tr key={it.id}>
                        <td className="mono">{it.sku}</td>
                        <td><span className={`badge ${it.status === 'succeeded' ? 'ok' : it.status === 'failed' ? 'err' : ''}`}>{it.status}</span></td>
                        <td>{url ? <img className="thumb" src={url} alt={it.sku} /> : <span className="muted small">{it.error || '处理中…'}</span>}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </>
          ) : <p className="muted small">提交后这里实时显示每个 SKU 的状态与生成图。</p>}
        </section>
      </div>
    </>
  )
}
