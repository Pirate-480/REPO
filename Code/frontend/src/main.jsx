import { Profiler, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

// Cesium locates its static workers/assets at runtime via this global —
// must be set before the first `cesium` import anywhere in the app.
window.CESIUM_BASE_URL = '/cesium/'

import './index.css'
import App from './App.jsx'
import { loadVerticalDatumModels } from './engine/verticalDatum.js'
import { runtimePerformanceMonitor } from './services/runtimePerformance.js'
import { createConsoleLogger } from '@proxy/consoleLogger.js'

const logger = createConsoleLogger('frontend', 'application_startup')

logger.info(
  'application.started',
  'The frontend application is starting.',
  {
    mode: import.meta.env.MODE,
    cesiumBaseUrl: window.CESIUM_BASE_URL,
  },
)

loadVerticalDatumModels()
  .then(status => {
    logger.info(
      'vertical_datum.preload_completed',
      'Vertical datum calibration models were preloaded.',
      {
        loadedModels: status.loadedModels,
        coverage: status.coverage,
      },
    )
  })
  .catch(error => {
    logger.error(
      'vertical_datum.preload_failed',
      'Vertical datum calibration models could not be preloaded.',
      { error },
    )
  })

const onReactRender = (_id, _phase, actualDuration) => {
  runtimePerformanceMonitor.recordReactCommit(actualDuration)
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Profiler id="gcs-root" onRender={onReactRender}>
      <App />
    </Profiler>
  </StrictMode>,
)
