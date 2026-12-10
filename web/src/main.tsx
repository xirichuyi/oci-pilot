import { StrictMode, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'

// Standalone component demo, kept out of the main panel bundle
const SerfDemo = lazy(() => import('./demo/serf-dashboard-demo'))
const isSerfDemo = window.location.pathname.replace(/\/+$/, '') === '/serf-demo'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isSerfDemo ? (
      <Suspense fallback={null}>
        <SerfDemo />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
)
