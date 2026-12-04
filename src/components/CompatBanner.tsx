import { useState } from 'react'
import { MonitorX, TriangleAlert, X } from 'lucide-react'
import { detectBrowser, missingFeatures, needsUpgradeHint } from '@/lib/browser'

const DISMISS_KEY = 'compat-hint-dismissed-v1'

/**
 * 浏览器兼容性提示：
 * - 缺少关键能力（WebAssembly / Worker 等）→ 红色横幅，不可关闭，证件识别无法运行
 * - Firefox / Safari / 旧版浏览器 → 黄色横幅，可关闭（记住选择），建议换最新版 Chrome / Edge
 */
export function CompatBanner() {
  const [missing] = useState(missingFeatures)
  const [browser] = useState(detectBrowser)
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISS_KEY) === '1'
    } catch {
      return false
    }
  })

  if (missing.length > 0) {
    return (
      <div className="mb-6 flex items-start gap-3 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
        <MonitorX className="mt-0.5 h-4 w-4 shrink-0" />
        <p>
          <span className="font-semibold">当前浏览器无法运行证件识别。</span>
          缺少必要能力：{missing.join('、')}。请使用最新版 Chrome 或 Edge 浏览器打开本工具。
        </p>
      </div>
    )
  }

  if (dismissed || !needsUpgradeHint(browser)) return null

  return (
    <div className="mb-6 flex items-start gap-3 rounded-lg border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning">
      <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
      <p className="min-w-0 flex-1">
        <span className="font-semibold">
          当前浏览器：{browser.name}
          {browser.version > 0 ? ` ${browser.version}` : ''}。
        </span>
        在非 Chrome 内核或旧版浏览器中，证件识别速度较慢、个别功能可能异常。为获得最佳体验，建议使用最新版
        Chrome 或 Edge 打开。
      </p>
      <button
        type="button"
        aria-label="关闭提示"
        onClick={() => {
          setDismissed(true)
          try {
            localStorage.setItem(DISMISS_KEY, '1')
          } catch {
            /* 忽略 */
          }
        }}
        className="shrink-0 rounded p-0.5 transition-colors hover:bg-warning/10"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  )
}
