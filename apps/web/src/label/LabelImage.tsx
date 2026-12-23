/** 标贴图片加载：网格默认走 /thumb（256px 缓存），灯箱/下载走原图 /data。 */
import { useEffect, useState } from 'react'
import { labelApi } from './api'

const cache = new Map<string, Promise<string>>()

function load(kind: 'thumb' | 'full', assetId: string): Promise<string> {
  if (!assetId) return Promise.reject(new Error('缺少素材'))
  const key = `${kind}:${assetId}`
  const hit = cache.get(key)
  if (hit) return hit
  const p = (kind === 'thumb' ? labelApi.assetThumb(assetId, 256) : labelApi.assetData(assetId))
    .then(d => `data:${d.mime || 'image/png'};base64,${d.base64}`)
    .catch((e: unknown) => {
      cache.delete(key)
      throw e
    })
  cache.set(key, p)
  return p
}

export function loadLabelThumb(assetId: string): Promise<string> {
  return load('thumb', assetId)
}

export function loadLabelFull(assetId: string): Promise<string> {
  return load('full', assetId)
}

export function clearLabelImageCache(): void {
  cache.clear()
}

interface Props {
  assetId: string
  mode?: 'thumb' | 'full'
  alt?: string
  className?: string
  onClick?: () => void
  loadingText?: string
}

export default function LabelImage({ assetId, mode = 'thumb', alt = '', className, onClick, loadingText = '' }: Props) {
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let alive = true
    setSrc('')
    setFailed(false)
    if (!assetId) {
      setFailed(true)
      return
    }
    const fn = mode === 'thumb' ? loadLabelThumb : loadLabelFull
    fn(assetId)
      .then(url => { if (alive) setSrc(url) })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [assetId, mode])

  if (failed) return <div className="lb-img-ph">图片不可用</div>
  if (!src) return <div className="lb-img-ph">{loadingText || (mode === 'thumb' ? '加载中…' : '加载原图…')}</div>
  return <img className={className} src={src} alt={alt} onClick={onClick} draggable={false} />
}
