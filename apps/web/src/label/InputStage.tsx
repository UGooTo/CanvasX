/** 标贴套图 · 阶段 1：参考图 + 主题/补充要求 + 数量/尺寸。 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { errText, labelApi } from './api'
import {
  categoryDisplay, categoryToken, clearDraft, defaultCategoryLibrary, defaultMotifLibrary,
  loadCategoryLibrary, loadMotifLibrary, motifToken, saveCategoryLibrary, saveDraft, saveMotifLibrary,
} from './store'
import LabelImage from './LabelImage'
import type { LabelDraft, LabelJob, LabelMeta, LabelMotifItem } from './types'

interface Props {
  meta: LabelMeta
  initial: LabelDraft
  hasJob: boolean
  editJobId?: string
  onCreated: (job: LabelJob) => void
  onCancel: () => void
}

async function fileToBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer())
  let bin = ''
  const CH = 0x8000
  for (let i = 0; i < buf.length; i += CH) bin += String.fromCharCode(...buf.subarray(i, i + CH))
  return btoa(bin)
}

export default function InputStage({ meta, initial, hasJob, editJobId, onCreated, onCancel }: Props) {
  const [topic, setTopic] = useState(initial.topic)
  const [promptExtra, setPromptExtra] = useState(initial.promptExtra)
  const initialCategories = (initial.categories && initial.categories.length
    ? initial.categories
    : [initial.category || meta.defaults.category || 'spice']).filter(Boolean)
  const [categories, setCategories] = useState<string[]>(initialCategories)
  const [categoryLibrary, setCategoryLibrary] = useState<LabelMotifItem[]>(() => {
    const lib = loadCategoryLibrary(meta)
    const extra = initialCategories
      .filter(tok => !lib.some(c => categoryToken(c) === tok))
      .map(tok => ({ id: `custom:${tok}`, name: tok, builtin: false }))
    return [...lib, ...extra]
  })
  const [customCategory, setCustomCategory] = useState('')
  const [language, setLanguage] = useState(initial.language)
  const [designCount, setDesignCount] = useState(Math.min(100, Math.max(1, initial.designCount || 1)))
  const [customCountMode, setCustomCountMode] = useState((initial.designCount || 1) > 10)
  const [customCountInput, setCustomCountInput] = useState(String((initial.designCount || 1) > 10 ? initial.designCount : 12))
  const [motifs, setMotifs] = useState<string[]>(initial.motifs || [])
  const [motifLibrary, setMotifLibrary] = useState<LabelMotifItem[]>(() => {
    const lib = loadMotifLibrary(meta)
    const extra = (initial.motifs || [])
      .filter(tok => !lib.some(m => motifToken(m) === tok))
      .map(tok => ({ id: `custom:${tok}`, name: tok, builtin: false }))
    return [...lib, ...extra]
  })
  const [customMotif, setCustomMotif] = useState('')
  const [shape, setShape] = useState<'round' | 'square'>(initial.shape === 'square' ? 'square' : 'round')
  const outputSize = '800x800'
  const [refIds, setRefIds] = useState<string[]>(initial.referenceAssetIds.slice(0, 4))
  const [uploading, setUploading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [err, setErr] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerLoading, setPickerLoading] = useState(false)
  const [pickerErr, setPickerErr] = useState('')
  const [pickerAssets, setPickerAssets] = useState<{ id: string; name: string }[]>([])

  const primaryCategory = useMemo(
    () => categories.find(t => meta.categories.some(c => c.id === t)) || 'other',
    [categories, meta],
  )

  useEffect(() => {
    saveDraft({
      topic, promptExtra, category: primaryCategory, categories, language, designCount,
      sceneCount: meta.defaults.sceneCount || 5, outputSize, motifs, shape, referenceAssetIds: refIds,
    })
  }, [topic, promptExtra, primaryCategory, categories, language, designCount, outputSize, motifs, shape, refIds, meta.defaults.sceneCount])

  /* meta 到达后校正选项 */
  useEffect(() => {
    if (!meta.languages.some(l => l.id === language)) setLanguage(meta.defaults.language)
    setDesignCount(c => Math.min(100, Math.max(1, c)))
  }, [meta]) // eslint-disable-line react-hooks/exhaustive-deps

  const persistMotifLibrary = (next: LabelMotifItem[]) => {
    setMotifLibrary(next)
    saveMotifLibrary(next)
  }

  const toggleMotif = (token: string) => {
    setMotifs(prev => (prev.includes(token) ? prev.filter(x => x !== token) : [...prev, token]))
  }

  const addCustomMotif = () => {
    const name = customMotif.trim().slice(0, 40)
    if (!name) return
    if (motifLibrary.some(m => motifToken(m) === name || m.name === name)) {
      setCustomMotif('')
      return
    }
    const item: LabelMotifItem = { id: `custom:${Date.now().toString(36)}`, name, builtin: false }
    persistMotifLibrary([...motifLibrary, item])
    setMotifs(prev => (prev.includes(name) ? prev : [...prev, name]))
    setCustomMotif('')
  }

  const removeMotif = (m: LabelMotifItem) => {
    const token = motifToken(m)
    persistMotifLibrary(motifLibrary.filter(x => x.id !== m.id))
    setMotifs(prev => prev.filter(x => x !== token))
  }

  const resetMotifLibrary = () => {
    const defaults = defaultMotifLibrary(meta)
    persistMotifLibrary(defaults)
    const allowed = new Set(defaults.map(m => m.id))
    setMotifs(prev => prev.filter(tok => allowed.has(tok)))
  }

  /* ── 目标品类：可选、可多选、可自定义增删（与装饰元素一致，本地持久化） ── */
  const persistCategoryLibrary = (next: LabelMotifItem[]) => {
    setCategoryLibrary(next)
    saveCategoryLibrary(next)
  }

  const toggleCategory = (token: string) => {
    setCategories(prev => (prev.includes(token) ? prev.filter(x => x !== token) : [...prev, token]))
  }

  const addCustomCategory = () => {
    const name = customCategory.trim().slice(0, 40)
    if (!name) return
    if (categoryLibrary.some(c => categoryToken(c) === name || c.name === name)) {
      setCustomCategory('')
      return
    }
    const item: LabelMotifItem = { id: `custom:${Date.now().toString(36)}`, name, builtin: false }
    persistCategoryLibrary([...categoryLibrary, item])
    setCategories(prev => (prev.includes(name) ? prev : [...prev, name]))
    setCustomCategory('')
  }

  const removeCategory = (c: LabelMotifItem) => {
    const token = categoryToken(c)
    persistCategoryLibrary(categoryLibrary.filter(x => x.id !== c.id))
    setCategories(prev => prev.filter(x => x !== token))
  }

  const resetCategoryLibrary = () => {
    const defaults = defaultCategoryLibrary(meta)
    persistCategoryLibrary(defaults)
    const allowed = new Set(defaults.map(c => c.id))
    setCategories(prev => prev.filter(tok => allowed.has(tok)))
  }

  const onPickCount = (value: string) => {
    if (value === 'custom') {
      setCustomCountMode(true)
      const n = designCount > 10 ? designCount : 12
      setDesignCount(n)
      setCustomCountInput(String(n))
      return
    }
    const n = Math.min(100, Math.max(1, Number(value) || 1))
    setCustomCountMode(false)
    setDesignCount(n)
    setCustomCountInput(String(n > 10 ? n : 12))
  }

  const onCustomCountInput = (raw: string) => {
    setCustomCountInput(raw)
    const n = Number(raw)
    if (Number.isFinite(n) && raw.trim() !== '') {
      setDesignCount(Math.min(100, Math.max(1, Math.round(n))))
    }
  }

  const normalizeCustomCount = () => {
    if (!customCountMode) return
    const n = Math.min(100, Math.max(1, Math.round(Number(customCountInput) || designCount || 1)))
    setDesignCount(n)
    setCustomCountInput(String(n))
  }

  const catName = useMemo(() => categoryDisplay(categories, meta), [categories, meta])

  const onFiles = async (files: FileList | null) => {
    if (!files || !files.length) return
    const remain = 4 - refIds.length
    if (remain <= 0) {
      setErr('参考图最多 4 张')
      return
    }
    const picked = Array.from(files).filter(f => f.type.startsWith('image/')).slice(0, remain)
    if (!picked.length) {
      setErr('请选择图片文件')
      return
    }
    setUploading(true)
    setErr('')
    try {
      const ids: string[] = []
      for (const f of picked) {
        const b64 = await fileToBase64(f)
        const r = await labelApi.uploadAsset(f.name, f.type || 'image/png', b64)
        ids.push(r.asset.id)
      }
      setRefIds(prev => [...prev, ...ids].slice(0, 4))
      if (files.length > picked.length) setErr(`参考图最多 4 张，已添加 ${picked.length} 张`)
    } catch (e) {
      setErr(errText(e))
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const openPicker = async () => {
    setPickerOpen(true)
    setPickerLoading(true)
    setPickerErr('')
    try {
      const r = await labelApi.listAssets(36)
      const imgs = (r.assets || []).map(row => {
        let m: { mime?: string; name?: string } = {}
        try { m = JSON.parse(row.meta || '{}') } catch { /* ignore */ }
        const mime = m.mime || ''
        return {
          id: row.id,
          name: m.name || '素材',
          isImage: mime.startsWith('image/') || row.kind === 'result' || row.kind === 'source',
        }
      }).filter(x => x.isImage).slice(0, 18).map(({ id, name }) => ({ id, name }))
      setPickerAssets(imgs)
    } catch (e) {
      setPickerErr(errText(e))
    } finally {
      setPickerLoading(false)
    }
  }

  const togglePick = (id: string) => {
    if (refIds.includes(id)) {
      setRefIds(refIds.filter(x => x !== id))
      setPickerErr('')
      return
    }
    if (refIds.length >= 4) {
      setPickerErr('参考图最多选 4 张')
      return
    }
    setPickerErr('')
    setRefIds([...refIds, id])
  }

  const submit = async () => {
    const t = topic.trim()
    if (!t) {
      setErr('请填写主题 / 品类，例如「香料 / 调味料」')
      return
    }
    if (uploading) {
      setErr('参考图上传中，请稍候')
      return
    }
    const count = Math.min(100, Math.max(1, customCountMode
      ? Math.round(Number(customCountInput) || designCount || 1)
      : designCount))
    const draft: LabelDraft = {
      topic: t, promptExtra: promptExtra.trim(), category: primaryCategory, categories, language,
      designCount: count, sceneCount: meta.defaults.sceneCount || 5, outputSize,
      motifs, shape, referenceAssetIds: refIds,
    }
    if (editJobId && !window.confirm('修改后将清空当前任务现有的设计图与套图并重新生成（已生成素材仍保留在资产库），继续？')) {
      return
    }
    setSubmitting(true)
    setErr('')
    try {
      const job = editJobId
        ? await labelApi.reviseJob(editJobId, draft)
        : await labelApi.createJob(draft)
      clearDraft()
      onCreated(job)
    } catch (e) {
      setErr(errText(e))
    } finally {
      setSubmitting(false)
    }
  }

  const models = meta.bindings || { image: '', chat: '', vision: '' }

  return (
    <>
      <div className="lb-two-col">
        <div className="lb-card">
          <div className="lb-card-title">主题与补充要求</div>

          <div className="field">
            <label className="label" htmlFor="lb-topic">主题 / 品类</label>
            <input
              id="lb-topic"
              className="input"
              placeholder="例如：香料 / 调味料、手作香薰、咖啡茶饮…"
              value={topic}
              maxLength={120}
              onChange={e => setTopic(e.target.value)}
            />
          </div>

          <div className="field">
            <div className="lb-row-between">
              <label className="label" htmlFor="lb-extra" style={{ marginBottom: 0 }}>
                补充要求（对应你直接发给 AI 的那句话）
              </label>
              <button
                type="button"
                className="lb-mini-btn"
                onClick={() => {
                  setPromptExtra(meta.promptExample)
                  if (!topic.trim()) setTopic('香料 / 调味料')
                }}
              >填入客户示例</button>
            </div>
            <textarea
              id="lb-extra"
              className="textarea lb-textarea"
              rows={4}
              placeholder={meta.promptExample}
              value={promptExtra}
              maxLength={2000}
              onChange={e => setPromptExtra(e.target.value)}
            />
            <div className="lb-row-between">
              <span className="muted small">可写风格、审美、避免同质化、主体元素等；参考图会自动附加</span>
              <span className="muted small">{promptExtra.length}/2000</span>
            </div>
          </div>

          <div className="field">
            <div className="lb-row-between">
              <div className="label">目标品类（可选 · 多选 · 可自定义增删，用于匹配主体元素与场景库）</div>
              <span className="muted small">已选 {categoryLibrary.filter(c => categories.includes(categoryToken(c))).length} · 共 {categoryLibrary.length} 个</span>
            </div>
            <div className="lb-motif-list lb-category-list">
              {categoryLibrary.map(c => {
                const token = categoryToken(c)
                const on = categories.includes(token)
                return (
                  <span key={c.id} className={`lb-motif-item ${on ? 'on' : ''}`}>
                    <button
                      type="button"
                      className="lb-motif-main"
                      aria-pressed={on}
                      onClick={() => toggleCategory(token)}
                    >{on ? '✓ ' : ''}{c.name}</button>
                    <button
                      type="button"
                      className="lb-motif-x"
                      title={`删除品类「${c.name}」`}
                      aria-label={`删除品类：${c.name}`}
                      onClick={() => removeCategory(c)}
                    >×</button>
                  </span>
                )
              })}
              {categoryLibrary.length === 0 && <span className="muted small">已清空，可添加自定义品类或恢复默认</span>}
            </div>
            <div className="lb-motif-add">
              <input
                className="input"
                maxLength={40}
                value={customCategory}
                placeholder="自定义目标品类，如：宠物用品 / 数码配件 / 手作饰品…"
                aria-label="自定义目标品类"
                onChange={e => setCustomCategory(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustomCategory() } }}
              />
              <button type="button" className="lb-mini-btn" onClick={addCustomCategory}>＋ 添加品类</button>
              <button type="button" className="lb-mini-btn" onClick={resetCategoryLibrary} title="恢复默认 8 个目标品类">恢复默认</button>
            </div>
            <div className="muted small" style={{ marginTop: 6 }}>
              默认：香料 / 调味料、咖啡 / 茶饮、烘焙 / 甜点、护肤 / 美妆、香薰 / 蜡烛、文具 / 手账、手工 / 礼品、其它 / 通用；可多选，点 × 删除，自定义品类会写入提示词并自动记住。
            </div>
          </div>

          <div className="field">
            <div className="lb-row-between">
              <div className="label">装饰元素（可选 · 多选 · 可自定义增删）</div>
              <span className="muted small">已选 {motifLibrary.filter(m => motifs.includes(motifToken(m))).length} · 共 {motifLibrary.length} 个</span>
            </div>
            <div className="lb-motif-list">
              {motifLibrary.map(m => {
                const token = motifToken(m)
                const on = motifs.includes(token)
                return (
                  <span key={m.id} className={`lb-motif-item ${on ? 'on' : ''}`}>
                    <button
                      type="button"
                      className="lb-motif-main"
                      aria-pressed={on}
                      onClick={() => toggleMotif(token)}
                    >{on ? '✓ ' : ''}{m.name}</button>
                    <button
                      type="button"
                      className="lb-motif-x"
                      title={`删除装饰元素「${m.name}」`}
                      aria-label={`删除装饰元素：${m.name}`}
                      onClick={() => removeMotif(m)}
                    >×</button>
                  </span>
                )
              })}
              {motifLibrary.length === 0 && <span className="muted small">已清空，可添加自定义装饰元素或恢复默认</span>}
            </div>
            <div className="lb-motif-add">
              <input
                className="input"
                maxLength={40}
                value={customMotif}
                placeholder="自定义装饰元素，如：蝴蝶 / 雪花 / 丝带 / Holly…"
                aria-label="自定义装饰元素"
                onChange={e => setCustomMotif(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustomMotif() } }}
              />
              <button type="button" className="lb-mini-btn" onClick={addCustomMotif}>＋ 添加元素</button>
              <button type="button" className="lb-mini-btn" onClick={resetMotifLibrary} title="恢复默认的 10 个装饰元素">恢复默认</button>
            </div>
            <div className="muted small" style={{ marginTop: 6 }}>
              默认：欧式花纹、权杖、飞鸟、皇冠、月桂叶、盾徽、藤蔓、星芒、太阳纹、羽饰；点 × 可删除，自定义元素会写入标准设计图提示词并自动记住。
            </div>
          </div>

          <div className="lb-param-grid">
            <div className="field">
              <label className="label">标贴文字语言</label>
              <select className="select" value={language} onChange={e => setLanguage(e.target.value)}>
                {meta.languages.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label className="label">生图分辨率（全局固定）</label>
              <div className="lb-static-pill">800 × 800 成品（上游 1024×1024 生图后本地压回，全部设计图 / 场景图 / 模糊背景主图统一）</div>
            </div>
            <div className="field">
              <div className="lb-row-between">
                <label className="label" htmlFor="lb-design-count" style={{ marginBottom: 0 }}>标准设计图数量</label>
                <span className="lb-count-badge">{designCount} 张</span>
              </div>
              <select
                id="lb-design-count"
                className="select"
                value={customCountMode ? 'custom' : String(designCount)}
                onChange={e => onPickCount(e.target.value)}
              >
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => (
                  <option key={n} value={n}>{n} 张</option>
                ))}
                <option value="custom">自定义数量…</option>
              </select>
              {customCountMode && (
                <div className="lb-custom-count-row">
                  <input
                    type="number"
                    className="input lb-custom-count"
                    min={1}
                    max={100}
                    step={1}
                    value={customCountInput}
                    aria-label="自定义标准设计图数量"
                    onChange={e => onCustomCountInput(e.target.value)}
                    onBlur={normalizeCustomCount}
                  />
                  <span className="muted small">张（1–100）</span>
                </div>
              )}
            </div>
            <div className="field">
              <label className="label">贴纸形状（默认圆形）</label>
              <div className="lb-seg lb-shape-seg" role="group" aria-label="贴纸形状">
                <button
                  type="button"
                  className={shape === 'round' ? 'on' : ''}
                  aria-pressed={shape === 'round'}
                  onClick={() => setShape('round')}
                >● 圆形（默认）</button>
                <button
                  type="button"
                  className={shape === 'square' ? 'on' : ''}
                  aria-pressed={shape === 'square'}
                  onClick={() => setShape('square')}
                >■ 方形（备选）</button>
              </div>
            </div>
          </div>
        </div>

        <div className="lb-side">
          <div className="lb-card">
            <div className="lb-card-title">
              参考标贴图 <span className="muted small">可选 · 最多 4 张（首张为主参考）</span>
            </div>
            <div className="lb-refs">
              {refIds.map((id, i) => (
                <div key={id} className="lb-ref">
                  <LabelImage assetId={id} alt="参考图" />
                  {i === 0 && <span className="lb-ref-main">主参考</span>}
                  <button
                    type="button"
                    className="lb-ref-x"
                    title="移除"
                    onClick={() => setRefIds(prev => prev.filter(x => x !== id))}
                  >×</button>
                </div>
              ))}
              {refIds.length < 4 && (
                <button
                  type="button"
                  className="lb-ref-add"
                  disabled={uploading}
                  onClick={() => fileRef.current?.click()}
                >{uploading ? '上传中…' : '＋ 上传'}</button>
              )}
            </div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              style={{ display: 'none' }}
              onChange={e => void onFiles(e.target.files)}
            />
            <div className="lb-row-between" style={{ marginTop: 10 }}>
              <span className="muted small">支持透明底 PNG / JPG，用于保持风格系列感</span>
              <button type="button" className="lb-mini-btn" onClick={() => void openPicker()}>
                从资产库选择
              </button>
            </div>
          </div>

          <div className="lb-card lb-tips">
            <div className="lb-card-title">生成流程</div>
            <ol className="lb-tip-list">
              <li><b>第一步 · 标准设计图</b>：按所选形状（默认圆形 / 可选方形）生成 {designCount} 张标准贴纸图（模糊虚化背景，不含场景与道具），可单张重绘并手动确认；已开启跨任务差异化记忆，自动避开往期款名 / 元素 / 构图 / 字体。</li>
              <li><b>第二步 · 场景套图</b>：确认后填写适用场景与物料材质，每款合成 800 × 800 模糊背景主图（非纯白底）+ 场景贴图，数量 3–10 或自定义；图3 / 图4 为必备规格标注图（始终生成且最先完成，主体占 3/5、上数量下尺寸高对比标注），其余数量生成其他场景。</li>
              <li><b>后台理解</b>：场景生成前由当前对话模型静默理解「适用场景 + 物料材质」，并记忆往期场景避免同质化后再按结果生图。</li>
              <li><b>审核导出</b>：单张重绘、下载、ZIP、发射画布；Temu 草稿箱接口已预留。</li>
            </ol>
            <div className="lb-cost-policy">
              <div className="lb-cost-policy-title">⚡ 省算力标准 {meta.costPolicy?.version || 'v1'}</div>
              <div className="lb-cost-policy-list">
                {(meta.costPolicy?.highlights || [
                  '800×800 全局固定分辨率，模糊背景主图/母版提取本地完成不耗算力',
                  '主参考仅直传 1 张低分辨率；多参考拼版做一次风格分析并缓存',
                  '母版参考每款编码一次复用全部场景',
                  '图3 / 图4 为必备规格标注图（最先完成）；智能质检仅图3 / 图4 启用，不自动重绘',
                ]).map((h, i) => <span key={i}>· {h}</span>)}
              </div>
            </div>
            <div className="lb-model-hint">
              <span>生图模型：{models.image || '未绑定'}</span>
              <span>规划模型：{models.chat || '未绑定（走内置模板）'}</span>
              <span>视觉质检：{models.vision || '未绑定（跳过 QA）'}</span>
            </div>
            {!models.image && (
              <div className="lb-alert err" style={{ marginTop: 8 }}>
                尚未绑定生图模型，请先到「设置 → API 设置」绑定后再开始。
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="lb-footbar">
        <div className="lb-footbar-inner">
          <div className="muted small">
            {catName} · {shape === 'square' ? '方形' : '圆形'}贴纸 · {designCount} 张标准设计图 · 确认后再配场景套图 · 参考图 {refIds.length} 张
          </div>
          <div className="lb-actions">
            {hasJob && <button type="button" className="btn" onClick={onCancel}>返回当前任务</button>}
            <button type="button" className="btn btn-primary" disabled={submitting || uploading} onClick={() => void submit()}>
              {submitting ? '正在提交…' : editJobId ? `重新生成 ${designCount} 张标准设计图` : `开始生成 ${designCount} 张标准设计图`}
            </button>
          </div>
        </div>
      </div>
      <div className="lb-footbar-spacer" aria-hidden="true" />

      {err && <div className="alert err" style={{ marginTop: 12 }}>{err}</div>}

      {pickerOpen && (
        <div className="lb-modal-mask" onClick={() => setPickerOpen(false)}>
          <div className="lb-modal" onClick={e => e.stopPropagation()}>
            <div className="lb-modal-head">
              <b>从资产库选择参考图</b>
              <div className="lb-actions">
                <span className="muted small">已选 {refIds.length}/4</span>
                <button type="button" className="lb-icon-btn" onClick={() => setPickerOpen(false)}>×</button>
              </div>
            </div>
            <div className="lb-modal-body">
              {pickerErr && <div className="lb-err-text" style={{ marginBottom: 10 }}>{pickerErr}</div>}
              {pickerLoading ? (
                <div className="lb-center" style={{ padding: 30 }}>
                  <div className="lb-spinner" /><span className="muted small">加载资产库…</span>
                </div>
              ) : pickerAssets.length ? (
                <div className="lb-asset-grid">
                  {pickerAssets.map(a => {
                    const on = refIds.includes(a.id)
                    return (
                      <button
                        key={a.id}
                        type="button"
                        title={a.name}
                        className={`lb-asset ${on ? 'on' : ''}`}
                        onClick={() => togglePick(a.id)}
                      >
                        <LabelImage assetId={a.id} alt={a.name} loadingText="" />
                        {on && <span className="lb-asset-check">✓</span>}
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div className="muted small" style={{ padding: '24px 0', textAlign: 'center' }}>
                  资产库里还没有图片素材，直接上传即可。
                </div>
              )}
            </div>
            <div className="lb-modal-foot">
              <span className="muted small">点击切换选中</span>
              <button type="button" className="btn btn-primary" onClick={() => setPickerOpen(false)}>完成</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
