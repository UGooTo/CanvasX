/** 资产图片显示：懒加载 + 缓存 + 占位/失败兜底。 */
import { useEffect, useState } from 'react'
import { loadAssetUrl } from './assetCache'

interface Props {
  assetId: string
  alt?: string
  className?: string
  onClick?: () => void
  loadingText?: string
}

export default function AssetImage({ assetId, alt = '', className, onClick, loadingText = '加载中…' }: Props) {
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
    loadAssetUrl(assetId)
      .then(url => { if (alive) setSrc(url) })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [assetId])

  if (failed) return <div className="rb-img-ph">图片不可用</div>
  if (!src) return <div className="rb-img-ph">{loadingText}</div>
  return <img className={className} src={src} alt={alt} onClick={onClick} draggable={false} />
}
