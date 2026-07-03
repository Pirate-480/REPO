import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Cesium's static runtime assets (Workers/ThirdParty/Assets/Widgets) are
// copied into public/cesium by scripts/copy-cesium-assets.js (run via the
// postinstall/predev/prebuild hooks) and served from there as plain static
// files — see that script's comment for why (vite-plugin-static-copy's dev
// middleware was found unreliable on this Vite version).
export default defineConfig({
  plugins: [react()],
  define: {
    CESIUM_BASE_URL: JSON.stringify("/cesium/"),
  },
  server: {
    port: 5173,
  },
});
