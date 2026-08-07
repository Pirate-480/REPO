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
import { useEffect, useRef } from "react";
import { createConsoleLogger } from "@proxy/consoleLogger.js";

const logger = createConsoleLogger("frontend", "resources");

export const DEFAULT_RESOURCE_LOG_INTERVAL_MS = 30_000;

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

export function useResourceUsageLogger(intervalMs = DEFAULT_RESOURCE_LOG_INTERVAL_MS) {
  const frameCountRef = useRef(0);

  useEffect(() => {
    if (typeof navigator === "undefined" || typeof requestAnimationFrame === "undefined") return undefined;

    logger.info("hardware.reported", "Browser-reported hardware/runtime context for this session.", {
      hardwareConcurrency: navigator.hardwareConcurrency ?? null,
      // Chrome-only, deliberately coarse-bucketed by the browser itself
      // (powers-of-two GB buckets) for fingerprinting-resistance reasons —
      // not a precise reading, but still useful context.
      deviceMemoryGb: navigator.deviceMemory ?? null,
      userAgent: navigator.userAgent,
    });

    let rafId = requestAnimationFrame(function countFrame() {
      frameCountRef.current += 1;
      rafId = requestAnimationFrame(countFrame);
    });

    const intervalId = setInterval(() => {
      const fps = Math.round((frameCountRef.current * 1000) / intervalMs);
      frameCountRef.current = 0;
      logger.info("usage.snapshot", "Periodic browser resource usage snapshot.", {
        fps,
        jsHeap: readJsHeapUsage(),
      });
    }, intervalMs);

    return () => {
      cancelAnimationFrame(rafId);
      clearInterval(intervalId);
    };
  }, [intervalMs]);
}
