import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

// Cesium locates its static workers/assets at runtime via this global —
// must be set before the first `cesium` import anywhere in the app.
window.CESIUM_BASE_URL = '/cesium/'

import './index.css'
import App from './App.jsx'
import { loadVerticalDatumModels } from './engine/verticalDatum.js'

loadVerticalDatumModels().catch(error => {
  console.error('Vertical datum calibration failed to preload', error)
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
