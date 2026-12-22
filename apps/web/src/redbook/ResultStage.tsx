/** 红绿书 · 阶段 4：结果（图片网格 / 单页重绘 / 发布文案 / 风格设定 / 发射画布）。 */
import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { errText, redbookApi } from './api'
import AssetImage from './AssetImage'
import { PAGE_TYPE_LABEL, formatTime, qaPassed } from './types'
import type { RedbookContent, RedbookMeta, RedbookPage, RedbookSession } from './types'

interface Props {
  session: RedbookSession
  meta: RedbookMeta | null
  contentBusy: boolean
  contentError: string
  actionBusy: boolean
  onRegenerate: (idx: number) => void
  onRegenerateAll: () => void
  onGenerateMissing: () => void
  onGenerateContent: () => void
  onSendCanvas: () => void
  onNotice: (msg: string) => void
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 回退到 execCommand */
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

async function downloadAsset(assetId: string, name: string): Promise<void> {
  const d = await redbookApi.assetData(assetId)
  await invoke('cx_export_file', { name, contentBase64: d.base64 })
}

function composeAll(c: RedbookContent): string {
  const title = (c.titles || [])[0] || ''
  const tags = (c.tags || []).map(t => `#${t}`).join(' ')
  return [title, c.copywriting || '', tags].filter(Boolean).join('\n\n')
}

export default function ResultStage({
  session, meta, contentBusy, contentError, actionBusy,
  onRegenerate, onRegenerateAll, onGenerateMissing, onGenerateContent, onSendCanvas, onNotice,
}: Props) {
  const pages = [...session.pages].sort((a, b) => a.idx - b.idx)
  const okPages = pages.filter(p => p.status === 'ok' && p.assetId)
  const missing = pages.filter(p => p.status !== 'ok')
  const content = session.content
  const styleMeta = meta?.styles.find(s => s.id === session.stylePreset) || null
  const styleBible = session.styleBible

  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null)
  const [copied, setCopied] = useState('')

  const lightboxPage = lightboxIdx !== null
    ? pages.find(p => p.idx === lightboxIdx && p.status === 'ok' && p.assetId) || null
    : null

  const stepLightbox = (dir: number) => {
    setLightboxIdx(cur => {
      if (cur === null) return cur
      const list = okPages.map(p => p.idx)
      const pos = list.indexOf(cur)
      if (pos < 0 || list.length <= 1) return cur
      return list[(pos + dir + list.length) % list.length]
    })
  }

  /* 灯箱键盘：Esc 关闭，左右切换 */
  useEffect(() => {
    if (lightboxIdx === null) return
    const list = okPages.map(p => p.idx)
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxIdx(null)
        return
      }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      const pos = list.indexOf(lightboxIdx)
      if (pos < 0 || list.length <= 1) return
      const dir = e.key === 'ArrowRight' ? 1 : -1
      setLightboxIdx(list[(pos + dir + list.length) % list.length])
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightboxIdx, okPages])

  const copy = async (text: string, key: string) => {
    if (!text) return
    const ok = await writeClipboard(text)
    if (!ok) {
      onNotice('复制失败，请手动选择文本复制')
      return
    }
    setCopied(key)
    window.setTimeout(() => setCopied(c => (c === key ? '' : c)), 1600)
  }

  const retry = (p: RedbookPage) => {
    if (actionBusy) return
    if (p.status === 'ok' && !window.confirm(`重新生成第 ${p.idx + 1} 页？将消耗一次生图算力。`)) return
    onRegenerate(p.idx)
  }

  const regenAll = () => {
    if (actionBusy || !pages.length) return
    if (!window.confirm('将重新生成全部页面（会消耗额外生图算力），继续？')) return
    onRegenerateAll()
  }

  const cancelled = session.status === 'cancelled'
  const failed = session.status === 'failed'
  const note = session.error && (failed || missing.length > 0)
    ? session.error
    : cancelled
      ? '上次生成已取消，已完成页面已保留，可继续生成未完成页。'
      : ''

  return (
    <>
      <div className="rb-card rb-result-head">
        <div className="rb-result-title">
          <div className="rb-eyebrow">RESULT · {formatTime(session.updatedAt)}</div>
          <h2>{session.outline?.title || session.topic || '红绿书图文'}</h2>
          <div className="muted small">
            主题：{session.topic} · 风格「{styleMeta?.name || session.stylePreset}」 · 已完成 {okPages.length}/{pages.length} 页
          </div>
        </div>
        <div className="rb-actions">
          {missing.length > 0 && (
            <button type="button" className="btn" disabled={actionBusy} onClick={onGenerateMissing}>
              {actionBusy ? '处理中…' : `生成未完成页（${missing.length}）`}
            </button>
          )}
          {okPages.length > 0 && (
            <button type="button" className="btn btn-primary" disabled={actionBusy} onClick={onSendCanvas}>
              🖼 发射到画布（{okPages.length} 页）
            </button>
          )}
          <button type="button" className="btn" disabled={actionBusy || !pages.length} onClick={regenAll}>
            ↻ 全部重绘
          </button>
        </div>
      </div>

      <div className="rb-result">
        <div>
          {note && <div className="rb-alert warn" style={{ marginBottom: 12 }}>{note}</div>}
          <div className="rb-gen-grid">
            {pages.map(p => {
              const ok = p.status === 'ok' && !!p.assetId
              const qa = p.qa
              const issues = qa?.issues || []
              const failedQA = qa ? !qaPassed(qa) : false
              return (
                <div key={p.idx} className="rb-img-card">
                  <div
                    className={`rb-img-wrap ${ok ? 'clickable' : ''}`}
                    onClick={ok ? () => setLightboxIdx(p.idx) : undefined}
                  >
                    {ok ? (
                      <AssetImage assetId={p.assetId} alt={p.title || `第 ${p.idx + 1} 页`} />
                    ) : (
                      <div className="rb-img-ph">
                        {(p.status === 'generating' || p.status === 'qa' || p.status === 'pending') && (
                          <span className="rb-spinner rb-spinner-sm" />
                        )}
                        <span>
                          {p.status === 'failed' ? '生成失败' : p.status === 'pending' ? '待生成' : p.status === 'skipped' ? '已跳过' : '生成中…'}
                        </span>
                        <button
                          type="button"
                          className="rb-mini-btn"
                          disabled={actionBusy}
                          onClick={e => { e.stopPropagation(); retry(p) }}
                        >重试</button>
                      </div>
                    )}
                    <span className={`rb-img-badge ${p.type}`}>{PAGE_TYPE_LABEL[p.type] || '内容'}</span>
                    <span className="rb-img-idx">P{p.idx + 1}</span>
                    {failedQA && <span className="rb-img-qa" title={issues.join('；') || '质检未通过'}>QA</span>}
                  </div>
                  <div className="rb-img-meta">
                    <div className="rb-img-title">{p.title || p.subtitle || `第 ${p.idx + 1} 页`}</div>
                    {p.subtitle && <div className="rb-img-sub">{p.subtitle}</div>}
                    {issues.length > 0 && <div className="rb-qa-issues">质检提示：{issues.join('；')}</div>}
                    {p.error && p.status === 'failed' && <div className="rb-pg-err">{p.error}</div>}
                    <div className="rb-img-actions">
                      {ok && (
                        <button type="button" className="rb-mini-btn" onClick={() => setLightboxIdx(p.idx)}>预览</button>
                      )}
                      <button type="button" className="rb-mini-btn" disabled={actionBusy} onClick={() => retry(p)}>
                        {p.status === 'ok' ? '重绘' : '重试'}
                      </button>
                      {ok && (
                        <button
                          type="button"
                          className="rb-mini-btn"
                          onClick={() => {
                            void downloadAsset(p.assetId, `redbook-${p.idx + 1}-${p.assetId.slice(-6)}.png`)
                              .catch(e => onNotice(`下载失败：${errText(e)}`))
                          }}
                        >下载</button>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        <div className="rb-side">
          <div className="rb-card">
            <div className="rb-row-between" style={{ marginBottom: 10 }}>
              <div className="rb-card-title" style={{ marginBottom: 0 }}>发布文案</div>
              {content && (
                <div className="rb-actions">
                  <button type="button" className="rb-mini-btn" onClick={() => void copy(composeAll(content), 'all')}>
                    {copied === 'all' ? '已复制' : '复制全部'}
                  </button>
                  <button type="button" className="rb-mini-btn" disabled={contentBusy} onClick={onGenerateContent}>
                    {contentBusy ? '生成中…' : '重新生成'}
                  </button>
                </div>
              )}
            </div>

            {contentBusy && (
              <div className="rb-inline-loading">
                <span className="rb-spinner rb-spinner-sm" /> 正在撰写标题、正文与话题标签…
              </div>
            )}
            {contentError && <div className="rb-err-text" style={{ marginBottom: 8 }}>{contentError}</div>}

            {content ? (
              <>
                {(content.titles || []).length > 0 && (
                  <>
                    <div className="rb-copy-label">备选标题</div>
                    {(content.titles || []).map((t, i) => (
                      <div key={i} className="rb-copy-title">
                        <span>{t}</span>
                        <button type="button" className="rb-mini-btn" onClick={() => void copy(t, `t${i}`)}>
                          {copied === `t${i}` ? '已复制' : '复制'}
                        </button>
                      </div>
                    ))}
                  </>
                )}
                {content.copywriting && (
                  <>
                    <div className="rb-copy-label">正文</div>
                    <div className="rb-copy-main">{content.copywriting}</div>
                    <div className="rb-row-between" style={{ marginTop: 6 }}>
                      <span className="muted small">{content.copywriting.length} 字</span>
                      <button type="button" className="rb-mini-btn" onClick={() => void copy(content.copywriting, 'body')}>
                        {copied === 'body' ? '已复制' : '复制正文'}
                      </button>
                    </div>
                  </>
                )}
                {(content.tags || []).length > 0 && (
                  <>
                    <div className="rb-copy-label">话题标签</div>
                    <div className="rb-tags">
                      {(content.tags || []).map((tag, i) => (
                        <button
                          key={i}
                          type="button"
                          className="rb-tag"
                          title="点击复制"
                          onClick={() => void copy(`#${tag}`, `g${i}`)}
                        >
                          {copied === `g${i}` ? '已复制' : `#${tag}`}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </>
            ) : (
              !contentBusy && (
                <div className="rb-empty-mini">
                  <div className="muted small" style={{ marginBottom: 10 }}>
                    生成 3 组备选标题、正文与话题标签，可直接复制发布。
                  </div>
                  <button type="button" className="btn btn-primary" disabled={contentBusy} onClick={onGenerateContent}>
                    ✨ 生成发布文案
                  </button>
                </div>
              )
            )}
          </div>

          <div className="rb-card">
            <div className="rb-card-title" style={{ marginBottom: 10 }}>风格设定</div>
            {styleBible ? (
              <>
                {(styleBible.palette || []).length > 0 && (
                  <div className="rb-swatches rb-swatches-lg">
                    {(styleBible.palette || []).slice(0, 8).map((c, i) => (
                      <span key={i} className="rb-swatch" style={{ background: c }} title={c} />
                    ))}
                  </div>
                )}
                <dl className="rb-style-dl">
                  {styleBible.mood && <><dt>氛围</dt><dd>{styleBible.mood}</dd></>}
                  {styleBible.lighting && <><dt>光线</dt><dd>{styleBible.lighting}</dd></>}
                  {styleBible.typography && <><dt>字体</dt><dd>{styleBible.typography}</dd></>}
                  {styleBible.layout && <><dt>版式</dt><dd>{styleBible.layout}</dd></>}
                  {styleBible.notes && <><dt>备注</dt><dd>{styleBible.notes}</dd></>}
                </dl>
              </>
            ) : styleMeta ? (
              <>
                <div className="rb-swatches rb-swatches-lg">
                  {(styleMeta.palette || []).map((c, i) => (
                    <span key={i} className="rb-swatch" style={{ background: c }} title={c} />
                  ))}
                </div>
                <div style={{ fontWeight: 600, margin: '8px 0 4px' }}>{styleMeta.name}</div>
                <div className="muted small">{styleMeta.description}</div>
              </>
            ) : (
              <div className="muted small">风格：{session.stylePreset}</div>
            )}
          </div>
        </div>
      </div>

      {lightboxPage && (
        <div className="rb-lightbox" onClick={() => setLightboxIdx(null)}>
          <button type="button" className="rb-lightbox-close" onClick={() => setLightboxIdx(null)}>×</button>
          {okPages.length > 1 && (
            <button
              type="button"
              className="rb-lightbox-nav left"
              onClick={e => { e.stopPropagation(); stepLightbox(-1) }}
            >‹</button>
          )}
          <div className="rb-lightbox-body" onClick={e => e.stopPropagation()}>
            <div className="rb-lightbox-art">
              <AssetImage assetId={lightboxPage.assetId} alt={lightboxPage.title || '预览'} />
            </div>
            <div className="rb-lightbox-cap">
              P{lightboxPage.idx + 1} · {PAGE_TYPE_LABEL[lightboxPage.type] || '内容'}
              {lightboxPage.title ? ` · ${lightboxPage.title}` : ''}
              {okPages.length > 1 ? '（← → 切换，Esc 关闭）' : '（Esc 关闭）'}
            </div>
          </div>
          {okPages.length > 1 && (
            <button
              type="button"
              className="rb-lightbox-nav right"
              onClick={e => { e.stopPropagation(); stepLightbox(1) }}
            >›</button>
          )}
        </div>
      )}
    </>
  )
}
