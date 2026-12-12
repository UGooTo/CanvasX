import { Component, type ReactNode } from 'react'

export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) { return { error } }

  componentDidCatch(error: Error, info: { componentStack?: string }) {
    try {
      void import('../api/client').then(({ api }) =>
        api.post('/debug/log', { message: `[boundary] ${error.message} ${info.componentStack || ''}` }))
    } catch { /* ignore */ }
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 40, color: 'var(--err)', fontSize: 14, lineHeight: 1.7 }}>
          <h3 style={{ marginBottom: 8 }}>界面渲染出错</h3>
          <div style={{ fontFamily: 'monospace', whiteSpace: 'pre-wrap' }}>{String(this.state.error?.message || this.state.error)}</div>
          <button className="btn" style={{ marginTop: 14 }} onClick={() => this.setState({ error: null })}>重试</button>
        </div>
      )
    }
    return this.props.children
  }
}
