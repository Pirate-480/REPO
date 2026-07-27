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
    extensions: ['.jsx', '.js', '.tsx', '.ts'],
    // A stale/parallel Vite dependency graph must not load a second React
    // dispatcher. All workspace imports resolve to these single instances.
    dedupe: ['react', 'react-dom'],
  },
  server: {
    watch: {
      // kinematik/ ve planning/ Python backend'i — frontend hiçbirini import
      // etmez, ama Vite varsayılan olarak proje kökündeki her şeyi izliyor.
      // Bu klasörlere düşen büyük/kilitli veri dosyaları (terrain, sqlite,
      // 7z arşivleri) dosya izleyicisini EBUSY hatasıyla çökertebiliyor —
      // bkz. kinematik/turkey_los_off_30k_compact_csr.7z olayı.
      ignored: ['**/kinematik/**', '**/planning/**'],
    },
  },
  test: {
    environment: 'jsdom',
    globals: false,
  },
})
