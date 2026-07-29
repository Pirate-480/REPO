import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteStaticCopy } from 'vite-plugin-static-copy'
import { frontendTerminalLogger } from './plugins/frontendTerminalLogger.js'

// Code/proxy (sibling of this project, NOT under src/) is the self-contained
// backend<->frontend bridge module — REST mission-planning client, MAVLink
// decoding, telemetry reconciliation. It has its own package.json/node_modules
// (mavlink-mappings/node-mavlink/vitest) so it can be tested standalone; the
// alias below is just how THIS app's code reaches it, e.g.
// `import { planMission } from "@proxy/backendMissionClient.js"`.
const proxyDir = fileURLToPath(new URL('../proxy/backendAdapter', import.meta.url))

const cesiumSource = 'node_modules/cesium/Build/Cesium'
// vite-plugin-static-copy expands directory `src` into individual matched
// files and rebuilds `dest` from the file's FULL path relative to the repo
// root (not relative to `src`) — without stripBase this nests the output as
// dist/cesium/node_modules/cesium/Build/Cesium/Assets/... instead of
// dist/cesium/Assets/.... stripBase removes exactly the segments in
// cesiumSource so only "Assets/...", "Widgets/...", etc. remain under dest.
const cesiumSourceDepth = cesiumSource.split('/').length

// https://vite.dev/config/
export default defineConfig({
  build: {
    // Gzip-size reporting compresses every emitted chunk in memory after the
    // real build is already complete. CI/deploy performs compression itself,
    // so skip that duplicate peak allocation in local and CI builds.
    reportCompressedSize: false,
    // Vite's built-in public copier is a synchronous, one-file-at-a-time
    // recursion. The offline map contains thousands of small files, so the
    // build script performs an equivalent bounded concurrent copy afterward.
    copyPublicDir: false,
  },
  plugins: [
    react(),
    frontendTerminalLogger(),
    viteStaticCopy({
      targets: [
        { src: `${cesiumSource}/Assets`, dest: 'cesium', rename: { stripBase: cesiumSourceDepth } },
        { src: `${cesiumSource}/ThirdParty`, dest: 'cesium', rename: { stripBase: cesiumSourceDepth } },
        { src: `${cesiumSource}/Widgets`, dest: 'cesium', rename: { stripBase: cesiumSourceDepth } },
        { src: `${cesiumSource}/Workers`, dest: 'cesium', rename: { stripBase: cesiumSourceDepth } },
      ],
    }),
  ],
  resolve: {
    extensions: ['.jsx', '.js', '.tsx', '.ts'],
    alias: {
      '@proxy': proxyDir,
    },
  },
  server: {
    // Mirror application diagnostics into the Vite terminal while preserving
    // their original browser-console output. Vite installs this bridge only
    // for the development server; preview and production builds are unchanged.
    forwardConsole: {
      unhandledErrors: true,
      logLevels: [],
    },
    // Offline map mirrors are immutable during normal UI development. Watching
    // their thousands of tiles consumed thousands of Windows handles and more
    // than a gigabyte of private memory without providing useful HMR.
    watch: {
      ignored: ['**/public/assets/**'],
    },
    fs: {
      // Vite's dev-server file serving otherwise refuses paths outside this
      // project root (searchForWorkspaceRoot's default only reaches as far
      // as the nearest package.json/.git, which — since Code/proxy has its
      // OWN package.json — would NOT already include it).
      allow: ['.', proxyDir],
    },
  },
  test: {
    environment: 'jsdom',
    globals: false,
  },
})
