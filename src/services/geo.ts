import type { LatLng } from '../types';

const EARTH_RADIUS_M = 6371000;

export function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

/** Distance in meters between two WGS84 coordinates (Haversine). */
export function haversineMeters(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** Initial compass bearing in degrees [0, 360) from a to b. */
export function computeBearing(a: LatLng, b: LatLng): number {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLng = toRad(b.lng - a.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Shortest signed angle delta in degrees [-180, 180]. */
export function shortestAngleDelta(fromDeg: number, toDeg: number): number {
  return ((toDeg - fromDeg + 540) % 360) - 180;
}

/** Normalize angle to [0, 360). */
export function normalizeAngle(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** Convert target lat/lng to local meters relative to origin (east = +x, north = +y). */
export function projectToLocalMeters(origin: LatLng, target: LatLng): { x: number; y: number } {
  const dLat = toRad(target.lat - origin.lat);
  const dLng = toRad(target.lng - origin.lng);
  const x = dLng * EARTH_RADIUS_M * Math.cos(toRad(origin.lat));
  const y = dLat * EARTH_RADIUS_M;
  return { x, y };
}

/** Compute total polyline length in meters. */
export function polylineLengthMeters(path: LatLng[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += haversineMeters(path[i - 1], path[i]);
  }
  return total;
}

/** Interpolate position and bearing at a given distance along a polyline. */
export function interpolateAlongPath(
  path: LatLng[],
  distanceMeters: number,
): { point: LatLng; bearing: number; reachedEnd: boolean } {
  if (path.length === 0) {
    return { point: { lat: 0, lng: 0 }, bearing: 0, reachedEnd: true };
  }
  if (path.length === 1 || distanceMeters <= 0) {
    const bearing = path.length > 1 ? computeBearing(path[0], path[1]) : 0;
    return { point: { ...path[0] }, bearing, reachedEnd: path.length === 1 };
  }

  let acc = 0;
  for (let i = 1; i < path.length; i++) {
    const segLen = haversineMeters(path[i - 1], path[i]);
    if (acc + segLen >= distanceMeters && segLen > 0) {
      const t = (distanceMeters - acc) / segLen;
      return {
        point: {
          lat: path[i - 1].lat + (path[i].lat - path[i - 1].lat) * t,
          lng: path[i - 1].lng + (path[i].lng - path[i - 1].lng) * t,
        },
        bearing: computeBearing(path[i - 1], path[i]),
        reachedEnd: false,
      };
    }
    acc += segLen;
  }

  const last = path[path.length - 1];
  const prev = path[path.length - 2];
  return {
    point: { ...last },
    bearing: computeBearing(prev, last),
    reachedEnd: true,
  };
}

/** Project a point forward by distanceMeters along bearingDeg. */
export function offsetLatLng(origin: LatLng, bearingDeg: number, distanceMeters: number): LatLng {
  const rad = toRad(bearingDeg);
  const north = Math.cos(rad) * distanceMeters;
  const east = Math.sin(rad) * distanceMeters;
  const dLat = north / EARTH_RADIUS_M;
  const dLng = east / (EARTH_RADIUS_M * Math.max(0.01, Math.cos(toRad(origin.lat))));
  return {
    lat: origin.lat + toDeg(dLat),
    lng: origin.lng + toDeg(dLng),
  };
}

/** Closest perpendicular distance in meters from a point to a polyline, plus along-track distance and snapped coordinate. */
export function snapToPolyline(
  point: LatLng,
  path: LatLng[],
): {
  crossTrackMeters: number;
  alongTrackMeters: number;
  totalMeters: number;
  snappedPoint: LatLng;
  segmentBearing: number;
} {
  if (path.length < 2) {
    const d = path.length === 1 ? haversineMeters(point, path[0]) : Infinity;
    return {
      crossTrackMeters: d,
      alongTrackMeters: 0,
      totalMeters: 0,
      snappedPoint: path[0] ? { ...path[0] } : { ...point },
      segmentBearing: 0,
    };
  }

  let bestDist = Infinity;
  let bestAlong = 0;
  let bestPoint: LatLng = { ...path[0] };
  let bestBearing = computeBearing(path[0], path[1]);
  let acc = 0;

  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const pA = projectToLocalMeters(a, a);
    const pB = projectToLocalMeters(a, b);
    const pP = projectToLocalMeters(a, point);

    const dx = pB.x - pA.x;
    const dy = pB.y - pA.y;
    const segLenSq = dx * dx + dy * dy;
    const segLen = Math.sqrt(segLenSq);

    let t = 0;
    if (segLenSq > 0.0001) {
      t = Math.max(0, Math.min(1, ((pP.x - pA.x) * dx + (pP.y - pA.y) * dy) / segLenSq));
    }

    const projX = pA.x + t * dx;
    const projY = pA.y + t * dy;
    const dist = Math.hypot(pP.x - projX, pP.y - projY);

    if (dist < bestDist) {
      bestDist = dist;
      bestAlong = acc + t * segLen;
      bestPoint = {
        lat: a.lat + (b.lat - a.lat) * t,
        lng: a.lng + (b.lng - a.lng) * t,
      };
      bestBearing = computeBearing(a, b);
    }
    acc += segLen;
  }

  return {
    crossTrackMeters: bestDist,
    alongTrackMeters: bestAlong,
    totalMeters: acc,
    snappedPoint: bestPoint,
    segmentBearing: bestBearing,
  };
}

/** Format meters cleanly for additive HUD legibility. */
export function formatDistance(meters: number): { value: string; unit: string; full: string } {
  const m = Math.max(0, Math.round(meters));
  if (m < 10) {
    return { value: 'ORA', unit: '', full: 'ORA' };
  }
  if (m < 1000) {
    const rounded = m < 50 ? Math.round(m / 5) * 5 : Math.round(m / 10) * 10;
    return { value: String(rounded), unit: 'm', full: `${rounded} m` };
  }
  const km = (m / 1000).toFixed(1).replace('.', ',');
  return { value: km, unit: 'km', full: `${km} km` };
}

/** Format duration in Italian. */
export function formatDuration(seconds: number): string {
  const totalMin = Math.max(1, Math.round(seconds / 60));
  if (totalMin < 60) {
    return `${totalMin} min`;
  }
  const h = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  return min === 0 ? `${h} h` : `${h} h ${String(min).padStart(2, '0')} min`;
}

/** Compute arrival clock string HH:MM. */
export function formatEta(remainingSeconds: number): string {
  const eta = new Date(Date.now() + Math.max(0, remainingSeconds) * 1000);
  const hh = String(eta.getHours()).padStart(2, '0');
  const mm = String(eta.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** Strip HTML tags from Google Directions instructions safely. */
export function stripHtml(html: string): string {
  const div = document.createElement('div');
  div.innerHTML = html;
  return (div.textContent || div.innerText || '').replace(/\s+/g, ' ').trim();
}

/**
 * Compute target fractional map zoom level based on real-time speed:
 * - Faster speed -> zoom out for longer look-ahead
 * - Slower speed / stopped / approaching turn -> zoom in for intersection clarity
 */
export function computeDynamicZoom(
  speedMps: number,
  distanceToNextManeuverMeters: number,
  arrived: boolean,
): number {
  const kmh = Math.max(0, speedMps * 3.6);

  let zoom: number;
  if (kmh <= 6) {
    zoom = 18.6;
  } else if (kmh <= 20) {
    zoom = 18.6 - ((kmh - 6) / 14) * 1.0; // 18.6 -> 17.6
  } else if (kmh <= 50) {
    zoom = 17.6 - ((kmh - 20) / 30) * 1.1; // 17.6 -> 16.5
  } else if (kmh <= 90) {
    zoom = 16.5 - ((kmh - 50) / 40) * 1.2; // 16.5 -> 15.3
  } else {
    const capped = Math.min(135, kmh);
    zoom = 15.3 - ((capped - 90) / 45) * 1.1; // 15.3 -> 14.2
  }

  // Gentle zoom-in boost when approaching an imminent turn at moderate speed
  if (!arrived && distanceToNextManeuverMeters > 0 && distanceToNextManeuverMeters < 75 && kmh < 65) {
    const turnFactor = 1 - distanceToNextManeuverMeters / 75;
    zoom += turnFactor * 0.45;
  }

  return Math.max(14.0, Math.min(19.0, zoom));
}
