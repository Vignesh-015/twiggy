const EARTH_RADIUS_KM = 6371;
// Assumed urban delivery speed: 15 km/h (4 min/km) + 5 min pickup/dropoff buffer
const MINUTES_PER_KM = 4;
const HANDOFF_MINUTES = 5;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

/**
 * Great-circle Haversine distance between two lat/lng points in kilometres.
 */
export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_KM * c * 100) / 100;
}

export function estimateTravelMinutes(distanceKm: number): number {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) {
    return HANDOFF_MINUTES;
  }
  return Math.max(HANDOFF_MINUTES, Math.round(distanceKm * MINUTES_PER_KM + HANDOFF_MINUTES));
}

export function estimateDeliveryEtaMinutes(
  prepMinutes: number,
  distanceKm: number,
): number {
  const safePrep = Math.max(0, Math.round(prepMinutes));
  return safePrep + estimateTravelMinutes(distanceKm);
}

