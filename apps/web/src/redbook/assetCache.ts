/** 资产图片缓存：assetId → data URL，避免轮询/重渲染反复经 IPC 拉取大图。 */
import { redbookApi } from './api'

const cache = new Map<string, Promise<string>>()

export function loadAssetUrl(assetId: string): Promise<string> {
  if (!assetId) return Promise.reject(new Error('缺少素材'))
  const hit = cache.get(assetId)
  if (hit) return hit
  const p = redbookApi.assetData(assetId)
    .then(d => `data:${d.mime || 'image/png'};base64,${d.base64}`)
    .catch((e: unknown) => {
      cache.delete(assetId)
      throw e
    })
  cache.set(assetId, p)
  return p
}

export function clearAssetUrlCache(): void {
  cache.clear()
}
