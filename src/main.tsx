import './lib/promise-with-resolvers'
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
