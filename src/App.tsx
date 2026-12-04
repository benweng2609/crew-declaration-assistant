import { useEffect, useState } from 'react'
import { Anchor, FileScan, FileSpreadsheet, GitCompareArrows, LayoutTemplate, ShieldCheck } from 'lucide-react'
import { Toaster } from '@/components/ui/sonner'
import { OcrSection } from '@/sections/OcrSection'
import { GenerateSection } from '@/sections/GenerateSection'
import { CompareSection } from '@/sections/CompareSection'
import { TemplatesSection } from '@/sections/TemplatesSection'
import { CompatBanner } from '@/components/CompatBanner'
import { cn } from '@/lib/utils'
import { registerNav, type SectionId } from '@/lib/store'

const NAV: { id: SectionId; label: string; desc: string; icon: typeof FileScan }[] = [
  { id: 'ocr', label: '证件识别', desc: '图片 / PDF → 名单', icon: FileScan },
  { id: 'generate', label: '生成申报表', desc: '按口岸模板导出', icon: FileSpreadsheet },
  { id: 'compare', label: '清单比对', desc: '识别 × 单窗核对', icon: GitCompareArrows },
  { id: 'templates', label: '模板管理', desc: '单窗模板下载与维护', icon: LayoutTemplate },
]

export default function App() {
  const [section, setSection] = useState<SectionId>('ocr')

  // 注册全局导航，供其他模块（如生成页 → 比对页）跳转
  useEffect(() => registerNav(setSection), [])

  // 页面空闲时预加载 PaddleOCR 模型（约 22MB，之后走浏览器缓存）并预热 WebGPU 着色器，
  // 避免用户上传时才下载等待；同时预取识别管线模块（github.io 访问不稳定时尤为关键）
  useEffect(() => {
    const warm = () => {
      import('@/lib/ocr').catch(() => {})
      import('@/lib/paddle')
        .then((m) => m.prewarmPaddle())
        .catch(() => {
          /* 预热失败无碍，上传时会带重试再加载 */
        })
    }
    const w = window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void }
    if (w.requestIdleCallback) w.requestIdleCallback(warm, { timeout: 3000 })
    else setTimeout(warm, 1500)
  }, [])

  return (
    <div className="flex min-h-dvh">
      {/* 侧边栏 */}
      <aside className="fixed inset-y-0 left-0 z-20 flex w-60 flex-col border-r bg-sidebar">
        <div className="flex items-center gap-2.5 border-b px-5 py-4">
          <span className="flex h-9 w-9 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <Anchor className="h-5 w-5" strokeWidth={2.2} />
          </span>
          <div>
            <p className="text-sm font-semibold leading-tight">船员名单申报助手</p>
            <p className="micro-label mt-0.5">CREW DECLARATION</p>
          </div>
        </div>

        <nav className="flex-1 space-y-1 px-3 py-4" aria-label="功能模块">
          {NAV.map((item) => {
            const active = section === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left transition-colors duration-150',
                  active
                    ? 'bg-accent text-accent-foreground'
                    : 'text-sidebar-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                <item.icon className={cn('h-4 w-4 shrink-0', active && 'text-primary')} strokeWidth={2} />
                <span className="min-w-0">
                  <span className={cn('block text-sm', active ? 'font-semibold' : 'font-medium')}>{item.label}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">{item.desc}</span>
                </span>
              </button>
            )
          })}
        </nav>

        <div className="border-t px-5 py-4">
          <p className="flex items-center gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-success" />
            证件与名单数据仅在本地浏览器处理，不上传服务器
          </p>
        </div>
      </aside>

      {/* 主内容 */}
      <main className="ml-60 min-w-0 flex-1">
        <div className="mx-auto max-w-6xl px-6 py-8 lg:px-10">
          <CompatBanner />
          {section === 'ocr' && <OcrSection />}
          {section === 'generate' && <GenerateSection />}
          {section === 'compare' && <CompareSection />}
          {section === 'templates' && <TemplatesSection />}
        </div>
      </main>

      <Toaster position="top-center" richColors />
    </div>
  )
}
