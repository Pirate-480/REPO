// hooks/useResourceUsageLogger.js
// Periodic browser-side resource-usage logging — the closest a browser tab
// can get to kinematik/resource_monitor.py's backend loop / gateway's
// gateway_resource_monitor.py: browsers deliberately do NOT expose real
// system-wide CPU/RAM to page JS (a sandboxing boundary, not a gap to work
// around), so this reports what actually IS available from inside the tab
// — this tab's own JS heap usage (Chrome/Chromium only, performance.memory
// — feature-detected, silently omitted elsewhere) and the actual rendered
// frame rate (every browser, via requestAnimationFrame counting) — plus
// what the browser reports about the underlying hardware, once, at
// startup, for context (navigator.hardwareConcurrency/deviceMemory). Uses
// the SAME createConsoleLogger(...) every other frontend subsystem does
// (see main.jsx's own "application_startup" logger) — already wired to
// print to both the browser console AND the Vite dev-server terminal, and
// to persist to logs/frontend/session-*/resources.log (see
// plugins/frontendTerminalLogger.js) — no new plumbing needed.
//
// TRUSTWORTHY FPS (fixed a real misreading): a naive "count rAF callbacks
// over intervalMs" measurement reports fps=0 whenever the tab is hidden/not
// visually composited for the whole window — browsers universally suspend
// requestAnimationFrame for a hidden page, which is completely normal
// browser behavior, not an application rendering failure. That fps=0 was
// indistinguishable in the logs from a genuine main-thread stall. Fixed by:
//   1. Only counting a frame if the page was VISIBLE at the moment it fired.
//   2. Accumulating how much of the window was actually spent visible
//      (visibleMs, via the Page Visibility API), and computing fps against
//      THAT duration, not the full nominal intervalMs — a tab hidden for
//      20 of 30 seconds no longer has its real (possibly perfectly healthy)
//      fps diluted by the 20 hidden seconds it did nothing during.
//   3. Measuring the window's ACTUAL elapsed wall-clock time (Date.now()
//      deltas) instead of trusting intervalMs — setInterval itself can be
//      throttled/delayed for a backgrounded or heavily-loaded tab, so the
//      nominal configured interval can't be assumed accurate either.
//   4. Tagging every snapshot with a `status` summarizing which of these
//      applies (HIDDEN / MEASURED / PARTIAL_VISIBILITY / TIMER_DELAYED —
//      see classifyWindow's own comment) plus the raw signals themselves
//      (visibilityState, hasFocus, visibleMs, elapsedMs) so a log reader
//      isn't limited to the one-word summary if they need to dig further.
//   5. Tagging every log line with a per-page-load sessionId — multiple
//      concurrent frontend sessions (e.g. two browser tabs/windows against
//      the same dev server) all forward into the SAME
//      logs/frontend/session-<dev-server-started-at>/resources.log (see
//      frontendTerminalLogger.js — the session in that path is the DEV
//      SERVER's, not any one tab's), so without a per-tab id, two
//      interleaved streams read as one flaky, self-contradictory source
//      instead of two independent, individually-consistent ones.
import { useEffect, useRef } from "react";
import { createConsoleLogger } from "@proxy/consoleLogger.js";

const logger = createConsoleLogger("frontend", "resources");

export const DEFAULT_RESOURCE_LOG_INTERVAL_MS = 30_000;

// A snapshot's `visibleMs` below this is treated as "never meaningfully
// visible this window" — not exactly zero, since a visibilitychange event
// firing a few ms before/after the interval boundary is normal jitter, not
// a real visible period worth computing an fps figure over.
const MIN_VISIBLE_MS_FOR_MEASUREMENT = 250;
// If the window's ACTUAL elapsed time overshoots the requested intervalMs
// by more than this factor, the interval callback itself was delayed —
// background timer throttling, a suspended/sleeping OS process, or the
// main thread being busy enough to starve even a low-priority timer are
// all real, distinct-from-"hidden" situations worth flagging explicitly.
const TIMER_DELAY_OVERSHOOT_FACTOR = 1.5;

function readJsHeapUsage() {
  // performance.memory is Chrome/Chromium-only and unstandardized — every
  // other engine (Firefox, Safari) simply doesn't have it, which is a
  // normal, expected case here, not an error.
  if (typeof performance === "undefined" || !("memory" in performance)) return null;
  const memory = performance.memory;
  const toMb = (bytes) => Math.round(bytes / (1024 * 1024));
  return {
    usedJsHeapMb: toMb(memory.usedJSHeapSize),
    totalJsHeapMb: toMb(memory.totalJSHeapSize),
    jsHeapLimitMb: toMb(memory.jsHeapSizeLimit),
  };
}

// One id per PAGE LOAD (module-level, not per hook mount/effect run) — a
// React StrictMode double-invoke or an HMR-driven remount of the owning
// component must not mint a new identity for what is, from the browser's
// point of view, the exact same tab.
function makeSessionId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
const PAGE_SESSION_ID = typeof window !== "undefined" ? makeSessionId() : null;

function isPageVisible() {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

// Classifies one measurement window from its raw signals — kept as a pure,
// separately-testable function rather than inlined in the interval callback.
// Exported for direct unit testing of the boundary logic (see
// useResourceUsageLogger.test.js) — simulating a genuinely delayed timer
// callback through fake-timer/Date.now() gymnastics is far more fragile
// than testing this pure function's thresholds directly.
export function classifyWindow({ visibleMs, elapsedMs, intervalMs }) {
  if (visibleMs < MIN_VISIBLE_MS_FOR_MEASUREMENT) {
    // Hidden (or effectively hidden) for virtually the whole window — a
    // frame count/fps computed over ~0ms of visible time is meaningless
    // noise, not a "0 fps" finding, so fps is reported as null rather than 0.
    return { status: "HIDDEN", fps: null };
  }
  const fps = null; // filled in by the caller, which has frameCount in scope
  const visibleRatio = elapsedMs > 0 ? visibleMs / elapsedMs : 1;
  if (elapsedMs > intervalMs * TIMER_DELAY_OVERSHOOT_FACTOR) {
    // The interval callback itself fired much later than requested — the
    // tab's timers (and, by the same mechanism, requestAnimationFrame) were
    // throttled or starved for part of this window. Distinct from HIDDEN:
    // this can happen even while nominally visible (heavy main-thread
    // contention, background tab timer throttling policies, or the OS
    // suspending the process). fps is still computed (over the visible
    // portion actually observed) but flagged as measured under a disrupted
    // timing base, not a clean full-cadence window.
    return { status: "TIMER_DELAYED", fps };
  }
  return { status: visibleRatio > 0.95 ? "MEASURED" : "PARTIAL_VISIBILITY", fps };
}

export function useResourceUsageLogger(intervalMs = DEFAULT_RESOURCE_LOG_INTERVAL_MS) {
  const frameCountRef = useRef(0);
  // Wall-clock accounting for the CURRENT measurement window.
  const visibleMsRef = useRef(0);
  const windowStartedAtRef = useRef(0);
  const lastTransitionAtRef = useRef(0);
  const lastTransitionVisibleRef = useRef(true);

  useEffect(() => {
    if (typeof navigator === "undefined" || typeof requestAnimationFrame === "undefined") return undefined;

    logger.info("hardware.reported", "Browser-reported hardware/runtime context for this session.", {
      sessionId: PAGE_SESSION_ID,
      hardwareConcurrency: navigator.hardwareConcurrency ?? null,
      // Chrome-only, deliberately coarse-bucketed by the browser itself
      // (powers-of-two GB buckets) for fingerprinting-resistance reasons —
      // not a precise reading, but still useful context.
      deviceMemoryGb: navigator.deviceMemory ?? null,
      userAgent: navigator.userAgent,
    });

    const resetWindow = () => {
      const t = Date.now();
      frameCountRef.current = 0;
      visibleMsRef.current = 0;
      windowStartedAtRef.current = t;
      lastTransitionAtRef.current = t;
      lastTransitionVisibleRef.current = isPageVisible();
    };
    resetWindow();

    // Folds whatever time has passed since the last transition (or window
    // start) into visibleMsRef, but only if the page was actually visible
    // during that span — called both on every visibilitychange AND at
    // snapshot time, since a tab can sit in the SAME visibility state for
    // an entire window with no transition event at all.
    const accrueVisibleTime = (atTime) => {
      if (lastTransitionVisibleRef.current) {
        visibleMsRef.current += atTime - lastTransitionAtRef.current;
      }
      lastTransitionAtRef.current = atTime;
    };

    const onVisibilityChange = () => {
      const t = Date.now();
      accrueVisibleTime(t);
      lastTransitionVisibleRef.current = isPageVisible();
    };
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    let rafId = requestAnimationFrame(function countFrame() {
      // Only count a frame as real if the page was visible AT THE MOMENT it
      // fired — browsers normally never deliver rAF callbacks while hidden
      // at all, but this keeps the count honest even for a straggler right
      // at a visible->hidden transition.
      if (isPageVisible()) frameCountRef.current += 1;
      rafId = requestAnimationFrame(countFrame);
    });

    const intervalId = setInterval(() => {
      const t = Date.now();
      accrueVisibleTime(t);
      const elapsedMs = t - windowStartedAtRef.current;
      const visibleMs = visibleMsRef.current;
      const frameCount = frameCountRef.current;

      const classification = classifyWindow({ visibleMs, elapsedMs, intervalMs });
      const fps = classification.status === "HIDDEN" ? null : Math.round((frameCount * 1000) / visibleMs);

      logger.info("usage.snapshot", "Periodic browser resource usage snapshot.", {
        sessionId: PAGE_SESSION_ID,
        status: classification.status,
        fps,
        visibilityState: typeof document !== "undefined" ? document.visibilityState : null,
        hasFocus: typeof document !== "undefined" && typeof document.hasFocus === "function"
          ? document.hasFocus()
          : null,
        visibleMs: Math.round(visibleMs),
        elapsedMs: Math.round(elapsedMs),
        jsHeap: readJsHeapUsage(),
      });

      resetWindow();
    }, intervalMs);

    return () => {
      cancelAnimationFrame(rafId);
      clearInterval(intervalId);
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }, [intervalMs]);
}
