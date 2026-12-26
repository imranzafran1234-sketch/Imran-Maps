import type {AppLanguage} from '../types/navigation';

const EARTH_RADIUS_M = 6371000;

export function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function calculateBearing(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const deltaLambda = toRad(lon2 - lon1);
  const y = Math.sin(deltaLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(deltaLambda);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Signed shortest angle delta in degrees (-180..+180) from `fromDeg` to `toDeg` (+ is clockwise/right). */
export function shortestAngleDelta(fromDeg: number, toDeg: number): number {
  let diff = ((toDeg - fromDeg) % 360 + 540) % 360 - 180;
  if (diff === -180) diff = 180;
  return diff;
}

export type DestinationSide = 'left' | 'right' | 'ahead';

/**
 * Determines whether the destination pin sits to the right, left, or straight ahead
 * relative to the vehicle's final approach heading along the route.
 */
export function detectDestinationSide(
  approachHeadingDeg: number | null,
  refLat: number,
  refLon: number,
  destLat: number,
  destLon: number,
): DestinationSide {
  if (approachHeadingDeg == null || !Number.isFinite(approachHeadingDeg)) return 'ahead';
  const dist = haversineMeters(refLat, refLon, destLat, destLon);
  if (dist < 2) return 'ahead';
  const bearingToDest = calculateBearing(refLat, refLon, destLat, destLon);
  const delta = shortestAngleDelta(approachHeadingDeg, bearingToDest);
  if (delta >= 20 && delta <= 160) return 'right';
  if (delta <= -20 && delta >= -160) return 'left';
  return 'ahead';
}

export interface RouteProjection {
  distance: number;
  closestIndex: number;
  segmentIndex: number;
  t: number;
  projectedLat: number;
  projectedLon: number;
}

/**
 * Projects point (lat, lon) onto a LineString coordinate array.
 * When `hintIndex` is provided, searches a local forward-biased window first
 * so looping routes, U-turns, and overpasses stay locked onto the active leg,
 * falling back to a full scan only if far off-route (> 45m).
 */
export function distanceToLineStringMeters(
  lat: number,
  lon: number,
  coords: Array<[number, number]>,
  hintIndex?: number,
): RouteProjection {
  if (coords.length === 0) {
    return {distance: Infinity, closestIndex: 0, segmentIndex: 0, t: 0, projectedLat: lat, projectedLon: lon};
  }
  if (coords.length === 1) {
    return {
      distance: haversineMeters(lat, lon, coords[0][1], coords[0][0]),
      closestIndex: 0,
      segmentIndex: 0,
      t: 0,
      projectedLat: coords[0][1],
      projectedLon: coords[0][0],
    };
  }

  const cosLat = Math.cos(toRad(lat));
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * cosLat;

  const scanRange = (startSeg: number, endSeg: number): RouteProjection => {
    let minDist = Infinity;
    let bestIdx = startSeg;
    let bestSeg = startSeg;
    let bestT = 0;
    let bestLat = coords[startSeg][1];
    let bestLon = coords[startSeg][0];

    for (let i = startSeg; i <= endSeg; i++) {
      const ax = (coords[i][0] - lon) * mPerDegLon;
      const ay = (coords[i][1] - lat) * mPerDegLat;
      const bx = (coords[i + 1][0] - lon) * mPerDegLon;
      const by = (coords[i + 1][1] - lat) * mPerDegLat;
      const dx = bx - ax;
      const dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      let t = 0;
      if (lenSq > 0) {
        t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
      }
      const px = ax + t * dx;
      const py = ay + t * dy;
      const dist = Math.hypot(px, py);
      if (dist < minDist) {
        minDist = dist;
        bestSeg = i;
        bestT = t;
        bestIdx = t > 0.5 ? i + 1 : i;
        bestLon = coords[i][0] + t * (coords[i + 1][0] - coords[i][0]);
        bestLat = coords[i][1] + t * (coords[i + 1][1] - coords[i][1]);
      }
    }
    return {
      distance: minDist,
      closestIndex: bestIdx,
      segmentIndex: bestSeg,
      t: bestT,
      projectedLat: bestLat,
      projectedLon: bestLon,
    };
  };

  const maxSeg = coords.length - 2;
  if (hintIndex != null && Number.isFinite(hintIndex)) {
    const winStart = Math.max(0, Math.min(maxSeg, hintIndex - 6));
    const winEnd = Math.max(winStart, Math.min(maxSeg, hintIndex + 40));
    const localMatch = scanRange(winStart, winEnd);
    if (localMatch.distance <= 45) return localMatch;
  }

  return scanRange(0, maxSeg);
}

/**
 * Computes exact road distance in meters along `coords` from a projected point
 * (`segmentIndex`, `t`) up to `targetVertexIdx`. Eliminates sudden distance jumps
 * on long straight road segments.
 */
export function distanceAlongRouteFromProjection(
  coords: Array<[number, number]>,
  segmentIndex: number,
  t: number,
  targetVertexIdx: number,
): number {
  if (coords.length < 2) return 0;
  const maxSeg = coords.length - 2;
  const seg = Math.max(0, Math.min(maxSeg, segmentIndex));
  const clampedT = Math.max(0, Math.min(1, t));
  const target = Math.max(0, Math.min(coords.length - 1, targetVertexIdx));

  if (target <= seg) return 0;
  const pLon = coords[seg][0] + clampedT * (coords[seg + 1][0] - coords[seg][0]);
  const pLat = coords[seg][1] + clampedT * (coords[seg + 1][1] - coords[seg][1]);
  let total = haversineMeters(pLat, pLon, coords[seg + 1][1], coords[seg + 1][0]);
  for (let i = seg + 1; i < target; i++) {
    total += haversineMeters(coords[i][1], coords[i][0], coords[i + 1][1], coords[i + 1][0]);
  }
  return total;
}

/** Monotonically maps every route maneuver step to its exact polyline vertex index. */
export function computeStepVertexIndices(
  steps: Array<{location: [number, number]}>,
  coords: Array<[number, number]>,
): number[] {
  if (!coords.length || !steps.length) return [];
  const out: number[] = [];
  let cursor = 0;
  for (const st of steps) {
    const idx = findNearestVertexIndex(coords, st.location[1], st.location[0], cursor);
    out.push(idx);
    cursor = idx;
  }
  return out;
}

export function formatDistance(meters: number | null | undefined, lang: AppLanguage): string {
  if (meters == null || !Number.isFinite(meters)) return '--';
  if (meters < 1000) {
    const rounded = meters < 50 ? Math.max(0, Math.round(meters / 5) * 5) : Math.round(meters / 10) * 10;
    return `${rounded} m`;
  }
  const km = meters / 1000;
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

export function formatDuration(seconds: number | null | undefined, lang: AppLanguage): string {
  if (seconds == null || !Number.isFinite(seconds)) return '--';
  const mins = Math.max(1, Math.round(seconds / 60));
  if (mins < 60) return `${mins} ${lang === 'en' ? 'min' : 'min'}`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const hUnit = lang === 'en' ? 'h' : 'j';
  return m === 0 ? `${h} ${hUnit}` : `${h} ${hUnit} ${m} min`;
}

export function formatTime12Hour(hour24: number, minute: number, lang: AppLanguage = 'ms'): string {
  const h = ((Math.floor(hour24) % 24) + 24) % 24;
  const m = Math.max(0, Math.min(59, Math.floor(minute)));
  const h12 = h % 12 || 12;
  const mStr = String(m).padStart(2, '0');
  if (lang === 'en') {
    const suffix = h < 12 ? 'AM' : 'PM';
    return `${h12}:${mStr} ${suffix}`;
  }
  let period = 'Pagi';
  if (h >= 12 && h < 14) period = 'Tengah Hari';
  else if (h >= 14 && h < 19) period = 'Petang';
  else if (h >= 19) period = 'Malam';
  return `${h12}:${mStr} ${period}`;
}

export function formatEtaTime(durationSec: number | null | undefined, lang: AppLanguage = 'ms'): string {
  if (durationSec == null || !Number.isFinite(durationSec)) return '--:--';
  const eta = new Date(Date.now() + durationSec * 1000);
  return formatTime12Hour(eta.getHours(), eta.getMinutes(), lang);
}

export function sampleRoutePoints(coords: Array<[number, number]>, maxSamples = 8): Array<[number, number]> {
  if (coords.length <= maxSamples) return coords;
  const out: Array<[number, number]> = [];
  for (let i = 0; i < maxSamples; i++) {
    const idx = Math.min(coords.length - 1, Math.round((i / (maxSamples - 1)) * (coords.length - 1)));
    out.push(coords[idx]);
  }
  return out;
}

export function computeRouteBounds(coords: Array<[number, number]>): [[number, number], [number, number]] | null {
  if (coords.length === 0) return null;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of coords) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return [
    [minLon, minLat],
    [maxLon, maxLat],
  ];
}

export function cardinalDirection(headingDeg: number | null, lang: AppLanguage): string {
  if (headingDeg == null || !Number.isFinite(headingDeg)) return '--';
  const dirsMs = ['U', 'TL', 'T', 'TG', 'S', 'BD', 'B', 'BL'];
  const dirsEn = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round((((headingDeg % 360) + 360) % 360) / 45) % 8;
  return lang === 'en' ? dirsEn[idx] : dirsMs[idx];
}

export function cardinalDirectionFull(headingDeg: number | null, lang: AppLanguage): string {
  if (headingDeg == null || !Number.isFinite(headingDeg)) {
    return lang === 'en' ? 'ahead' : 'depan';
  }
  const dirsMs = ['utara', 'timur laut', 'timur', 'tenggara', 'selatan', 'barat daya', 'barat', 'barat laut'];
  const dirsEn = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
  const idx = Math.round((((headingDeg % 360) + 360) % 360) / 45) % 8;
  return lang === 'en' ? dirsEn[idx] : dirsMs[idx];
}

/**
 * Computes the real outgoing compass bearing (0=North, 90=East, 180=South, 270=West)
 * leaving a maneuver step along the actual route polyline geometry.
 */
export function getStepOutgoingBearing(
  step: {location: [number, number]; bearingAfter?: number; type?: string},
  coords?: Array<[number, number]>,
  stepVertexIdx?: number,
): number | null {
  if (coords && coords.length >= 2) {
    const vIdx =
      stepVertexIdx != null && stepVertexIdx >= 0 && stepVertexIdx < coords.length
        ? stepVertexIdx
        : findNearestVertexIndex(coords, step.location[1], step.location[0], 0);
    const [pLon, pLat] = coords[vIdx];
    let accDist = 0;
    for (let i = vIdx + 1; i < coords.length; i++) {
      accDist += haversineMeters(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]);
      if (accDist >= 18 || i === coords.length - 1) {
        if (accDist >= 3) {
          return calculateBearing(pLat, pLon, coords[i][1], coords[i][0]);
        }
        break;
      }
    }
  }
  if (step.bearingAfter != null && Number.isFinite(step.bearingAfter)) {
    return ((step.bearingAfter % 360) + 360) % 360;
  }
  return null;
}

/** Finds the closest vertex index on a LineString starting from `startIdx` (forward-biased). */
export function findNearestVertexIndex(
  coords: Array<[number, number]>,
  lat: number,
  lon: number,
  startIdx = 0,
): number {
  if (coords.length === 0) return 0;
  let bestIdx = Math.max(0, Math.min(startIdx, coords.length - 1));
  let bestDist = Infinity;
  for (let i = bestIdx; i < coords.length; i++) {
    const d = haversineMeters(lat, lon, coords[i][1], coords[i][0]);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
    // Early exit once we moved past a tight match so loops/U-turns match the right pass
    if (bestDist < 12 && d > 180) break;
  }
  return bestIdx;
}

/** Sums real road distance in meters along a polyline from `fromIdx` to `toIdx`. */
export function distanceAlongRouteBetween(
  coords: Array<[number, number]>,
  fromIdx: number,
  toIdx: number,
): number {
  if (coords.length < 2) return 0;
  const start = Math.max(0, Math.min(fromIdx, coords.length - 1));
  const end = Math.max(start, Math.min(toIdx, coords.length - 1));
  let total = 0;
  for (let i = start; i < end; i++) {
    total += haversineMeters(coords[i][1], coords[i][0], coords[i + 1][1], coords[i + 1][0]);
  }
  return total;
}

/**
 * Verifies a maneuver step's real turn modifier directly against actual road geometry
 * (`bearingBefore`/`bearingAfter` or polyline vertices around `step.location`) so spoken cues,
 * banner text, and route arrows never disagree with the real road shape.
 */
export function resolveTrueStepModifier(
  step: {
    type?: string;
    modifier?: string;
    bearingBefore?: number;
    bearingAfter?: number;
    location?: [number, number];
  },
  coords?: Array<[number, number]>,
  stepVertexIdx?: number,
): string {
  const type = (step.type || '').toLowerCase();
  const rawMod = (step.modifier || '').toLowerCase().trim();

  if (type === 'arrive' || type === 'depart' || type === 'roundabout' || type === 'rotary') {
    return rawMod;
  }
  if (rawMod.includes('uturn') || type === 'uturn') {
    return 'uturn';
  }

  let delta: number | null = null;

  // Prefer actual polyline tangent spanning ~22m arc length before/after the exact step vertex
  if (coords && coords.length >= 3 && (step.location || stepVertexIdx != null)) {
    const vIdx =
      stepVertexIdx != null && stepVertexIdx >= 0 && stepVertexIdx < coords.length
        ? stepVertexIdx
        : findNearestVertexIndex(coords, step.location![1], step.location![0], 0);
    let backIdx = vIdx;
    let accBack = 0;
    while (backIdx > 0 && accBack < 22) {
      accBack += haversineMeters(
        coords[backIdx - 1][1],
        coords[backIdx - 1][0],
        coords[backIdx][1],
        coords[backIdx][0],
      );
      backIdx--;
    }
    let fwdIdx = vIdx;
    let accFwd = 0;
    while (fwdIdx < coords.length - 1 && accFwd < 22) {
      accFwd += haversineMeters(
        coords[fwdIdx][1],
        coords[fwdIdx][0],
        coords[fwdIdx + 1][1],
        coords[fwdIdx + 1][0],
      );
      fwdIdx++;
    }
    if (backIdx < vIdx && fwdIdx > vIdx && accBack >= 5 && accFwd >= 5) {
      const bIn = calculateBearing(coords[backIdx][1], coords[backIdx][0], coords[vIdx][1], coords[vIdx][0]);
      const bOut = calculateBearing(coords[vIdx][1], coords[vIdx][0], coords[fwdIdx][1], coords[fwdIdx][0]);
      delta = shortestAngleDelta(bIn, bOut);
    }
  }

  // Fallback to routing engine bearings when geometry span is unavailable
  if (
    delta == null &&
    step.bearingBefore != null &&
    step.bearingAfter != null &&
    Number.isFinite(step.bearingBefore) &&
    Number.isFinite(step.bearingAfter)
  ) {
    delta = shortestAngleDelta(step.bearingBefore, step.bearingAfter);
  }

  if (delta == null) return rawMod;

  const abs = Math.abs(delta);
  // On explicit ramp/fork keep routing engine's semantic lane side if angle is gentle
  if ((type === 'off ramp' || type === 'on ramp' || type === 'fork' || type === 'merge') && abs <= 20) {
    return rawMod || 'straight';
  }
  if (abs <= 18) return 'straight';
  if (abs >= 152) return 'uturn';
  if (delta > 18 && delta <= 48) return 'slight right';
  if (delta > 48 && delta <= 125) return 'right';
  if (delta > 125) return 'sharp right';
  if (delta < -18 && delta >= -48) return 'slight left';
  if (delta < -48 && delta >= -125) return 'left';
  return 'sharp left';
}

export interface MiniRoutePreview {
  incomingPath: string;
  outgoingPath: string;
  arrowPoints: string;
  pivotX: number;
  pivotY: number;
  endX: number;
  endY: number;
  isArrive: boolean;
}

/**
 * Generates a heading-up SVG miniature route graphic directly from the real polyline
 * surrounding a maneuver point (56x56 viewBox), so the turn banner graphic matches
 * the exact real road bend, turn, U-turn, or destination on the map.
 */
export function buildMiniRoutePreviewSvgData(
  coords: Array<[number, number]> | undefined,
  stepLocation: [number, number] | undefined,
  isArrive: boolean,
  stepVertexIdx?: number,
): MiniRoutePreview | null {
  if (!coords || coords.length < 2 || (!stepLocation && stepVertexIdx == null)) return null;
  const vIdx =
    stepVertexIdx != null && stepVertexIdx >= 0 && stepVertexIdx < coords.length
      ? stepVertexIdx
      : findNearestVertexIndex(coords, stepLocation![1], stepLocation![0], 0);
  const [pLon, pLat] = coords[vIdx];

  // Collect ~60m before pivot and ~60m after pivot
  const preIndices: number[] = [vIdx];
  let distBack = 0;
  for (let i = vIdx - 1; i >= 0 && distBack < 65; i--) {
    distBack += haversineMeters(coords[i][1], coords[i][0], coords[i + 1][1], coords[i + 1][0]);
    preIndices.unshift(i);
  }
  const postIndices: number[] = [vIdx];
  let distFwd = 0;
  for (let i = vIdx + 1; i < coords.length && distFwd < 65; i++) {
    distFwd += haversineMeters(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]);
    postIndices.push(i);
  }

  if (preIndices.length < 2 && postIndices.length < 2) return null;

  // Determine incoming approach heading (pointing UP in the preview box)
  const inStartIdx = preIndices[0];
  let headingDeg = 0;
  if (inStartIdx < vIdx && haversineMeters(coords[inStartIdx][1], coords[inStartIdx][0], pLat, pLon) >= 4) {
    headingDeg = calculateBearing(coords[inStartIdx][1], coords[inStartIdx][0], pLat, pLon);
  } else if (postIndices.length >= 2) {
    const outEndIdx = postIndices[postIndices.length - 1];
    headingDeg = calculateBearing(pLat, pLon, coords[outEndIdx][1], coords[outEndIdx][0]);
  }

  const cosLat = Math.cos(toRad(pLat));
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * cosLat;
  const rad = toRad(headingDeg);
  const cosH = Math.cos(rad);
  const sinH = Math.sin(rad);

  // Project lat/lon relative to maneuver pivot, rotated so headingDeg faces straight UP (-Y)
  const toLocal = ([lon, lat]: [number, number]): [number, number] => {
    const east = (lon - pLon) * mPerDegLon;
    const north = (lat - pLat) * mPerDegLat;
    // Rotate clockwise by -headingDeg
    const rx = east * cosH - north * sinH;
    const ry = -(east * sinH + north * cosH);
    return [rx, ry];
  };

  const prePts = preIndices.map((idx) => toLocal(coords[idx]));
  const postPts = postIndices.map((idx) => toLocal(coords[idx]));
  const allPts = [...prePts, ...postPts];

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of allPts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const span = Math.max(24, maxX - minX, maxY - minY);
  const boxSize = 56;
  const pad = 10;
  const scale = (boxSize - pad * 2) / span;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  const toSvg = ([x, y]: [number, number]): [number, number] => [
    Number((boxSize / 2 + (x - cx) * scale).toFixed(1)),
    Number((boxSize / 2 + (y - cy) * scale).toFixed(1)),
  ];

  const fmtPath = (pts: Array<[number, number]>) =>
    pts
      .map((p, i) => {
        const [sx, sy] = toSvg(p);
        return `${i === 0 ? 'M' : 'L'}${sx},${sy}`;
      })
      .join(' ');

  const [pivotX, pivotY] = toSvg([0, 0]);
  const endSource = postPts.length >= 2 ? postPts : prePts;
  const lastPt = toSvg(endSource[endSource.length - 1]);
  const prevPt = toSvg(endSource[Math.max(0, endSource.length - 2)]);
  const dx = lastPt[0] - prevPt[0];
  const dy = lastPt[1] - prevPt[1];
  const ang = Math.atan2(dy, dx);
  const aLen = 7.5;
  const wing = 0.56;
  const p1x = lastPt[0] - aLen * Math.cos(ang - wing);
  const p1y = lastPt[1] - aLen * Math.sin(ang - wing);
  const p2x = lastPt[0] - aLen * Math.cos(ang + wing);
  const p2y = lastPt[1] - aLen * Math.sin(ang + wing);

  return {
    incomingPath: prePts.length >= 2 ? fmtPath(prePts) : '',
    outgoingPath: postPts.length >= 2 ? fmtPath(postPts) : '',
    arrowPoints: `${lastPt[0].toFixed(1)},${lastPt[1].toFixed(1)} ${p1x.toFixed(1)},${p1y.toFixed(1)} ${p2x.toFixed(1)},${p2y.toFixed(1)}`,
    pivotX,
    pivotY,
    endX: lastPt[0],
    endY: lastPt[1],
    isArrive,
  };
}
