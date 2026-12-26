/** 贴纸图定制 · 阶段 2：标准设计图确认 + 场景套图设置（场景数 / 场景提示 / 应用载体）。 */
import { useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import ActivityFeed from './ActivityFeed'
import LabelImage from './LabelImage'
import UsageBadge from './UsageBadge'
import { labelApi } from './api'
import { categoryDisplay, loadSceneHistory, pushSceneHistory, removeSceneHistory } from './store'
import type { LabelDesign, LabelEvent, LabelJob, LabelMeta, LabelRenderConfig } from './types'

interface Props {
  job: LabelJob
  meta: LabelMeta
  actionBusy: boolean
  events: LabelEvent[]
  onToggleSelect: (design: LabelDesign) => void
  onRegenerateDesign: (design: LabelDesign) => void
  onStartRender: (cfg: LabelRenderConfig) => void
  onBackInput: () => void
  onShowResult?: () => void
  onCancel: () => void
  onNew: () => void
  onNotice?: (msg: string) => void
}

function HistoryTags({ items, activeValue, onPick, onRemove }: {
  items: string[]
  activeValue: string
  onPick: (v: string) => void
  onRemove: (v: string) => void
}) {
  if (!items.length) return null
  return (
    <div className="lb-history-tags">
      <span className="lb-history-label">最近输入</span>
      <div className="lb-history-list">
        {items.map(t => (
          <span key={t} className={`lb-history-tag ${activeValue === t ? 'on' : ''}`}>
            <button type="button" className="lb-history-main" title={t} onClick={() => onPick(t)}>{t}</button>
            <button
              type="button"
              className="lb-history-x"
              title="删除这条历史"
              aria-label={`删除历史：${t}`}
              onClick={() => onRemove(t)}
            >×</button>
          </span>
        ))}
      </div>
    </div>
  )
}

export default function DesignStage({
  job, meta, actionBusy, events, onToggleSelect, onRegenerateDesign, onStartRender,
  onBackInput, onShowResult, onCancel, onNew, onNotice,
}: Props) {
  const [preview, setPreview] = useState<LabelDesign | null>(null)
  const [downloadingId, setDownloadingId] = useState('')
  const sceneMax = meta.limits?.sceneCount?.max || 30
  const sceneMin = meta.limits?.sceneCount?.min || 1
  const scenePresets = useMemo(() => {
    const arr = meta.limits?.sceneCount?.presets
    return arr && arr.length ? arr : [3, 4, 5, 6, 7, 8, 9, 10]
  }, [meta.limits])

  const initScene = Math.min(sceneMax, Math.max(sceneMin, job.sceneCount || 5))
  const [sceneCount, setSceneCount] = useState(initScene)
  const [sceneCustomMode, setSceneCustomMode] = useState(!scenePresets.includes(initScene))
  const [sceneCustomInput, setSceneCustomInput] = useState(String(initScene > 10 ? initScene : 12))
  const [scenePrompt, setScenePrompt] = useState(job.scenePrompt || '')
  const [applyScene, setApplyScene] = useState(job.applyScene || '')
  const defaultFig3 = meta.defaults?.fig3Spec || '48 Pcs ；1.8inch 4.5cm'
  const defaultFig4 = meta.defaults?.fig4Spec || '96 Pcs ；1.8inch 4.5cm'
  const [fig3Spec, setFig3Spec] = useState(job.fig3Spec || defaultFig3)
  const [fig4Spec, setFig4Spec] = useState(job.fig4Spec || defaultFig4)
  const [sceneHistory, setSceneHistory] = useState<string[]>(() => loadSceneHistory('scenePrompt'))
  const [applyHistory, setApplyHistory] = useState<string[]>(() => loadSceneHistory('applyScene'))

  const rememberScenePrompt = (value: string) => {
    if (!value.trim()) return
    setSceneHistory(pushSceneHistory('scenePrompt', value))
  }
  const rememberApplyScene = (value: string) => {
    if (!value.trim()) return
    setApplyHistory(pushSceneHistory('applyScene', value))
  }

  const designs = [...job.designs].sort((a, b) => a.idx - b.idx)
  const okCount = designs.filter(d => d.status === 'ok').length
  const failedCount = designs.filter(d => d.status === 'failed').length
  const activeCount = designs.filter(d => d.status === 'generating' || d.status === 'pending').length
  const selected = designs.filter(d => d.selected && d.status === 'ok')
  const designing = job.stage === 'designing' || (job.running && job.stage === 'designing')
  const busy = designing || job.running === true || designs.some(d => d.status === 'generating')
  const total = job.designCount || designs.length || 0
  const finished = okCount + failedCount
  const percent = total ? Math.round((finished / total) * 100) : 0

  const effectiveSceneCount = Math.min(sceneMax, Math.max(sceneMin, sceneCustomMode
    ? Math.round(Number(sceneCustomInput) || sceneCount || 5)
    : sceneCount))
  const existingSelectedImages = selected.reduce((n, d) => n + (d.images || []).length, 0)

  useEffect(() => {
    if (preview) {
      const now = designs.find(d => d.id === preview.id)
      if (!now) setPreview(null)
    }
  }, [job]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!preview) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPreview(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [preview])

  const regen = (d: LabelDesign) => {
    if (actionBusy) return
    const msg = d.images.length
      ? `重绘第 ${d.idx + 1} 张标准设计图？该款已生成的场景套图将失效并清空。`
      : `重新生成第 ${d.idx + 1} 张标准设计图（约 1 次生图调用）？`
    if (!window.confirm(msg)) return
    onRegenerateDesign(d)
  }

  const downloadHead = async (d: LabelDesign) => {
    const aid = d.assetId || d.masterAssetId
    if (!aid) {
      onNotice?.('该款还没有可下载的贴纸头图')
      return
    }
    if (downloadingId) return
    setDownloadingId(d.id)
    try {
      const data = await labelApi.assetData(aid)
      const now = new Date()
      const pad = (n: number) => String(n).padStart(2, '0')
      const stamp = `${String(now.getFullYear()).slice(2)}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
      const name = `label-head-${job.id.slice(-4)}-${String(d.idx + 1).padStart(2, '0')}-${stamp}.png`
      const path = await invoke<string>('cx_export_file', { name, contentBase64: data.base64 })
      onNotice?.(path ? `已下载贴纸头图：${path}` : '已下载贴纸头图')
    } catch (e) {
      onNotice?.(`下载头图失败：${(e as Error)?.message || e}`)
    } finally {
      setDownloadingId('')
    }
  }

  const pickSceneCount = (value: string) => {
    if (value === 'custom') {
      setSceneCustomMode(true)
      const n = sceneCount > 10 ? sceneCount : 12
      setSceneCount(Math.min(sceneMax, Math.max(sceneMin, n)))
      setSceneCustomInput(String(n))
      return
    }
    const n = Math.min(sceneMax, Math.max(sceneMin, Number(value) || 5))
    setSceneCustomMode(false)
    setSceneCount(n)
    setSceneCustomInput(String(n > 10 ? n : 12))
  }

  const onSceneCustomInput = (raw: string) => {
    setSceneCustomInput(raw)
    const n = Number(raw)
    if (Number.isFinite(n) && raw.trim() !== '') {
      setSceneCount(Math.min(sceneMax, Math.max(sceneMin, Math.round(n))))
    }
  }

  const normalizeSceneCustom = () => {
    if (!sceneCustomMode) return
    const n = Math.min(sceneMax, Math.max(sceneMin, Math.round(Number(sceneCustomInput) || sceneCount || 5)))
    setSceneCount(n)
    setSceneCustomInput(String(n))
  }

  const startRender = () => {
    if (actionBusy || !selected.length) return
    const n = effectiveSceneCount
    const imgCalls = selected.length * n
    const qa = meta.bindings?.vision ? '；仅图3/图4触发智能视觉质检（不自动重绘）' : ''
    const reqParts = [
      scenePrompt.trim() ? `适用场景「${scenePrompt.trim()}」` : '',
      applyScene.trim() ? `应用物料/材质「${applyScene.trim()}」` : '',
    ].filter(Boolean)
    if (!window.confirm(
      `将为已选 ${selected.length} 款各生成 1 张模糊背景主图（本地合成，非纯白底）+ ${n} 张场景图，` +
      `约 ${imgCalls} 次生图调用${qa}。` +
      (reqParts.length ? `\n场景要求：${reqParts.join(' / ')}（生成前由对话模型后台理解）。` : '') +
      (existingSelectedImages > 0 ? `\n将覆盖已选款式现有套图（共 ${existingSelectedImages} 张）并按当前场景设置重新生成。` : '') +
      `\n继续？`,
    )) return
    rememberScenePrompt(scenePrompt)
    rememberApplyScene(applyScene)
    onStartRender({
      sceneCount: n,
      scenePrompt: scenePrompt.trim(),
      applyScene: applyScene.trim(),
      fig3Spec: fig3Spec.trim() || defaultFig3,
      fig4Spec: fig4Spec.trim() || defaultFig4,
      resetExisting: existingSelectedImages > 0,
    })
  }

  const catName = categoryDisplay((job.categories && job.categories.length) ? job.categories : [job.category], meta)
  const canConfigScene = !designing && job.stage !== 'rendering' && designs.length > 0

  return (
    <>
      <div className="lb-card lb-design-head">
        <div>
          <div className="lb-card-title" style={{ marginBottom: 4 }}>
            {designing ? <><span className="lb-spinner lb-spinner-sm" /> 正在生成标准贴纸图</> : '标准贴纸图已生成（模糊背景）· 请勾选并确认要配场景的款式'}
          </div>
          <div className="muted small">
            主题：{job.topic} · 品类「{catName}」 · {job.designCount} 张 · 语言 {job.language}
            {(job.motifs || []).length > 0 && ` · 装饰元素 ${(job.motifs || []).length} 个`}
          </div>
        </div>
        <div className="lb-gen-stats">
          <span>已完成 <b>{okCount}</b>/{total}</span>
          {activeCount > 0 && <span>进行中 <b>{activeCount}</b></span>}
          {failedCount > 0 && <span className="lb-err-text">失败 <b>{failedCount}</b></span>}
          {onShowResult && (
            <button type="button" className="btn" onClick={onShowResult}>查看导图</button>
          )}
          <button type="button" className="btn" onClick={onBackInput} title="返回第一步修改输入；生成中会先取消当前任务">← 上一步</button>
          {busy && (
            <button type="button" className="btn" onClick={onCancel}>取消</button>
          )}
        </div>
      </div>

      {designing && (
        <div className="lb-card" style={{ padding: '14px 16px' }}>
          <div className="progress" style={{ margin: 0 }}><i style={{ width: `${percent}%` }} /></div>
          <div className="muted small" style={{ marginTop: 8 }}>
            {designs.length === 0
              ? '正在分析参考图并策划差异化标准设计图（通常 10–30 秒），随后并行生成…'
              : `标准设计图生成中：已完成 ${okCount} 张${failedCount ? `，失败 ${failedCount} 张` : ''}；失败款不阻塞其他款，可单张重试。`}
          </div>
          <ActivityFeed events={events} job={job} mode="design" />
        </div>
      )}

      {job.error && job.stage !== 'completed' && (
        <div className="lb-alert warn">{job.error}</div>
      )}

      {designing && designs.length === 0 ? (
        <div className="lb-card lb-center">
          <div className="lb-spinner" />
          <div style={{ fontWeight: 600 }}>AI 正在规划 {job.designCount} 张差异化标准贴纸图（带差异化记忆）…</div>
          <div className="muted small">
            {job.styleSummary ? `参考图风格：${job.styleSummary}` : '未提供参考图时按主题与西式审美原创设计'}
          </div>
        </div>
      ) : (
        <div className="lb-design-grid">
          {designs.map(d => {
            const ok = d.status === 'ok' && !!d.assetId
            const active = d.status === 'generating' || d.status === 'pending'
            const spec = d.spec || {}
            const warn = d.qa?.master_warning
            return (
              <div key={d.id} className={`lb-design-card ${d.selected ? 'selected' : ''} ${d.status === 'failed' ? 'failed' : ''}`}>
                <div
                  className={`lb-design-thumb ${ok ? 'clickable' : ''} ${active ? 'is-generating' : ''}`}
                  onClick={ok ? () => setPreview(d) : undefined}
                >
                  {ok ? (
                    <LabelImage assetId={d.assetId || d.masterAssetId} alt={d.title} />
                  ) : (
                    <div className="lb-img-ph">
                      {active && <span className="lb-spinner lb-spinner-sm" />}
                      <span>{d.status === 'failed' ? '生成失败' : 'AI 正在绘制…'}</span>
                      {active && <span className="lb-gen-eta">通常 10–30 秒</span>}
                    </div>
                  )}
                  <span className="lb-design-no">#{d.idx + 1}</span>
                  {d.selected && <span className="lb-design-check">✓</span>}
                  {d.status === 'failed' && <span className="lb-design-badge err">失败</span>}
                  {d.status === 'generating' && <span className="lb-design-badge">生成中</span>}
                </div>
                <div className="lb-design-meta">
                  <div className="lb-design-title" title={d.title}>{d.title || `第 ${d.idx + 1} 款`}</div>
                  {(spec.subject_elements || []).length > 0 && (
                    <div className="lb-elements">
                      {(spec.subject_elements || []).slice(0, 4).map((el, i) => (
                        <span key={i} className="lb-el-chip">{el}</span>
                      ))}
                    </div>
                  )}
                  {spec.label_text && <div className="lb-design-text" title={spec.label_text}>“{spec.label_text}”</div>}
                  {ok && <div className="lb-design-usage"><UsageBadge usage={d.usage} /></div>}
                  {warn && <div className="lb-warn-text">{warn}</div>}
                  {d.error && d.status === 'failed' && <div className="lb-err-text">{d.error}</div>}
                  <div className="lb-design-actions">
                    {ok && (
                      <button
                        type="button"
                        className={`lb-select-btn ${d.selected ? 'on' : ''}`}
                        onClick={() => onToggleSelect(d)}
                      >{d.selected ? '✓ 已确认用于场景' : '确认用于场景'}</button>
                    )}
                    {ok && (
                      <button type="button" className="lb-mini-btn" onClick={() => setPreview(d)}>预览</button>
                    )}
                    {ok && (
                      <button
                        type="button"
                        className="lb-mini-btn"
                        disabled={!!downloadingId || actionBusy}
                        title="直接下载该款标准贴纸头图（模糊背景 800×800 PNG）到本机「下载」文件夹"
                        onClick={() => void downloadHead(d)}
                      >{downloadingId === d.id ? '下载中…' : '下载'}</button>
                    )}
                    <button
                      type="button"
                      className="lb-mini-btn"
                      disabled={actionBusy || busy}
                      onClick={() => regen(d)}
                    >{d.status === 'failed' ? '重试' : '重绘'}</button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {canConfigScene && (
        <div className="lb-card lb-scene-config">
          <div className="lb-scene-config-head">
            <div>
              <div className="lb-card-title" style={{ marginBottom: 2 }}>第二步 · 场景套图设置</div>
              <div className="muted small">
                先在上方勾选并确认标准设计图，再填写适用场景与物料材质；图3 / 图4 规格标注图为必备图，将按下方规格文字优先于其他场景先生成；点底部按钮后才会生成模糊背景主图与场景贴图。
              </div>
            </div>
            <span className="lb-step-pill">手动确认后开始</span>
          </div>
          <div className="lb-scene-grid">
            <div className="field">
              <div className="lb-row-between">
                <label className="label" htmlFor="lb-scene-count" style={{ marginBottom: 0 }}>场景图数量</label>
                <span className="lb-count-badge">{effectiveSceneCount} 张 / 款</span>
              </div>
              <select
                id="lb-scene-count"
                className="select"
                value={sceneCustomMode ? 'custom' : String(sceneCount)}
                onChange={e => pickSceneCount(e.target.value)}
              >
                {scenePresets.map(n => (
                  <option key={n} value={n}>{n} 张</option>
                ))}
                <option value="custom">自定义数量…</option>
              </select>
              {sceneCustomMode && (
                <div className="lb-custom-count-row">
                  <input
                    type="number"
                    className="input lb-custom-count"
                    min={sceneMin}
                    max={sceneMax}
                    step={1}
                    value={sceneCustomInput}
                    aria-label="自定义每款场景图数量"
                    onChange={e => onSceneCustomInput(e.target.value)}
                    onBlur={normalizeSceneCustom}
                  />
                  <span className="muted small">张（{sceneMin}–{sceneMax}）</span>
                </div>
              )}
            </div>
            <div className="field">
              <label className="label" htmlFor="lb-scene-prompt">适用场景（手动输入）</label>
              <input
                id="lb-scene-prompt"
                className="input"
                maxLength={300}
                value={scenePrompt}
                placeholder="例如：客厅、书房、办公室、厨房台面、咖啡馆桌面…"
                onChange={e => setScenePrompt(e.target.value)}
                onBlur={e => rememberScenePrompt(e.target.value)}
              />
              <HistoryTags
                items={sceneHistory}
                activeValue={scenePrompt}
                onPick={setScenePrompt}
                onRemove={v => setSceneHistory(removeSceneHistory('scenePrompt', v))}
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="lb-fig3-spec">图3规格尺寸请填入：</label>
              <input
                id="lb-fig3-spec"
                className="input"
                maxLength={160}
                value={fig3Spec}
                placeholder={defaultFig3}
                onChange={e => setFig3Spec(e.target.value)}
              />
            </div>
            <div className="field">
              <label className="label" htmlFor="lb-fig4-spec">图4规格尺寸请填入：</label>
              <input
                id="lb-fig4-spec"
                className="input"
                maxLength={160}
                value={fig4Spec}
                placeholder={defaultFig4}
                onChange={e => setFig4Spec(e.target.value)}
              />
            </div>
            <div className="field lb-span-2">
              <label className="label" htmlFor="lb-apply-scene">应用物料 / 材质 / 材料（手动输入）</label>
              <input
                id="lb-apply-scene"
                className="input"
                maxLength={300}
                value={applyScene}
                placeholder="例如：贴杯子、书本、信封、礼品盒、牛皮纸袋…（写明物料 / 材质 / 材料）"
                onChange={e => setApplyScene(e.target.value)}
                onBlur={e => rememberApplyScene(e.target.value)}
              />
              <HistoryTags
                items={applyHistory}
                activeValue={applyScene}
                onPick={setApplyScene}
                onRemove={v => setApplyHistory(removeSceneHistory('applyScene', v))}
              />
            </div>
          </div>
          <div className="lb-scene-hint">
            💡 输入后会自动记住最近文字（显示在下方标签，点选免输入、点 × 删除），提交后后台会先用当前对话模型静默理解「适用场景 + 物料材质」再按结果生图。图3 / 图4 为**必备规格标注图**：始终包含在场景数内并**最先生成**（先图3、图4，再生成其余场景）；主体标贴占画面约 3/5，数量文字在画面上方左右居中、尺寸文字在下方左右居中，超大粗体 + 高对比撞色标签，一眼可读。
          </div>
        </div>
      )}

      {canConfigScene && (
        <>
          <div className="lb-footbar">
            <div className="lb-footbar-inner">
              <div className="muted small">
                {busy && !designing ? '正在重绘标准设计图，请稍候… ' : null}
                已确认 <b>{selected.length}</b> 款 · 每款 1 张模糊背景主图 + <b>{effectiveSceneCount}</b> 张场景图
                {effectiveSceneCount >= 2 && ' · 含图3/图4 必备规格标注（优先）'}
                {(job.motifs || []).length > 0 && ` · 装饰元素 ${(job.motifs || []).length} 个`}
                {existingSelectedImages > 0 && <span className="lb-warn-text"> · 已有套图 {existingSelectedImages} 张，重新生成将覆盖</span>}
              </div>
              <div className="lb-actions">
                <button type="button" className="btn" disabled={actionBusy || busy} onClick={onNew}>新建任务</button>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={actionBusy || busy || !selected.length}
                  onClick={startRender}
                >
                  {actionBusy || busy ? '处理中…' : `确认设计图并生成场景套图（${selected.length} 款）`}
                </button>
              </div>
            </div>
          </div>
          <div className="lb-footbar-spacer" aria-hidden="true" />
        </>
      )}

      {preview && (
        <div className="lb-lightbox" onClick={() => setPreview(null)}>
          <button type="button" className="lb-lightbox-close" onClick={() => setPreview(null)}>×</button>
          <div className="lb-lightbox-body" onClick={e => e.stopPropagation()}>
            <div className="lb-lightbox-art square">
              <LabelImage assetId={preview.assetId || preview.masterAssetId} mode="full" alt={preview.title} />
            </div>
            <div className="lb-lightbox-cap">
              #{preview.idx + 1} · {preview.title}
              {preview.spec?.composition ? ` · ${preview.spec.composition}` : ''}
              {preview.spec?.paper ? ` · ${preview.spec.paper}` : ''}
              {preview.spec?.label_text ? ` · ${preview.spec.label_text}` : ''}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
