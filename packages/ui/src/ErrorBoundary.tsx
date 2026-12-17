import { Component, type ErrorInfo, type ReactNode } from 'react'

/* ============================================================
   ErrorBoundary：满足 PROJECT_GUIDE 规则 4「不许白屏」
   任何工具不包这个，就不算交付完成
   ============================================================ */

interface Props {
  children: ReactNode
  /** 上报到哪儿（默认写 console，有后端的可以换成上报接口） */
  onError?: (error: Error, info: ErrorInfo) => void
}

interface State {
  error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (this.props.onError) {
      this.props.onError(error, info)
    } else {
      console.error('[ErrorBoundary]', error, info.componentStack)
    }
  }

  reset = () => this.setState({ error: null })

  render() {
    const { error } = this.state
    if (!error) return this.props.children

    return (
      <div className="sc-empty" role="alert" style={{ borderColor: 'var(--sc-danger)' }}>
        <strong style={{ color: 'var(--sc-danger)', fontSize: 'var(--sc-text-lg)' }}>
          这个东西崩了
        </strong>
        <p className="sc-muted" style={{ maxWidth: 420 }}>
          别急，不是你操作的问题。错误已记录，你可以重试一次。
        </p>
        <pre
          className="sc-mono"
          style={{
            fontSize: 'var(--sc-text-xs)',
            color: 'var(--sc-ink-400)',
            background: 'var(--sc-ink-100)',
            padding: 'var(--sc-space-3)',
            borderRadius: 'var(--sc-radius)',
            maxWidth: '100%',
            overflow: 'auto',
            textAlign: 'left',
          }}
        >
          {error.message}
        </pre>
        <button type="button" className="sc-btn sc-btn-primary" onClick={this.reset}>
          重试
        </button>
      </div>
    )
  }
}