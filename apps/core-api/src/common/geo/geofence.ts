/**
 * Geodesic distance (haversine) for PRD FR-3.1 soft geofence warnings.
 * Returns metres; threshold comparison happens against
 * GEOFENCE_WARNING_METERS (500 m) from @daura/shared-types.
 */

const EARTH_RADIUS_M = 6_371_008.8;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineMetres(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface GeofenceResult {
  distanceM: number | null;
  warning: boolean;
  thresholdM: number;
}

/**
 * Compare a reported GPS fix against the PU's surveyed coordinates.
 * Null PU location (register not yet surveyed) ⇒ no distance, no warning.
 */
export function evaluateGeofence(
  reported: { lat: number; lng: number } | null | undefined,
  surveyed: { lat: number; lng: number } | null | undefined,
  thresholdM: number,
): GeofenceResult {
  if (!reported || !surveyed) {
    return { distanceM: null, warning: false, thresholdM };
  }
  const distanceM = haversineMetres(
    reported.lat,
    reported.lng,
    surveyed.lat,
    surveyed.lng,
  );
  return {
    distanceM: Math.round(distanceM * 10) / 10,
    warning: distanceM > thresholdM,
    thresholdM,
  };
}
