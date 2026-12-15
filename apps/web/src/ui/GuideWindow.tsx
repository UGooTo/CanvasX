/**
 * 《一分钟上手指南》文档窗口。
 * - 无遮罩的浮动窗口：可拖动标题栏、8 向拖边缩放、最小化、最大化/还原、关闭。
 * - 内容来自 docs/13-操作手册.md（构建前由 scripts/sync-manual.mjs 同步到 content/manual.md）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import manual from '../content/manual.md?raw'
import { Markdown } from './Markdown'

const MIN_W = 440
const MIN_H = 320
const VIEW_MARGIN = 12

type Rect = { x: number; y: number; w: number; h: number }
type Mode = 'drag' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

function initialRect(): Rect {
  const w = Math.min(920, Math.max(MIN_W, window.innerWidth - 140))
  const h = Math.min(680, Math.max(MIN_H, window.innerHeight - 140))
  return {
    x: Math.round((window.innerWidth - w) / 2),
    y: Math.round((window.innerHeight - h) / 2),
    w, h,
  }
}

export default function GuideWindow({ onClose }: { onClose: () => void }) {
  const [rect, setRect] = useState<Rect>(initialRect)
  const [min, setMin] = useState(false)
  const [max, setMax] = useState(false)
  const dragRef = useRef<{ mode: Mode; sx: number; sy: number; base: Rect } | null>(null)
  const savedRef = useRef<Rect | null>(null)
  const bodyRef = useRef<HTMLDivElement>(null)

  const startDrag = useCallback((mode: Mode) => (e: React.PointerEvent) => {
    if (max || e.button !== 0) return
    if ((e.target as HTMLElement).closest('button')) return
    e.preventDefault()
    e.stopPropagation()
    dragRef.current = { mode, sx: e.clientX, sy: e.clientY, base: rect }
    ;(e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId)
  }, [max, rect])

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current
      if (!d) return
      const dx = e.clientX - d.sx
      const dy = e.clientY - d.sy
      let { x, y, w, h } = d.base
      if (d.mode === 'drag') { x += dx; y += dy }
      if (d.mode.includes('e')) w = Math.max(MIN_W, w + dx)
      if (d.mode.includes('s')) h = Math.max(MIN_H, h + dy)
      if (d.mode.includes('w')) {
        const nw = Math.max(MIN_W, w - dx)
        x += w - nw
        w = nw
      }
      if (d.mode.includes('n')) {
        const nh = Math.max(MIN_H, h - dy)
        y += h - nh
        h = nh
      }
      // 标题栏至少留 80×40 在视口内，拖不丢
      x = Math.min(Math.max(x, 80 - w), window.innerWidth - 80)
      y = Math.min(Math.max(y, 0), window.innerHeight - 40)
      setRect({ x, y, w, h })
    }
    const onUp = () => { dragRef.current = null }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
  }, [])

  const toggleMax = useCallback(() => {
    setMax(prev => {
      if (!prev) {
        savedRef.current = rect
        setRect({
          x: VIEW_MARGIN, y: VIEW_MARGIN,
          w: window.innerWidth - VIEW_MARGIN * 2,
          h: window.innerHeight - VIEW_MARGIN * 2,
        })
        return true
      }
      setRect(savedRef.current || initialRect())
      return false
    })
  }, [rect])

  // 最大化时跟随窗口尺寸
  useEffect(() => {
    if (!max) return
    const fit = () => setRect({
      x: VIEW_MARGIN, y: VIEW_MARGIN,
      w: window.innerWidth - VIEW_MARGIN * 2,
      h: window.innerHeight - VIEW_MARGIN * 2,
    })
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [max])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose() }
      if (e.key === 'F11') { e.preventDefault(); toggleMax() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, toggleMax])

  const restore = () => { setMin(false); requestAnimationFrame(() => bodyRef.current?.focus()) }

  if (min) {
    return (
      <button className="gd-chip" onClick={restore} title="点击还原《一分钟上手指南》">
        <span className="gd-chip-ico">▤</span>
        《一分钟上手指南》已最小化 · 点击展开
      </button>
    )
  }

  return (
    <div
      className={`gd-win ${max ? 'is-max' : ''}`}
      role="dialog" aria-label="《一分钟上手指南》"
      style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
    >
      <div className="gd-title" onPointerDown={startDrag('drag')} onDoubleClick={toggleMax}>
        <span className="gd-dot" />
        <b>《一分钟上手指南》</b>
        <span className="gd-sub">CanvasX 操作手册 · 随整数版更新</span>
        <span className="gd-btns">
          <button className="gd-btn" title="最小化" onClick={() => setMin(true)}>—</button>
          <button className="gd-btn" title={max ? '还原' : '最大化'} onClick={toggleMax}>{max ? '❐' : '□'}</button>
          <button className="gd-btn gd-close" title="关闭" onClick={onClose}>×</button>
        </span>
      </div>

      <div className="gd-body" ref={bodyRef} tabIndex={-1}>
        <Markdown source={manual} />
      </div>

      <div className="gd-foot">
        <span>Esc 关闭 · 双击标题栏切换最大化 · 拖拽窗口边缘可缩放</span>
        <span className="gd-foot-tip">内容源：docs/13-操作手册.md</span>
      </div>

      {!max && (
        <>
          <div className="gd-rh gd-rh-n" onPointerDown={startDrag('n')} />
          <div className="gd-rh gd-rh-s" onPointerDown={startDrag('s')} />
          <div className="gd-rh gd-rh-e" onPointerDown={startDrag('e')} />
          <div className="gd-rh gd-rh-w" onPointerDown={startDrag('w')} />
          <div className="gd-rh gd-rh-ne" onPointerDown={startDrag('ne')} />
          <div className="gd-rh gd-rh-nw" onPointerDown={startDrag('nw')} />
          <div className="gd-rh gd-rh-se" onPointerDown={startDrag('se')} />
          <div className="gd-rh gd-rh-sw" onPointerDown={startDrag('sw')} />
        </>
      )}
    </div>
  )
}
