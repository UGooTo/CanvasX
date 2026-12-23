/** 标贴套图（docs/16）· API 封装：走现有 Tauri IPC，经 /api/label/* 与 /assets 访问后端。 */
import { api } from '../api/client'
import type { LabelDraft, LabelExportFolderResult, LabelJob, LabelJobItem, LabelMeta, LabelRenderConfig, TemuPublishResult } from './types'

export interface LabelAssetRow {
  id: string
  kind: string
  path: string
  meta: string
  created_at: string
}

function jobPayload(draft: LabelDraft) {
  return {
    topic: draft.topic,
    promptExtra: draft.promptExtra,
    category: draft.category,
    language: draft.language,
    shape: draft.shape || 'round',
    designCount: draft.designCount,
    sceneCount: draft.sceneCount,
    outputSize: draft.outputSize,
    motifs: draft.motifs || [],
    referenceAssetIds: draft.referenceAssetIds,
  }
}

export const labelApi = {
  meta: () => api.get<LabelMeta>('/label/meta'),

  createJob: (draft: LabelDraft) =>
    api.post<LabelJob>('/label/jobs', jobPayload(draft)),

  reviseJob: (jobId: string, draft: LabelDraft) =>
    api.post<LabelJob>(`/label/jobs/${encodeURIComponent(jobId)}/revise`, jobPayload(draft)),

  listJobs: (limit = 40, offset = 0) =>
    api.get<{ items: LabelJobItem[]; total: number }>(`/label/jobs?limit=${limit}&offset=${offset}`),

  getJob: (id: string) => api.get<LabelJob>(`/label/jobs/${encodeURIComponent(id)}`),

  deleteJob: (id: string) => api.del<{ ok: boolean }>(`/label/jobs/${encodeURIComponent(id)}`),

  cancelJob: (id: string) =>
    api.post<{ ok: boolean; cancelled?: boolean }>(`/label/jobs/${encodeURIComponent(id)}/cancel`, {}),

  patchDesign: (jobId: string, designId: string, patch: { selected?: boolean; title?: string }) =>
    api.patch<LabelJob>(`/label/jobs/${encodeURIComponent(jobId)}/designs/${encodeURIComponent(designId)}`, patch),

  regenerateDesign: (jobId: string, designId: string) =>
    api.post<{ ok: boolean }>(
      `/label/jobs/${encodeURIComponent(jobId)}/designs/${encodeURIComponent(designId)}/regenerate`, {}),

  render: (jobId: string, cfg?: LabelRenderConfig) =>
    api.post<{ ok: boolean; stage: string }>(
      `/label/jobs/${encodeURIComponent(jobId)}/render`,
      cfg ? {
        sceneCount: cfg.sceneCount,
        scenePrompt: cfg.scenePrompt,
        applyScene: cfg.applyScene,
        resetExisting: !!cfg.resetExisting,
      } : {}),

  regenerateImage: (jobId: string, imageId: string) =>
    api.post<{ ok: boolean }>(
      `/label/jobs/${encodeURIComponent(jobId)}/images/${encodeURIComponent(imageId)}/regenerate`, {}),

  publishTemuDraft: (jobId: string) =>
    api.post<TemuPublishResult>(`/label/jobs/${encodeURIComponent(jobId)}/temu-draft`, {}),

  exportZip: (jobId: string) =>
    api.get<{ filename: string; count: number; base64: string }>(
      `/label/jobs/${encodeURIComponent(jobId)}/export`),

  exportFolder: (jobId: string) =>
    api.get<LabelExportFolderResult>(`/label/jobs/${encodeURIComponent(jobId)}/export-folder`),

  events: (id: string, limit = 200) =>
    api.get<{ events: import('./types').LabelEvent[] }>(
      `/label/jobs/${encodeURIComponent(id)}/events?limit=${limit}`),

  uploadAsset: (name: string, mime: string, dataBase64: string) =>
    api.post<{ asset: { id: string } }>('/assets', { name, data_base64: dataBase64, mime }),

  assetData: (assetId: string) =>
    api.get<{ mime: string; base64: string }>(`/assets/${encodeURIComponent(assetId)}/data`),

  assetThumb: (assetId: string, size = 256) =>
    api.get<{ mime: string; base64: string }>(`/assets/${encodeURIComponent(assetId)}/thumb?size=${size}`),

  listAssets: (limit = 36) => api.get<{ assets: LabelAssetRow[] }>(`/assets?limit=${limit}`),
}

export interface LabelCanvasItem {
  assetId: string
  title?: string
}

/** 发射到画布：按设计稿分组顺序写入 canvasx.image-drop（items[] 批量），由画布消费为图片节点。 */
export function emitLabelToCanvas(job: LabelJob): number {
  const items: LabelCanvasItem[] = []
  const designs = [...job.designs].sort((a, b) => a.idx - b.idx)
  for (const d of designs) {
    const imgs = [...d.images].sort((a, b) => a.idx - b.idx)
    for (const im of imgs) {
      if (im.status === 'ok' && im.assetId) {
        const suffix = im.kind === 'white' ? '白底主图' : (im.title || '场景图')
        items.push({
          assetId: im.assetId,
          title: `标贴 · ${d.title || `第 ${d.idx + 1} 款`} · ${suffix}`.slice(0, 60),
        })
      }
    }
  }
  if (!items.length) return 0
  try {
    localStorage.setItem('canvasx.image-drop', JSON.stringify({
      items,
      title: `贴纸图定制 · ${job.topic || ''}`.slice(0, 50),
      ts: Date.now(),
    }))
  } catch {
    return 0
  }
  return items.length
}

export function errText(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e ?? '')
  return msg || '操作失败，请重试'
}
