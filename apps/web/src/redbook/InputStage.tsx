/** 红绿书 · 阶段 1：输入主题 / 风格 / 页数 / 参考图。 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { errText, redbookApi } from './api'
import { clearDraft, saveDraft } from './store'
import AssetImage from './AssetImage'
import type { RedbookDraft, RedbookMeta, RedbookSession } from './types'

const EXAMPLES = [
  '通勤一周穿搭，小个子显高',
  '出租屋 500 元改造',
  '新手也能做的 3 道减脂晚餐',
  '敏感肌换季护肤避坑',
  '周末两天一夜周边游攻略',
]

interface Props {
  meta: RedbookMeta | null
  initial: RedbookDraft
  hasSession: boolean
  onCreated: (session: RedbookSession) => void
  onCancel: () => void
}

async function fileToBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer())
  let bin = ''
  const CH = 0x8000
  for (let i = 0; i < buf.length; i += CH) bin += String.fromCharCode(...buf.subarray(i, i + CH))
  return btoa(bin)
}

export default function InputStage({ meta, initial, hasSession, onCreated, onCancel }: Props) {
  const minPages = meta?.pageCount.min ?? 2
  const maxPages = meta?.pageCount.max ?? 18
  const styles = useMemo(() => meta?.styles || [], [meta])

  const [topic, setTopic] = useState(initial.topic)
  const [pageCount, setPageCount] = useState(() => clamp(initial.pageCount, minPages, maxPages))
  const [stylePreset, setStylePreset] = useState(initial.stylePreset)
  const [refIds, setRefIds] = useState<string[]>(initial.referenceAssetIds.slice(0, 4))
  const [uploading, setUploading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [err, setErr] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  /* 资产库选择器 */
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerLoading, setPickerLoading] = useState(false)
  const [pickerErr, setPickerErr] = useState('')
  const [pickerAssets, setPickerAssets] = useState<{ id: string; name: string }[]>([])

  /* meta 到达后校正风格与页数 */
  useEffect(() => {
    if (!meta) return
    if (styles.length && !styles.some(s => s.id === stylePreset)) {
      setStylePreset(meta.defaultStyle || styles[0].id)
    }
    setPageCount(c => clamp(c, minPages, maxPages))
  }, [meta, styles, stylePreset, minPages, maxPages])

  /* 草稿持久化（下次打开自动恢复） */
  useEffect(() => {
    saveDraft({ topic, pageCount, stylePreset, referenceAssetIds: refIds })
  }, [topic, pageCount, stylePreset, refIds])

  const currentStyle = styles.find(s => s.id === stylePreset) || null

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
        const r = await redbookApi.uploadAsset(f.name, f.type || 'image/png', b64)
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
      const r = await redbookApi.listAssets(36)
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
      setErr('请先输入主题')
      return
    }
    if (t.length > 500) {
      setErr('主题不能超过 500 字')
      return
    }
    if (uploading) {
      setErr('参考图上传中，请稍候')
      return
    }
    setSubmitting(true)
    setErr('')
    try {
      const session = await redbookApi.createSession({
        topic: t,
        pageCount,
        stylePreset,
        referenceAssetIds: refIds,
      })
      clearDraft()
      onCreated(session)
    } catch (e) {
      setErr(errText(e))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      <div className="rb-two-col">
        <div className="rb-card">
          <div className="rb-card-title">主题与创作方向</div>

          <div className="field">
            <label className="label" htmlFor="rb-topic">这篇图文想讲什么？</label>
            <textarea
              id="rb-topic"
              className="textarea rb-topic"
              placeholder="例如：通勤一周穿搭，小个子显高｜目标读者：155–165cm 上班族女生"
              value={topic}
              maxLength={500}
              onChange={e => setTopic(e.target.value)}
            />
            <div className="rb-row-between">
              <span className="muted small">越具体越好：人群 + 场景 + 痛点 + 结果</span>
              <span className={`small ${topic.length > 480 ? 'rb-warn-text' : 'muted'}`}>{topic.length}/500</span>
            </div>
          </div>

          <div className="field">
            <div className="label">没有灵感？试试这些方向</div>
            <div className="rb-chips">
              {EXAMPLES.map(ex => (
                <button key={ex} type="button" className="rb-chip" onClick={() => setTopic(ex)}>{ex}</button>
              ))}
            </div>
          </div>

          <div className="field">
            <div className="rb-row-between">
              <span className="label" style={{ marginBottom: 0 }}>页数（含封面）</span>
              <span className="rb-count-badge">{pageCount} 页</span>
            </div>
            <input
              type="range"
              className="rb-range"
              min={minPages}
              max={maxPages}
              step={1}
              value={pageCount}
              onChange={e => setPageCount(clamp(Number(e.target.value), minPages, maxPages))}
            />
            <div className="rb-range-marks">
              <span className="muted small">{minPages} 页</span>
              <span className="muted small">建议 4–8 页，信息密度更适合小红书</span>
              <span className="muted small">{maxPages} 页</span>
            </div>
          </div>

          <div className="field" style={{ marginBottom: 0 }}>
            <div className="label">视觉风格</div>
            {styles.length ? (
              <div className="rb-styles">
                {styles.map(s => (
                  <button
                    key={s.id}
                    type="button"
                    className={`rb-style ${stylePreset === s.id ? 'on' : ''}`}
                    onClick={() => setStylePreset(s.id)}
                  >
                    <div className="rb-swatches">
                      {(s.palette || []).slice(0, 5).map((c, i) => (
                        <span key={i} className="rb-swatch" style={{ background: c }} />
                      ))}
                    </div>
                    <b>{s.name}</b>
                    <small>{s.description}</small>
                  </button>
                ))}
              </div>
            ) : (
              <div className="muted small">正在加载风格预设…（未加载时将使用默认清新风格）</div>
            )}
          </div>
        </div>

        <div className="rb-side">
          <div className="rb-card">
            <div className="rb-card-title">
              参考图 <span className="tag muted small">可选 · 最多 4 张</span>
            </div>
            <div className="rb-refs">
              {refIds.map(id => (
                <div key={id} className="rb-ref">
                  <AssetImage assetId={id} alt="参考图" />
                  <button
                    type="button"
                    className="rb-ref-x"
                    title="移除"
                    onClick={() => setRefIds(prev => prev.filter(x => x !== id))}
                  >×</button>
                </div>
              ))}
              {refIds.length < 4 && (
                <button
                  type="button"
                  className="rb-ref-add"
                  onClick={() => fileRef.current?.click()}
                  disabled={uploading}
                >
                  {uploading ? '上传中…' : '＋ 上传'}
                </button>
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
            <div className="rb-row-between" style={{ marginTop: 10 }}>
              <span className="muted small">用于模仿配色、版式与氛围</span>
              <button type="button" className="rb-mini-btn" onClick={() => void openPicker()}>
                从资产库选择
              </button>
            </div>
          </div>

          <div className="rb-card rb-tips">
            <div className="rb-card-title">生成流程</div>
            <ol className="rb-tip-list">
              <li><b>策划大纲</b>：先出封面 + 每页标题、要点与配图建议，可编辑调整。</li>
              <li><b>生成图文</b>：封面优先生成，再以其风格并行生成内容页（建议 3:4 竖图）。</li>
              <li><b>发布与画布</b>：生成标题 / 正文 / 标签，并可将整组图一键发射到画布。</li>
            </ol>
            <div className="rb-tip-note">生成会调用已绑定的对话模型与生图模型，消耗对应算力。</div>
          </div>
        </div>
      </div>

      <div className="rb-footbar">
        <div className="muted small">
          {currentStyle
            ? `预计 ${pageCount} 页 · 风格「${currentStyle.name}」· 参考图 ${refIds.length} 张`
            : `预计 ${pageCount} 页 · 参考图 ${refIds.length} 张`}
        </div>
        <div className="rb-actions">
          {hasSession && <button type="button" className="btn" onClick={onCancel}>返回当前会话</button>}
          <button type="button" className="btn btn-primary" disabled={submitting || uploading} onClick={() => void submit()}>
            {submitting ? '正在提交…' : '✨ 生成大纲'}
          </button>
        </div>
      </div>

      {err && <div className="alert err" style={{ marginTop: 12 }}>{err}</div>}

      {pickerOpen && (
        <div className="rb-modal-mask" onClick={() => setPickerOpen(false)}>
          <div className="rb-modal" onClick={e => e.stopPropagation()}>
            <div className="rb-modal-head">
              <b>从资产库选择参考图</b>
              <div className="rb-actions">
                <span className="muted small">已选 {refIds.length}/4</span>
                <button type="button" className="rb-icon-btn" onClick={() => setPickerOpen(false)}>×</button>
              </div>
            </div>
            <div className="rb-modal-body">
              {pickerErr && <div className="rb-err-text" style={{ marginBottom: 10 }}>{pickerErr}</div>}
              {pickerLoading ? (
                <div className="rb-center" style={{ padding: 30 }}>
                  <div className="rb-spinner" />
                  <span className="muted small">加载资产库…</span>
                </div>
              ) : pickerAssets.length ? (
                <div className="rb-asset-grid">
                  {pickerAssets.map(a => {
                    const on = refIds.includes(a.id)
                    return (
                      <button
                        key={a.id}
                        type="button"
                        className={`rb-asset ${on ? 'on' : ''}`}
                        title={a.name}
                        onClick={() => togglePick(a.id)}
                      >
                        <AssetImage assetId={a.id} alt={a.name} loadingText="" />
                        {on && <span className="rb-asset-check">✓</span>}
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div className="muted small" style={{ padding: '24px 0', textAlign: 'center' }}>
                  资产库里还没有图片素材，先直接上传吧。
                </div>
              )}
            </div>
            <div className="rb-modal-foot">
              <span className="muted small">点击图片切换选中</span>
              <button type="button" className="btn btn-primary" onClick={() => setPickerOpen(false)}>完成</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min
  return Math.min(max, Math.max(min, Math.round(n)))
}
