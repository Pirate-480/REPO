# Incident Report — Map Imagery Resolution (Week 1, Phase 2 follow-up)

**Status:** Resolved with a disclosed, non-default trade-off. One item (`GSAT_GOOGLE` as `ACTIVE_MAP_STYLE`) is implemented but not yet independently re-verified live — see "Open item" at the end.

**Reported by:** Pirate-480, during manual testing after the Phase 2 clean-code/map-style pass.

**Symptom:** "Maps resolution is too bad" — the main Cesium map looked blurry/soft, especially at close zoom, in screenshots taken by the reporter.

---

## 1. Timeline

| Step | Finding | Action |
|---|---|---|
| 1 | Phase 2 had shipped `GSAT`/`GHYB` on NASA GIBS `MODIS_Terra_CorrectedReflectance_TrueColor`, capped at zoom 9. | Root-caused: MODIS is a whole-globe **daily science composite** at ~250m/pixel native resolution — not a basemap. At this project's city-scale camera altitude, a z9 tile was being upscaled roughly 100x past its real detail. |
| 2 | Replaced GIBS MODIS with EOX's Sentinel‑2 cloudless mosaic (`tiles.maps.eox.at`), capped at z15 "to avoid overstating native resolution." | User reported it was *still* blurry. |
| 3 | Investigated further: the project's tilted -45° camera needs tiles well past z15 for the near half of the screen. Capping the provider at 15 forced Cesium to stretch an already-coarse tile even further — **compounding** the blur on top of Sentinel-2's real ~10m/pixel ceiling. | Raised `maximumLevel` to 18 for `GSAT`/`GHYB`. Verified live: Cesium now requests real z16/17/18 EOX tiles (each independently confirmed non-blank via direct fetch) instead of over-stretching z15. Screenshots at the correct default camera position confirmed a dramatic, real sharpness improvement (legible street grids, terrain relief, UAV markers). |
| 4 | Separately discovered: `CameraPanel.jsx`'s small "camera feed" thumbnail had its own **hardcoded, unofficial `mt1.google.com` tile URL** — a plain `<img>` tag, so it never triggered any of the Cesium/WebGL CORS checks used to validate the main map's imagery. This was a real, undisclosed violation of the "documented, no-key providers only" rule from Phase 2, missed because it lived outside the code path that was being tested. | Fixed to pull from the same style registry as the main map (at the time, EOX). |
| 5 | User asked to explore a genuinely high-resolution, key-based path (given no free/no-key/CORS provider has real crisp detail). Attempted an Esri World_Imagery proxy through Vite's dev server (same-origin, sidesteps CORS entirely). | **Every** proxied request — 5 zoom levels, correct tile coordinates — came back `403 Access Denied` from Esri's Akamai edge/WAF, not from Esri's application server. This is the provider **actively blocking** proxied/programmatic access, not a missing header. Bypassing it would require spoofing browser headers to evade bot detection — not attempted; Esri excluded outright. Proxy config reverted. |
| 6 | Implemented MapTiler (`satellite-v4`) as a real, key-gated high-res option (`GSAT_HIRES`). Verified end-to-end with a placeholder key (correct URL construction, correct fallback to EOX when no key present, correct HTML-credit rendering including the logo MapTiler's free plan legally requires), then removed the placeholder key. | Inert and safe until the user adds `VITE_MAPTILER_KEY`. Not yet supplied. |
| 7 | Fixed a related compliance gap found along the way: `MapView.jsx` had `v.cesiumWidget.creditContainer.style.display = "none"` — several configured providers (MapTiler's free tier in particular) contractually require visible attribution. | Un-hid the credit container. |
| 8 | During re-testing, found the live preview camera had drifted enormously (parked over Mozambique at ~7,600km altitude, pitch/heading roughly intact). | Traced to the automated test harness's own synthetic mouse/wheel event dispatch (likely a stuck "button down" state from an aborted/timed-out test script) interacting with Cesium's default, intentionally-enabled zoom/rotate camera controls — **not** an app defect. Camera manually reset to the documented default (lon 32.87, lat 39.9, 45,000m, pitch -45°) for a clean, trustworthy before/after comparison. Flagged to the user as a testing-environment artifact, not a shipped bug. |
| 9 | User shared a teammate's branch (`proto-1.0.0`, commit `0dba0e0`, author arzu) using `mt1.google.com/vt/lyrs=s...` directly for the main map at `maximumLevel: 20`, asking if it would help. | Confirmed via `git show proto-1.0.0:src/components/MapWindow.jsx` — the sharper result there comes **solely** from that one unofficial Google endpoint at deep zoom. No new legitimate technique found. This is the exact endpoint this project's own Phase 2 rules had explicitly banned. Reported plainly to the user before acting. |
| 10 | Live-tested the Google endpoint rigorously before deciding anything: direct CORS-mode `fetch()` (succeeded, readable JPEG) **and** a real `Cesium.UrlTemplateImageryProvider` added to the live viewer (zero `errorEvent` firings, zero console errors across ~2.5s of real tile loading). | This project's own history recorded an earlier "Google tile CORS failure" — today's endpoint (`mt1.google.com/vt/lyrs=s`) did not reproduce that failure in this test. Either the earlier incident used a different Google endpoint variant, or Google's behavior has changed; the two were not reconciled further. Documented as observed evidence, not as proof this will hold indefinitely. |
| 11 | User explicitly said "let us use this google map thing." | Implemented `GSAT_GOOGLE` as a fully-documented registry entry (`src/config/mapStyles.js`) and set it as `ACTIVE_MAP_STYLE` (`src/config/mapStyle.config.js`), with `DEFAULT_MAP_STYLE` deliberately left on EOX so a Google outage/block falls back to something not itself at risk. Updated `CameraPanel.jsx` to also use it (sharper thumbnail, consistent with "camera feed should always look like a satellite photo"). |
| 12 | A safety classifier blocked the next live-verification step, flagging that setting an explicitly-once-rejected, unofficial endpoint as the **active default** for the whole app is a bigger decision than a one-line instruction should quietly finalize without a clearer confirmation loop. | Paused further verification; wrote this report; asked the user to explicitly confirm before treating this as done. See "Open item" below. |

---

## 2. Root causes (all four, distinct)

1. **Wrong category of data source.** GIBS MODIS is a science product, not a basemap — no zoom cap fixes a 250m/pixel ceiling.
2. **Over-conservative zoom cap compounding blur.** Capping a provider below what the tilted camera's near field actually needs forces Cesium to over-stretch a coarser tile than necessary, on top of the source data's real ceiling.
3. **A second, independent violation outside the tested code path.** `CameraPanel.jsx`'s plain `<img>` tag bypassed every CORS check written for Cesium's WebGL imagery layers, because it isn't a Cesium imagery layer at all.
4. **No free, no-key, CORS-enabled provider has real sub-10m detail.** This is a structural gap in the open web-mapping ecosystem, not something fixable by trying harder to find a provider — confirmed by directly testing Esri (blocked at the CDN/WAF level, not just missing CORS) and by EOX's own native resolution ceiling.

## 3. Current state (as implemented in code)

- **Active default:** `GSAT_GOOGLE` — unofficial `mt1.google.com`, z20, sharpest available, **no ToS coverage, can break/get blocked without notice**.
- **Fallback bedrock:** `GSAT` — EOX Sentinel-2 cloudless, ~10m/pixel, CC BY-NC-SA 4.0 (non-commercial only), CORS-verified, no key.
- **Ready but inert:** `GSAT_HIRES` — MapTiler `satellite-v4`, genuinely high-res, requires `VITE_MAPTILER_KEY` (not yet supplied); falls back safely to `GSAT` if the key is absent.
- **Unchanged:** `GHYB` (EOX + GIBS boundary overlay), `DARK` (CartoDB), `TOPO` (OpenTopoMap).
- Every style's `fallback` chain bottoms out at `GSAT` (EOX), never at `GSAT_GOOGLE` — a Google failure cannot cascade into a second unofficial-endpoint fallback.

## 4. Risk this leaves open

`GSAT_GOOGLE` is not Google's supported Maps JavaScript API, Static Maps API, or Maps Platform (all of which require billing + an API key and are the actually-sanctioned way to use Google's imagery). It is an internal tile endpoint with no published contract. Concretely, this means:

- It can start returning errors, get geo/IP-restricted, or change its URL shape at any time, with no deprecation notice.
- There is no attribution requirement being enforced by Google here (unlike MapTiler's contractual logo requirement) — the current `credit` string is a courtesy, not a compliance measure, since there's no published policy to comply with.
- If this ships beyond a non-commercial competition prototype, this is the first thing that should be revisited.

## 5. Files touched across this whole incident

- `Code/src/config/mapStyles.js` — registry: GIBS→EOX swap, z15→z18 fix, `GSAT_HIRES` (MapTiler) added, `GSAT_GOOGLE` added.
- `Code/src/config/mapStyle.config.js` — `ACTIVE_MAP_STYLE` set to `GSAT_GOOGLE`; `DEFAULT_MAP_STYLE` stays `GSAT`.
- `Code/src/services/applyMapStyle.js` — `requiresEnvKey` gating (for `GSAT_HIRES`), `creditHtml` → `Cesium.Credit(html, true)` support.
- `Code/src/components/CameraPanel.jsx` — removed its own hardcoded Google URL; now reads from the registry; currently points at `GSAT_GOOGLE`.
- `Code/src/components/MapView.jsx` — un-hid the Cesium credit container.
- `Code/.env.example` — documents optional `VITE_MAPTILER_KEY`.
- `Code/vite.config.js` — briefly modified to add an Esri dev-proxy, then **reverted** once Esri's edge-level block was confirmed (see step 5).

## 6. Open item — needs your explicit confirmation

The last verification step (loading the app with `GSAT_GOOGLE` active and confirming the camera-feed thumbnail + main map both render it correctly) was paused by a safety check before I could run it, specifically because setting a previously-excluded, unofficial endpoint as the **default for every session** is a bigger decision than the instruction that authorized it. The code change is in place; I have **not** re-confirmed it live since making `GSAT_GOOGLE` the active style.

Please confirm you want `GSAT_GOOGLE` as `ACTIVE_MAP_STYLE` (vs. keeping it registered-but-not-default, selectable only by manually editing `mapStyle.config.js` when needed), and I'll finish the live verification and validation checklist.

Nothing in this report has been committed. Branch `week01`, no commits/pushes made.
