import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
// Phase 42: only six Bootstrap-grid classes are used (chat shell row/cols);
// grid.css reproduces them exactly instead of shipping all of
// bootstrap-grid.min.css (~52KB). Imported BEFORE index.css so the app's
// own design tokens win any ties and the mobile view stays pixel-identical.
import './grid.css'
import './index.css'
import './phase30.css'
import './phase44.css'
import { registerAppSW } from './utils/pwa'
import { initSentry } from './lib/sentry'
import { clearChunkRecoveryMarker, installChunkRecoveryHandlers } from './utils/chunkRecovery'

initSentry()
installChunkRecoveryHandlers()
clearChunkRecoveryMarker()

// App-shell worker makes repeat loads instant and keeps installed tabs
// openable offline. Production only: in dev it would cache unhashed modules.
if (import.meta.env.PROD) {
  registerAppSW()
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
