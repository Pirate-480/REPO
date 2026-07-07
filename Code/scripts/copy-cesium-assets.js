// Copies Cesium's static runtime assets (Workers/ThirdParty/Assets/Widgets)
// into public/cesium so Vite serves them as plain static files in both dev
// and build — avoiding vite-plugin-static-copy's dev-server middleware,
// which was found to silently fall through to the SPA HTML fallback for
// every asset path under this Vite version (see MapView.jsx history: this
// surfaced as a wall of misleading "InvalidStateError: source image could
// not be decoded" / "SyntaxError ... not valid JSON" errors from Cesium
// trying to parse the fallback index.html as JSON/image data).
import { cpSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const source = join(root, "node_modules/cesium/Build/Cesium");
const dest = join(root, "public/cesium");

if (!existsSync(source)) {
  console.warn("[copy-cesium-assets] cesium package not found, skipping (run npm install first)");
  process.exit(0);
}

for (const folder of ["Assets", "Workers", "ThirdParty", "Widgets"]) {
  cpSync(join(source, folder), join(dest, folder), { recursive: true });
}

console.log("[copy-cesium-assets] copied Cesium static assets into public/cesium");
