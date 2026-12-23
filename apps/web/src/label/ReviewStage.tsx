/** 标贴套图 · 阶段 4：审核导出（每款：白底主图 + 场景贴图，支持 QA 提示、单张重绘、预览、下载、发画布）。 */
import { useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { shell } from '../api/client'
import { errText, labelApi } from './api'
import LabelImage from './LabelImage'
import UsageBadge, { sumUsageText } from './UsageBadge'
import { qaFailed } from './types'
import type { LabelDesign, LabelImageItem, LabelJob, LabelMeta } from './types'

interface Props {
  job: LabelJob
  meta: LabelMeta
  actionBusy: boolean
  onRegenerateImage: (im: LabelImageItem) => void
  onRegenerateDesign: (d: LabelDesign) => void
  onSendCanvas: () => void
  onExportZip: () => void
  onExportFolder: () => void
  onBack: () => void
  onNotice: (msg: string) => void
  onNew: () => void
}

const STATUS_TEXT: Record<string, string> = {
  pending: '待生成',
  generating: '生成中…',
  qa: '质检中…',
  failed: '生成失败',
}

interface FlatImage {
  design: LabelDesign
  image: LabelImageItem
}

export default function ReviewStage({
  job, meta, actionBusy, onRegenerateImage, onRegenerateDesign, onSendCanvas, onExportZip, onExportFolder,
  onBack, onNotice, onNew,
}: Props) {
  const groups = [...job.designs].filter(d => d.images.length > 0).sort((a, b) => a.idx - b.idx)
  const flat: FlatImage[] = useMemo(
    () => groups.flatMap(d => [...d.images].sort((a, b) => a.idx - b.idx)
      .filter(im => im.status === 'ok' && im.assetId)
      .map(im => ({ design: d, image: im }))),
    [job],
  )
  const okImages = flat.length
  const allImages = groups.flatMap(d => d.images)
  const failedCount = allImages.filter(i => i.status === 'failed').length
  const usageTotalText = sumUsageText([
    ...job.designs.map(d => d.usage),
    ...allImages.map(i => i.usage),
  ])
  const catName = meta.categories.find(c => c.id === job.category)?.name || job.category

  const [lightbox, setLightbox] = useState<number | null>(null)
  const [temuBusy, setTemuBusy] = useState(false)
  const temu = meta.integrations?.temu
  const temuConfigured = !!temu?.configured
  const temuUrl = temu?.sellerCenterUrl || 'https://seller.temu.com/'

  useEffect(() => {
    if (lightbox === null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setLightbox(null); return }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      setLightbox(cur => {
        if (cur === null || flat.length <= 1) return cur
        const dir = e.key === 'ArrowRight' ? 1 : -1
        return (cur + dir + flat.length) % flat.length
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightbox, flat.length])

  const retry = (im: LabelImageItem) => {
    if (actionBusy) return
    if (im.status === 'ok' && !window.confirm(`重新生成「${im.title}」？将消耗一次生图算力。`)) return
    onRegenerateImage(im)
  }

  const regenDesign = (d: LabelDesign) => {
    if (actionBusy) return
    if (!window.confirm(`重绘第 ${d.idx + 1} 款设计稿「${d.title}」？当前已生成的套图将失效并清空，可重新选稿生成。`)) return
    onRegenerateDesign(d)
  }

  const download = async (d: LabelDesign, im: LabelImageItem) => {
    try {
      const data = await labelApi.assetData(im.assetId)
      const name = `label-${job.id.slice(-4)}-${d.idx + 1}-${im.kind === 'white' ? 'white' : im.idx}${im.kind === 'white' ? '' : '-scene'}.png`
      const path = await invoke<string>('cx_export_file', { name, contentBase64: data.base64 })
      if (path) onNotice(`已下载：${path}`)
    } catch (e) {
      onNotice(`下载失败：${errText(e)}`)
    }
  }

  const publishTemu = async () => {
    if (temuBusy || actionBusy || okImages === 0) return
    setTemuBusy(true)
    try {
      const r = await labelApi.publishTemuDraft(job.id)
      onNotice(r.message || (r.ok ? '已发送到 Temu 草稿箱' : 'Temu 草稿箱接口已预留，配置对接网关后可用'))
    } catch (e) {
      onNotice(`Temu 草稿箱：${errText(e)}`)
    } finally {
      setTemuBusy(false)
    }
  }

  const openTemu = () => { void shell.open(temuUrl) }

  const lightboxItem = lightbox !== null ? flat[lightbox] || null : null

  return (
    <>
      <div className="lb-card lb-result-head">
        <div>
          <div className="lb-eyebrow">STICKER RESULT · {catName} · {job.outputSize.replace('x', ' × ')}</div>
          <h2>{job.topic}</h2>
          <div className="muted small">
            {groups.length} 款 · 已完成 {okImages}/{allImages.length || groups.length * (1 + job.sceneCount)} 张
            {failedCount > 0 ? ` · 失败 ${failedCount} 张` : ''} · 白底图本地合成 · 场景图参考母版 AI 生成
            {usageTotalText ? ` · ${usageTotalText}` : ''}
          </div>
        </div>
        <div className="lb-actions">
          <button type="button" className="btn" onClick={onBack} title="返回上一步修改选稿或场景设置">← 上一步</button>
          <button type="button" className="btn" disabled={actionBusy} onClick={onNew}>新建任务</button>
          <button
            type="button"
            className="btn"
            disabled={actionBusy || okImages === 0}
            onClick={onExportZip}
            title="自选保存路径；ZIP 文件名自动带日期（如 261224）"
          >⬇ 下载全部 ZIP</button>
          <button
            type="button"
            className="btn"
            disabled={actionBusy || okImages === 0}
            onClick={onExportFolder}
            title="自选保存目录；创建带日期的文件夹，内含逐张图片与 manifest"
          >📁 下载全部文件夹</button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={actionBusy || okImages === 0}
            onClick={onSendCanvas}
          >🖼 发射到画布（{okImages} 张）</button>
        </div>
      </div>

      {(job.error || failedCount > 0) && (
        <div className="lb-alert warn">
          {job.error || `有 ${failedCount} 张套图生成失败，可在对应卡片上点击「重试」。`}
        </div>
      )}

      {(job.scenePrompt || job.applyScene) && (
        <div className="lb-style-note">
          <b>场景要求：</b>{job.scenePrompt || '按品类自动匹配'}
          {job.applyScene ? ` · 应用载体：${job.applyScene}` : ''}
        </div>
      )}

      {job.styleSummary && (
        <div className="lb-style-note">
          <b>参考图风格摘要：</b>{job.styleSummary}
        </div>
      )}

      <div className="lb-temu-panel">
        <div className="lb-temu-copy">
          <div className="lb-temu-title">
            Temu 草稿箱
            <span className={`lb-temu-tag ${temuConfigured ? 'ok' : ''}`}>{temuConfigured ? '对接已配置' : '接口预留'}</span>
          </div>
          <div className="muted small">
            预留 API / MCP 发布接口，可将当前套图任务推送到 Temu 商品草稿箱；未配置对接网关时可先跳转卖家后台手动创建商品。
          </div>
        </div>
        <div className="lb-actions">
          <button
            type="button"
            className="btn"
            disabled={temuBusy || actionBusy || okImages === 0}
            onClick={() => void publishTemu()}
          >{temuBusy ? '发送中…' : '📤 发送到 Temu 草稿箱'}</button>
          <button
            type="button"
            className="lb-temu-link"
            onClick={openTemu}
            title="打开 Temu 卖家后台"
          >打开 Temu 卖家后台 ↗</button>
        </div>
      </div>

      {groups.map(d => {
        const imgs = [...d.images].sort((a, b) => a.idx - b.idx)
        return (
          <div key={d.id} className="lb-card lb-result-group">
            <div className="lb-result-group-head">
              <div className="lb-result-design">
                {d.masterAssetId && (
                  <div className="lb-result-mini-thumb">
                    <LabelImage assetId={d.masterAssetId} alt={d.title} />
                  </div>
                )}
                <div>
                  <b>#{d.idx + 1} · {d.title}</b>
                  <div className="muted small">
                    {(d.spec?.subject_elements || []).join(' · ')}
                    {d.spec?.composition ? ` · ${d.spec.composition}` : ''}
                    {' '}<UsageBadge usage={d.usage} />
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="lb-mini-btn"
                disabled={actionBusy}
                onClick={() => regenDesign(d)}
              >重绘此款设计稿</button>
            </div>

            <div className="lb-result-grid">
              {imgs.map(im => {
                const ok = im.status === 'ok' && !!im.assetId
                const qaBad = qaFailed(im.qa)
                const issues = (im.qa?.issues || []).filter(Boolean)
                const isWhite = im.kind === 'white'
                const flatIdx = ok ? flat.findIndex(f => f.image.id === im.id) : -1
                return (
                  <div key={im.id} className={`lb-shot-card ${ok ? 'ok' : ''}`}>
                    <div
                      className={`lb-shot-wrap square ${ok ? 'clickable' : ''}`}
                      onClick={ok && flatIdx >= 0 ? () => setLightbox(flatIdx) : undefined}
                    >
                      {ok ? (
                        <LabelImage assetId={im.assetId} alt={im.title} />
                      ) : (
                        <div className="lb-img-ph">
                          {im.status !== 'failed' && (
                            <span className="lb-spinner lb-spinner-sm" />
                          )}
                          <span>{STATUS_TEXT[im.status] || im.status}</span>
                          <button
                            type="button"
                            className="lb-mini-btn"
                            disabled={actionBusy}
                            onClick={e => { e.stopPropagation(); retry(im) }}
                          >重试</button>
                        </div>
                      )}
                      <span className={`lb-shot-badge ${isWhite ? 'white' : ''}`}>
                        {isWhite ? '白底主图' : `场景 ${im.idx}/${job.sceneCount}`}
                      </span>
                      {qaBad && (
                        <span className="lb-qa-badge" title={issues.join('；') || '质检未通过'}>QA 提示</span>
                      )}
                      {im.status === 'failed' && <span className="lb-shot-badge err">失败</span>}
                    </div>
                    <div className="lb-shot-meta">
                      <div className="lb-shot-title" title={im.title}>
                        {isWhite ? '白底主图' : im.title || `场景 ${im.idx}`}
                      </div>
                      {!isWhite && im.meta?.product && (
                        <div className="lb-shot-sub" title={im.meta.product}>{im.meta.product}</div>
                      )}
                      {isWhite && (
                        <div className="lb-shot-sub">本地合成 · {job.outputSize.replace('x', ' × ')} · 文字保真</div>
                      )}
                      <div className="lb-shot-usage">
                        <UsageBadge usage={im.usage} local={isWhite} />
                      </div>
                      {issues.length > 0 && (
                        <div className="lb-qa-issues">质检：{issues.join('；')}</div>
                      )}
                      {im.error && im.status === 'failed' && (
                        <div className="lb-err-text">{im.error}</div>
                      )}
                      <div className="lb-shot-actions">
                        {ok && (
                          <button type="button" className="lb-mini-btn" onClick={() => flatIdx >= 0 && setLightbox(flatIdx)}>
                            预览
                          </button>
                        )}
                        <button
                          type="button"
                          className="lb-mini-btn"
                          disabled={actionBusy}
                          onClick={() => retry(im)}
                        >{im.status === 'ok' ? '重绘' : '重试'}</button>
                        {ok && (
                          <button
                            type="button"
                            className="lb-mini-btn"
                            onClick={() => void download(d, im)}
                          >下载</button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}

      {groups.length === 0 && (
        <div className="lb-card lb-center">
          <div className="muted">还没有生成套图，请返回选稿页勾选设计稿后生成。</div>
        </div>
      )}

      {lightboxItem && (
        <div className="lb-lightbox" onClick={() => setLightbox(null)}>
          <button type="button" className="lb-lightbox-close" onClick={() => setLightbox(null)}>×</button>
          {flat.length > 1 && (
            <button
              type="button"
              className="lb-lightbox-nav left"
              onClick={e => {
                e.stopPropagation()
                setLightbox(cur => (cur === null ? cur : (cur - 1 + flat.length) % flat.length))
              }}
            >‹</button>
          )}
          <div className="lb-lightbox-body" onClick={e => e.stopPropagation()}>
            <div className="lb-lightbox-art square">
              <LabelImage assetId={lightboxItem.image.assetId} mode="full" alt={lightboxItem.image.title} />
            </div>
            <div className="lb-lightbox-cap">
              #{lightboxItem.design.idx + 1} · {lightboxItem.design.title} ·{' '}
              {lightboxItem.image.kind === 'white' ? '白底主图（本地合成）' : lightboxItem.image.title}
              {lightboxItem.image.meta?.product ? ` · ${lightboxItem.image.meta.product}` : ''}
              {flat.length > 1 ? '（← → 切换，Esc 关闭）' : '（Esc 关闭）'}
            </div>
          </div>
          {flat.length > 1 && (
            <button
              type="button"
              className="lb-lightbox-nav right"
              onClick={e => {
                e.stopPropagation()
                setLightbox(cur => (cur === null ? cur : (cur + 1) % flat.length))
              }}
            >›</button>
          )}
        </div>
      )}
    </>
  )
}
