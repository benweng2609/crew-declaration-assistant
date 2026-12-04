/** 浏览器识别与运行环境检测 */

export interface BrowserInfo {
  name: 'Chrome' | 'Edge' | 'Firefox' | 'Safari' | '其他'
  version: number
  chromium: boolean
}

export function detectBrowser(): BrowserInfo {
  const ua = navigator.userAgent
  // Edge 必须在 Chrome 之前判断（其 UA 同时含 Chrome 字样）
  let m = ua.match(/Edg(?:e|A|iOS)?\/(\d+)/)
  if (m) return { name: 'Edge', version: Number(m[1]), chromium: true }
  m = ua.match(/Firefox\/(\d+)/)
  if (m) return { name: 'Firefox', version: Number(m[1]), chromium: false }
  m = ua.match(/Chrome\/(\d+)/)
  if (m) return { name: 'Chrome', version: Number(m[1]), chromium: true }
  m = ua.match(/Version\/(\d+)[\s\S]*Safari\//)
  if (m) return { name: 'Safari', version: Number(m[1]), chromium: false }
  return { name: '其他', version: 0, chromium: false }
}

/** 证件识别必需的浏览器能力，返回缺失项 */
export function missingFeatures(): string[] {
  const missing: string[] = []
  if (typeof Worker === 'undefined') missing.push('Web Worker')
  if (typeof WebAssembly === 'undefined') missing.push('WebAssembly')
  if (typeof createImageBitmap === 'undefined') missing.push('createImageBitmap')
  if (typeof CanvasRenderingContext2D === 'undefined') missing.push('Canvas')
  try {
    localStorage.getItem('__probe__')
  } catch {
    missing.push('localStorage')
  }
  return missing
}

/**
 * 是否需要提示换浏览器：非 Chromium（Firefox / Safari / 其他）
 * 或版本过旧的 Chromium（< 119，pdfjs 依赖的 API 从该版本起原生支持）。
 * 这些浏览器识别速度与稳定性会打折扣。
 */
export function needsUpgradeHint(b: BrowserInfo): boolean {
  if (b.chromium && b.version >= 119) return false
  return true
}
