import { StrictMode } from 'react'
import ErrorBoundary from './ui/ErrorBoundary'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
import { api } from './api/client'
import { checkForUpdate } from './update'

/* 前端崩溃/错误上报：出错时既能落到日志，也不会让整页白屏。 */
function report(msg: string) {
  try { void api.post('/debug/log', { message: msg }) } catch { /* ignore */ }
}
window.addEventListener('error', e => report(`[error] ${e.message} @ ${e.filename}:${e.lineno}`))
window.addEventListener('unhandledrejection', e => {
  const r = e.reason as { message?: string; stack?: string } | undefined
  report(`[unhandledrejection] ${r?.message || String(e.reason)}`)
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary><App /></ErrorBoundary>
  </StrictMode>,
)

// 启动后静默检查一次更新（仅桌面壳内；浏览器调试忽略）
if ('__TAURI_INTERNALS__' in window) {
  setTimeout(() => { void checkForUpdate() }, 4000)
}
