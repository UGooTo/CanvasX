/** AI 对话中心 · 消息气泡（P3–P5）：文本 / 图片结果卡 / 批次任务卡 / 错误。 */
import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { api, shell } from '../api/client'
import type { ChatMessage } from '../types'
import AutoTaskCard from './AutoTaskCard'
import AutoRunCard from './AutoRunCard'
import type { AutoTask } from './api'

interface BubbleProps {
  m: ChatMessage
  busy: boolean
  isStreaming: boolean
  onJumpBatch: (batchId: string) => void
  cardTick?: number
  onTaskChanged?: (t: AutoTask | null) => void
  onBatchStarted?: () => void
  onRunStatus?: (status: string) => void
}

/** 解析 image_gen / batch_gen 结构化内容。 */
function parse<T>(content: string): T | null {
  try { return JSON.parse(content) as T } catch { return null }
}

/** 本地资产懒加载显示（b64_json 结果只有 assetId，无外链 url）。 */
function AssetImage({ assetId }: { assetId: string }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let on = true
    api.get<{ mime: string; base64: string }>(`/assets/${assetId}/data`)
      .then(d => { if (on) setSrc(`data:${d.mime};base64,${d.base64}`) })
      .catch(() => {})
    return () => { on = false }
  }, [assetId])
  return src ? <img src={src} alt="" /> : <div className="msg-img-empty">加载中…</div>
}

/** 加入画布：投递 localStorage，画布 CanvasWorkspace 轮询消费落图片节点。 */
function addToCanvas(assetId: string, url: string) {
  try {
    localStorage.setItem('canvasx.image-drop', JSON.stringify({ assetId, url, title: '对话生图', ts: Date.now() }))
  } catch { /* ignore */ }
}

/** 下载：读本地资产字节 → Rust 写 Downloads（不依赖上游外链长期有效）。 */
async function download(assetId: string) {
  const d = await api.get<{ mime: string; base64: string }>(`/assets/${assetId}/data`)
  await invoke('cx_export_file', { name: `canvasx-${assetId.slice(-8)}.png`, contentBase64: d.base64 })
}

export default function MessageBubble({ m, busy, isStreaming, onJumpBatch, cardTick = 0, onTaskChanged, onBatchStarted, onRunStatus }: BubbleProps) {
  const caret = m.role === 'assistant' && busy && isStreaming

  /* 图片生成结果卡 */
  if (m.kind === 'image_gen') {
    const p = parse<{ asset_ids: string[]; urls: string[]; prompt: string; cached?: boolean }>(m.content)
    const ids = p?.asset_ids || []
    const urls = p?.urls || []
    return (
      <div className={`msg msg-ai`}>
        <div className="msg-bubble msg-card">
          {p?.prompt && <div className="msg-card-prompt">{p.prompt}{p?.cached && <span className="attach-tag" style={{ marginLeft: 8 }}>已复用缓存</span>}</div>}
          <div className="msg-img-grid">
            {(urls.length ? urls : ids).map((x, i) => (
              <div key={i} className="msg-img">
                {urls.length ? <img src={x} alt={`生成图 ${i + 1}`} /> : <AssetImage assetId={x} />}
              </div>
            ))}
            {!urls.length && !ids.length && <div className="msg-img-empty">生成结果无图片</div>}
          </div>
          <div className="msg-card-actions">
            {ids[0] && <button className="chat-tool" onClick={() => addToCanvas(ids[0], urls[0] || '')}>🖼 加入画布</button>}
            {ids[0] && <button className="chat-tool" onClick={() => void download(ids[0])}>⬇ 下载</button>}
            {urls[0] && !ids[0] && <button className="chat-tool" onClick={() => void shell.open(urls[0])}>打开原图</button>}
            {ids.length > 0 && <span className="muted small" style={{ alignSelf: 'center' }}>已存资产库</span>}
          </div>
        </div>
      </div>
    )
  }

  /* 批量任务卡 */
  if (m.kind === 'batch_gen') {
    const p = parse<{ batch_id: string; total: number; platform: string }>(m.content)
    return (
      <div className={`msg msg-ai`}>
        <div className="msg-bubble msg-card msg-batch">
          <div className="msg-batch-title">📦 批量生图任务</div>
          <div className="muted small">平台 {p?.platform || '通用'} · 共 {p?.total ?? 0} 个 SKU</div>
          {p?.batch_id && (
            <button className="btn btn-primary" onClick={() => onJumpBatch(p.batch_id)}>查看进度</button>
          )}
        </div>
      </div>
    )
  }

  /* 对话批量任务 · 参数确认卡（实时拉取任务状态） */
  if (m.kind === 'auto_task') {
    const p = parse<{ taskId: string }>(m.content)
    if (!p?.taskId) return null
    return (
      <AutoTaskCard taskId={p.taskId} refreshTick={cardTick}
        onChanged={t => onTaskChanged?.(t)} onStarted={() => onBatchStarted?.()} />
    )
  }

  /* 对话批量任务 · 运行进度卡 */
  if (m.kind === 'auto_run') {
    const p = parse<{ runId: string }>(m.content)
    if (!p?.runId) return null
    return <AutoRunCard runId={p.runId} onStatus={s => onRunStatus?.(s)} />
  }

  /* 错误 */
  if (m.kind === 'error') {
    return (
      <div className={`msg msg-ai`}>
        <div className="msg-bubble msg-error">发送失败：{m.content}</div>
      </div>
    )
  }

  /* 文本 */
  return (
    <div className={`msg ${m.role === 'user' ? 'msg-user' : 'msg-ai'}`}>
      <div className="msg-bubble">
        {m.content}
        {caret && <span className="msg-caret">▍</span>}
      </div>
    </div>
  )
}
