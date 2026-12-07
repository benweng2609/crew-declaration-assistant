import { useCallback, useEffect, useRef, useState } from 'react'
import { Maximize, RotateCcw, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * 全屏原图查看器：滚轮 / 按钮缩放、拖拽平移、90° 旋转（侧躺扫描件转正后逐字核对）。
 * ESC 或右上角按钮关闭（刻意不做点击遮罩关闭，避免拖拽后误关）。
 */
export function ImageViewer({ src, caption, onClose }: { src: string; caption?: string; onClose: () => void }) {
  const [scale, setScale] = useState(1)
  const [rotation, setRotation] = useState(0)
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ px: number; py: number; ox: number; oy: number } | null>(null)

  const zoom = useCallback((factor: number) => {
    setScale((s) => Math.min(8, Math.max(0.3, Math.round(s * factor * 100) / 100)))
  }, [])
  const rotate = useCallback((deg: number) => setRotation((r) => (r + deg + 360) % 360), [])
  const reset = useCallback(() => {
    setScale(1)
    setRotation(0)
    setPos({ x: 0, y: 0 })
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // React 的 wheel 合成事件是 passive 无法 preventDefault（页面会跟着滚），改挂原生监听
  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoom])

  const btn =
    'rounded-md p-2 text-white/80 transition-colors hover:bg-white/15 hover:text-white'

  return (
    <div className="fixed inset-0 z-[100] flex flex-col bg-black/85 backdrop-blur-sm">
      <div className="flex items-center gap-1 px-3 py-2">
        <span className="mr-auto truncate text-xs text-white/70">{caption ?? '原图核对'}</span>
        <span className="mr-1 font-mono text-xs text-white/60">{Math.round(scale * 100)}%</span>
        <button type="button" className={btn} onClick={() => zoom(1.25)} title="放大" aria-label="放大">
          <ZoomIn className="h-4 w-4" />
        </button>
        <button type="button" className={btn} onClick={() => zoom(1 / 1.25)} title="缩小" aria-label="缩小">
          <ZoomOut className="h-4 w-4" />
        </button>
        <button type="button" className={btn} onClick={() => rotate(-90)} title="向左旋转 90°" aria-label="向左旋转">
          <RotateCcw className="h-4 w-4" />
        </button>
        <button type="button" className={btn} onClick={() => rotate(90)} title="向右旋转 90°" aria-label="向右旋转">
          <RotateCw className="h-4 w-4" />
        </button>
        <button type="button" className={btn} onClick={reset} title="复位视图" aria-label="复位视图">
          <Maximize className="h-4 w-4" />
        </button>
        <button type="button" className={btn} onClick={onClose} title="关闭（ESC）" aria-label="关闭">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div
        ref={stageRef}
        className={cn('flex flex-1 touch-none items-center justify-center overflow-hidden', dragging ? 'cursor-grabbing' : 'cursor-grab')}
        onPointerDown={(e) => {
          dragRef.current = { px: e.clientX, py: e.clientY, ox: pos.x, oy: pos.y }
          setDragging(true)
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const d = dragRef.current
          if (!d) return
          setPos({ x: d.ox + e.clientX - d.px, y: d.oy + e.clientY - d.py })
        }}
        onPointerUp={() => {
          dragRef.current = null
          setDragging(false)
        }}
        onPointerCancel={() => {
          dragRef.current = null
          setDragging(false)
        }}
      >
        <img
          src={src}
          alt={caption ?? '原图核对'}
          draggable={false}
          className="pointer-events-none max-h-full max-w-full select-none"
          style={{ transform: `translate(${pos.x}px, ${pos.y}px) rotate(${rotation}deg) scale(${scale})` }}
        />
      </div>
      <p className="pb-2 text-center text-[11px] text-white/50">滚轮缩放 · 拖拽平移 · 可旋转 90° 核对侧躺扫描件 · ESC 关闭</p>
    </div>
  )
}
