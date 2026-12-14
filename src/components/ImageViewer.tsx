import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { GripHorizontal, Maximize, RotateCcw, RotateCw, X, ZoomIn, ZoomOut } from 'lucide-react'
import { cn } from '@/lib/utils'

/**
 * 悬浮原图核对窗（非模态）：不遮挡名单，可拖到屏幕任意位置与表格并排对照，后方页面照常滚动编辑。
 * 标题栏拖拽移动 · 右下角拉伸改大小 · 滚轮/按钮缩放 · 图片区拖拽平移 · 90° 旋转（侧躺扫描件转正）· ESC 关闭
 */
export function ImageViewer({ src, caption, onClose, children }: { src: string; caption?: string; onClose: () => void; children?: ReactNode }) {
  const [scale, setScale] = useState(1)
  const [rotation, setRotation] = useState(0)
  const [pos, setPos] = useState({ x: 0, y: 0 })
  const [win, setWin] = useState(() => ({ x: Math.max(12, window.innerWidth - 560 - 24), y: 72 }))
  const [panning, setPanning] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)
  const panRef = useRef<{ px: number; py: number; ox: number; oy: number } | null>(null)
  const moveRef = useRef<{ px: number; py: number; ox: number; oy: number } | null>(null)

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

  // React 的 wheel 合成事件是 passive 无法 preventDefault，改挂原生监听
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

  const btn = 'rounded p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground'

  return (
    <div
      className="fixed z-[100] flex h-[72vh] w-[560px] min-w-[320px] max-w-[92vw] min-h-[240px] resize flex-col overflow-hidden rounded-lg border bg-card shadow-2xl"
      style={{ left: win.x, top: win.y }}
    >
      {/* 标题栏：按住拖动整个窗口 */}
      <div
        className="flex cursor-move select-none items-center gap-0.5 border-b bg-muted/60 px-2 py-1"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return
          moveRef.current = { px: e.clientX, py: e.clientY, ox: win.x, oy: win.y }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const d = moveRef.current
          if (!d) return
          setWin({
            x: Math.min(Math.max(d.ox + e.clientX - d.px, -420), window.innerWidth - 120),
            y: Math.min(Math.max(d.oy + e.clientY - d.py, 0), window.innerHeight - 60),
          })
        }}
        onPointerUp={() => (moveRef.current = null)}
        onPointerCancel={() => (moveRef.current = null)}
      >
        <GripHorizontal className="mr-1 h-3.5 w-3.5 shrink-0 text-muted-foreground/60" />
        <span className="mr-auto truncate text-xs text-muted-foreground">{caption ?? '原图核对'}</span>
        <span className="mr-0.5 font-mono text-[11px] text-muted-foreground/70">{Math.round(scale * 100)}%</span>
        <button type="button" className={btn} onClick={() => zoom(1.25)} title="放大" aria-label="放大">
          <ZoomIn className="h-3.5 w-3.5" />
        </button>
        <button type="button" className={btn} onClick={() => zoom(1 / 1.25)} title="缩小" aria-label="缩小">
          <ZoomOut className="h-3.5 w-3.5" />
        </button>
        <button type="button" className={btn} onClick={() => rotate(-90)} title="向左旋转 90°" aria-label="向左旋转">
          <RotateCcw className="h-3.5 w-3.5" />
        </button>
        <button type="button" className={btn} onClick={() => rotate(90)} title="向右旋转 90°" aria-label="向右旋转">
          <RotateCw className="h-3.5 w-3.5" />
        </button>
        <button type="button" className={btn} onClick={reset} title="复位视图" aria-label="复位视图">
          <Maximize className="h-3.5 w-3.5" />
        </button>
        <button type="button" className={btn} onClick={onClose} title="关闭（ESC）" aria-label="关闭">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {/* 图片区：滚轮缩放，按住拖拽平移 */}
      <div
        ref={stageRef}
        title="滚轮缩放 · 拖拽平移"
        className={cn(
          'flex flex-1 touch-none items-center justify-center overflow-hidden bg-neutral-950',
          panning ? 'cursor-grabbing' : 'cursor-grab',
        )}
        onPointerDown={(e) => {
          panRef.current = { px: e.clientX, py: e.clientY, ox: pos.x, oy: pos.y }
          setPanning(true)
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const d = panRef.current
          if (!d) return
          setPos({ x: d.ox + e.clientX - d.px, y: d.oy + e.clientY - d.py })
        }}
        onPointerUp={() => {
          panRef.current = null
          setPanning(false)
        }}
        onPointerCancel={() => {
          panRef.current = null
          setPanning(false)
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
      {children && <div className="max-h-52 overflow-y-auto border-t bg-card p-3">{children}</div>}
    </div>
  )
}
