import type {
  AlongRoutePlace,
  AppLanguage,
  NavigationRoute,
  OpeningHoursInfo,
  PlaceResult,
  ServerCapabilities,
  TrafficLightNode,
  TrafficSegment,
} from '../types/navigation';
import {parseGoogleOpeningHours, parseOsmOpeningHours} from './openingHours';

export async function fetchCapabilities(): Promise<ServerCapabilities> {
  const res = await fetch('/api/capabilities');
  if (!res.ok) throw new Error('Capabilities request failed');
  return res.json();
}

export async function fetchApproxLocation(): Promise<{
  available: boolean;
  lat?: number;
  lon?: number;
  city?: string;
  region?: string;
  country?: string;
  source?: string;
}> {
  try {
    const res = await fetch('/api/ip-location');
    if (!res.ok) return {available: false};
    return res.json();
  } catch {
    return {available: false};
  }
}

export async function searchPlaces(
  query: string,
  lang: AppLanguage,
  bias?: {lat: number; lon: number} | null,
): Promise<PlaceResult[]> {
  const params = new URLSearchParams({q: query, lang});
  if (bias && Number.isFinite(bias.lat) && Number.isFinite(bias.lon)) {
    params.set('lat', String(bias.lat));
    params.set('lon', String(bias.lon));
  }
  const res = await fetch(`/api/geocode?${params.toString()}`);
  if (!res.ok) throw new Error('Search request failed');
  const data = await res.json();
  return Array.isArray(data?.results) ? data.results : [];
}

export async function reverseGeocode(lat: number, lon: number, lang: AppLanguage): Promise<PlaceResult> {
  const params = new URLSearchParams({lat: String(lat), lon: String(lon), lang});
  const res = await fetch(`/api/reverse?${params.toString()}`);
  if (!res.ok) {
    return {
      id: `${lat.toFixed(5)},${lon.toFixed(5)}`,
      name: `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
      displayName: `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
      lat,
      lon,
    };
  }
  const data = await res.json();
  return {
    id: `${lat.toFixed(5)},${lon.toFixed(5)}`,
    name: data.name || `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
    displayName: data.displayName || `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
    lat,
    lon,
    road: data.road || '',
    type: data.type || 'place',
    category: data.category || '',
    openingHoursRaw: data.openingHoursRaw,
    openingHours: data.openingHoursRaw ? parseOsmOpeningHours(data.openingHoursRaw, lang) || undefined : undefined,
  };
}

export interface PlacePhotoResponse {
  available: boolean;
  url?: string;
  attribution?: string;
  source?: string;
}

export async function fetchPlacePhoto(
  place: Pick<PlaceResult, 'name' | 'lat' | 'lon'>,
  lang: AppLanguage,
): Promise<PlacePhotoResponse> {
  try {
    const params = new URLSearchParams({
      name: place.name || '',
      lat: String(place.lat),
      lon: String(place.lon),
      lang,
    });
    const res = await fetch(`/api/place-photo?${params.toString()}`);
    if (!res.ok) return {available: false};
    return res.json();
  } catch {
    return {available: false};
  }
}

export interface RouteApiResponse {
  routes: NavigationRoute[];
  trafficAvailable: boolean;
  trafficSource?: 'tomtom_live' | 'osrm_speed_profile' | 'none';
  avoidTollSupported: boolean;
  provider: string;
  updatedAt: string;
}

export async function fetchRoutes(
  from: {lat: number; lon: number},
  to: {lat: number; lon: number},
  lang: AppLanguage,
  avoidTolls = false,
  bearing?: number | null,
): Promise<RouteApiResponse> {
  const payload: Record<string, unknown> = {from, to, lang, avoidTolls};
  if (bearing != null && Number.isFinite(bearing)) {
    payload.bearing = Math.round(((bearing % 360) + 360) % 360);
  }
  const res = await fetch('/api/route', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error || 'Routing request failed');
  }
  return res.json();
}

export interface TrafficFlowResponse {
  available: boolean;
  reason?: string;
  provider?: string;
  updatedAt: string;
  overallLevel: 'blue' | 'yellow' | 'red' | 'black' | 'unavailable';
  overallColor?: string;
  segments: Array<TrafficSegment & {lat: number; lon: number; roadClosure?: boolean}>;
  message?: string;
}

export async function fetchTrafficFlow(points: Array<[number, number]>): Promise<TrafficFlowResponse> {
  const res = await fetch('/api/traffic', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({points}),
  });
  if (!res.ok) {
    return {
      available: false,
      reason: 'network_error',
      updatedAt: new Date().toISOString(),
      overallLevel: 'unavailable',
      segments: [],
      message: 'TRAFFIC DATA UNAVAILABLE',
    };
  }
  return res.json();
}

export async function fetchTrafficLights(bbox: {
  south: number;
  west: number;
  north: number;
  east: number;
}): Promise<{lights: TrafficLightNode[]; available: boolean}> {
  const params = new URLSearchParams({
    south: String(bbox.south),
    west: String(bbox.west),
    north: String(bbox.north),
    east: String(bbox.east),
  });
  const res = await fetch(`/api/traffic-lights?${params.toString()}`);
  if (!res.ok) return {lights: [], available: false};
  return res.json();
}

export async function fetchPlaceHours(
  place: Pick<PlaceResult, 'name' | 'lat' | 'lon' | 'openingHoursRaw'>,
  lang: AppLanguage,
): Promise<OpeningHoursInfo | null> {
  if (place.openingHoursRaw) {
    const parsed = parseOsmOpeningHours(place.openingHoursRaw, lang);
    if (parsed) return parsed;
  }
  try {
    const params = new URLSearchParams({
      lat: String(place.lat),
      lon: String(place.lon),
      name: place.name || '',
      lang,
    });
    const res = await fetch(`/api/place-hours?${params.toString()}`);
    if (!res.ok) return null;
    const data = await res.json();
    if (!data?.available) return null;
    if (data.source === 'google' && data.googleOpeningHours) {
      return parseGoogleOpeningHours(data.googleOpeningHours, lang);
    }
    if (data.openingHoursRaw) {
      return parseOsmOpeningHours(data.openingHoursRaw, lang);
    }
    return null;
  } catch {
    return null;
  }
}

export type AlongRouteCategory =
  | 'toilet'
  | 'rest_area'
  | 'fuel'
  | 'restaurant'
  | 'hotel'
  | 'hospital'
  | 'mall'
  | 'airport'
  | 'text';

export async function searchAlongRoute(
  category: AlongRouteCategory,
  coords: Array<[number, number]>,
  lang: AppLanguage,
  query?: string,
): Promise<AlongRoutePlace[]> {
  try {
    const res = await fetch('/api/search-along-route', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({category, coords, lang, query: query || ''}),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const list = Array.isArray(data?.results) ? data.results : [];
    return list.map((item: any) => ({
      ...item,
      openingHours: item.openingHoursRaw ? parseOsmOpeningHours(item.openingHoursRaw, lang) || undefined : undefined,
    }));
  } catch {
    return [];
  }
}

export async function fetchFreeStreetView(
  lat: number,
  lon: number,
  lang: AppLanguage,
): Promise<import('../types/navigation').FreeStreetViewResponse> {
  try {
    const params = new URLSearchParams({
      lat: String(lat),
      lon: String(lon),
      lang,
    });
    const res = await fetch(`/api/street-view?${params.toString()}`);
    if (!res.ok) {
      return {available: false, photos: [], radiusSearchedM: 0, sourcesChecked: []};
    }
    return res.json();
  } catch {
    return {available: false, photos: [], radiusSearchedM: 0, sourcesChecked: []};
  }
}
