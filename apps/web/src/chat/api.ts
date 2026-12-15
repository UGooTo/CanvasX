/** AI 对话中心（docs/14）· P1–P5 API 封装：走现有 Tauri IPC（前端不出现 URL）。 */
import { Channel, invoke } from '@tauri-apps/api/core'
import { api } from '../api/client'
import type { ChatAttachment, ChatMessage, Conversation, Expert, Skill } from '../types'

export interface ChatApi {
  listConversations(): Promise<Conversation[]>
  createConversation(mode?: string, title?: string): Promise<Conversation>
  patchConversation(id: string, patch: Partial<{ title: string; mode: string; expert: string; skills: string[] }>): Promise<void>
  deleteConversation(id: string): Promise<void>
  listMessages(id: string): Promise<ChatMessage[]>
  sendMessage(id: string, content: string, model?: string): Promise<{ reply: string; model?: string }>
}

/** 流式事件（后端 /api/chat/stream SSE 的 data JSON）。 */
export interface StreamEvent {
  delta?: string
  done?: boolean
  usage?: Record<string, unknown>
  error?: string
}

export interface StreamHandlers {
  onDelta(delta: string): void
  onDone(usage?: Record<string, unknown>): void
  onError(msg: string): void
}

/**
 * P2 流式发送：invoke('cx_chat_stream') + Tauri Channel。
 * Rust 透传 sidecar SSE，每帧 `data:` JSON 原样经 Channel 回调；
 * 用户点停止 → cx_chat_stop → Rust 断 TCP → 本 Promise 正常 resolve
 * （后端会把已生成部分落库）。
 */
export function streamMessage(cid: string, content: string, model: string, h: StreamHandlers): Promise<void> {
  const channel = new Channel<string>()
  channel.onmessage = raw => {
    let ev: StreamEvent
    try { ev = JSON.parse(raw) as StreamEvent } catch { return } // 坏帧忽略
    if (ev.error) h.onError(ev.error)
    else if (ev.delta) h.onDelta(ev.delta)
    else if (ev.done) h.onDone(ev.usage)
  }
  return invoke('cx_chat_stream', {
    payload: JSON.stringify({ cid, content, model }),
    onChunk: channel,
  }).then(() => undefined)
}

/** P2 停止生成：置 Rust 停止标志，透传循环会尽快断开 TCP。 */
export function stopStream(): Promise<void> {
  return invoke('cx_chat_stop').then(() => undefined)
}

export const chatApi: ChatApi = {
  async listConversations() {
    const r = await api.get<{ conversations: Conversation[] }>('/chat/conversations')
    return r.conversations
  },
  async createConversation(mode = 'text', title = '新对话') {
    const r = await api.post<{ id: string }>('/chat/conversations', { title, mode })
    return { id: r.id, title, mode, expert: '', skills: '[]', created_at: '', updated_at: '' } as Conversation
  },
  async patchConversation(id, patch) {
    await api.patch(`/chat/conversations/${id}`, patch)
  },
  async deleteConversation(id) {
    await api.del(`/chat/conversations/${id}`)
  },
  async listMessages(id) {
    const r = await api.get<{ messages: ChatMessage[] }>(`/chat/conversations/${id}/messages`)
    return r.messages
  },
  async sendMessage(id, content, model) {
    const r = await api.post<{ ok: boolean; reply: string; error?: string; model?: string }>(
      `/chat/conversations/${id}/messages`, { content, model })
    if (!r.ok) throw new Error(r.error || '发送失败')
    return { reply: r.reply, model: r.model }
  },
}

/* ── P3 专家 / 技能 / 附件 ─────────────────────────────── */
export const listExperts = () =>
  api.get<{ experts: Expert[] }>('/chat/experts').then(r => r.experts)

export const listSkills = () =>
  api.get<{ skills: Skill[] }>('/chat/skills').then(r => r.skills)

export const uploadAttachment = (cid: string, name: string, mime: string, dataBase64: string) =>
  api.post<{ attachment: ChatAttachment }>('/chat/attachments', { cid, name, mime, data_base64: dataBase64 })
    .then(r => r.attachment)

export const listAttachments = (cid: string) =>
  api.get<{ attachments: ChatAttachment[] }>(`/chat/conversations/${cid}/attachments`).then(r => r.attachments)

export const analyzeAttachment = (cid: string, assetId: string, question: string) =>
  api.post<{ ok: boolean; answer: string; via: string; error?: string }>('/chat/analyze', { cid, asset_id: assetId, question })
    .then(r => { if (!r.ok) throw new Error(r.error || '分析失败'); return r.answer })

/* ── P4 图片生成 ───────────────────────────────────────── */
export const generateImage = (cid: string, prompt: string, n: number, size: string, images: string[]) =>
  api.post<{ ok: boolean; asset_ids: string[]; urls: string[]; error?: string }>(
    '/chat/generate-image', { cid, prompt, n, size, images })
    .then(r => { if (!r.ok) throw new Error(r.error || '生成失败'); return r })

/* ── P5 批量生图 ───────────────────────────────────────── */
export const generateBatch = (cid: string, platform: string, skus: { sku: string; desc: string }[], model = '') =>
  api.post<{ ok: boolean; batch_id: string; total: number; error?: string }>(
    '/chat/generate-batch', { cid, platform, skus, model })
    .then(r => { if (!r.ok) throw new Error(r.error || '提交失败'); return r })
