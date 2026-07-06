import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteStaticCopy } from 'vite-plugin-static-copy'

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
  plugins: [
    react(),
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
    extensions: ['.jsx', '.js', '.tsx', '.ts']
  },
  test: {
    environment: 'jsdom',
    globals: false,
  },
})