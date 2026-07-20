function boundedNumber(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(maximum, Math.max(minimum, parsed));
}

const warningMeters = boundedNumber(
  import.meta.env.VITE_ROUTE_DEVIATION_WARNING_METERS,
  100,
  5,
  100_000,
);

const criticalMeters = Math.max(
  warningMeters + 1,
  boundedNumber(import.meta.env.VITE_ROUTE_DEVIATION_CRITICAL_METERS, 250, 10, 200_000),
);

export const NAVIGATION_CONFIG = Object.freeze({
  routeDeviationWarningMeters: warningMeters,
  routeDeviationCriticalMeters: criticalMeters,
  routeDeviationRecoveryMeters: Math.min(
    warningMeters,
    boundedNumber(import.meta.env.VITE_ROUTE_DEVIATION_RECOVERY_METERS, warningMeters * 0.7, 1, 100_000),
  ),
  defaultWaypointAcceptanceRadiusMeters: boundedNumber(
    import.meta.env.VITE_WAYPOINT_ACCEPTANCE_RADIUS_METERS,
    35,
    1,
    10_000,
  ),
});
