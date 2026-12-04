// 兼容旧版浏览器：pdfjs-dist v6 依赖 Promise.withResolvers（Chrome/Edge 119+、Firefox 121+ 才原生支持）
const PromiseEx = Promise as unknown as {
  withResolvers?: <T>() => { promise: Promise<T>; resolve: (v: T | PromiseLike<T>) => void; reject: (e?: unknown) => void }
}
if (typeof PromiseEx.withResolvers !== 'function') {
  PromiseEx.withResolvers = function withResolvers<T>() {
    let resolve!: (v: T | PromiseLike<T>) => void
    let reject!: (e?: unknown) => void
    const promise = new Promise<T>((res, rej) => {
      resolve = res
      reject = rej
    })
    return { promise, resolve, reject }
  }
}

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import './index.css'
import App from './App.tsx'

// 版本更新后浏览器仍缓存旧页面时，懒加载模块会 404：捕获后自动刷新获取新版本
// （同一会话最多自动刷新一次，防止网络持续异常时无限刷新）
window.addEventListener('vite:preloadError', () => {
  if (sessionStorage.getItem('preload-reloaded')) return
  sessionStorage.setItem('preload-reloaded', '1')
  window.location.reload()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
)
