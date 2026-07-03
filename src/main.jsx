import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

// Cesium locates its static workers/assets at runtime via this global —
// must be set before the first `cesium` import anywhere in the app.
window.CESIUM_BASE_URL = '/cesium/'

import './index.css'
import App from './App.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
