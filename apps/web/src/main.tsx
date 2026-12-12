import { StrictMode } from 'react'
import ErrorBoundary from './ui/ErrorBoundary'
import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'
import { api } from './api/client'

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
