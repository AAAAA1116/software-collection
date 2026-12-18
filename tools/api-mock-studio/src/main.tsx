import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@sc/ui/tokens.css'
import '@sc/ui/base.css'
import { ErrorBoundary } from '@sc/ui'
import { App } from './App'

const rootEl = document.getElementById('root')
if (!rootEl) throw new Error('找不到 #root 挂载点')

createRoot(rootEl).render(
  <StrictMode>
    {/* ErrorBoundary 是硬性要求：不许白屏 */}
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
