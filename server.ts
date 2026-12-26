import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import {fileURLToPath} from 'url';
import {GoogleGenAI} from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Server-side API keys (never exposed to browser or APK)
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();
const audioAi = GEMINI_API_KEY
  ? new GoogleGenAI({
      apiKey: GEMINI_API_KEY,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

const TOMTOM_API_KEY = (process.env.TOMTOM_API_KEY || '').trim();
const DEFAULT_OSRM_BASE = 'https://router.project-osrm.org';
const CONFIGURED_OSRM_BASE = (process.env.OSRM_BASE_URL || '').trim();

function getSafeOsrmBase(): string {
  if (!CONFIGURED_OSRM_BASE) return DEFAULT_OSRM_BASE;
  try {
    const parsed = new URL(CONFIGURED_OSRM_BASE);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return DEFAULT_OSRM_BASE;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return DEFAULT_OSRM_BASE;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return DEFAULT_OSRM_BASE;
  }
}

const OSRM_BASE_URL = getSafeOsrmBase();
const USER_AGENT = 'ImranMaps/1.0 (Smart GPS Navigation PWA; OpenStreetMap client)';

// Simple TTL in-memory cache
interface CacheEntry<T> {
  expiresAt: number;
  data: T;
}

const responseCache = new Map<string, CacheEntry<unknown>>();

function getCached<T>(key: string): T | null {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  return entry.data as T;
}

function setCached<T>(key: string, data: T, ttlMs: number): void {
  if (responseCache.size > 300) {
    const oldest = responseCache.keys().next().value;
    if (oldest) responseCache.delete(oldest);
  }
  responseCache.set(key, {expiresAt: Date.now() + ttlMs, data});
}

function isValidCoord(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
}

function parseFiniteNumber(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : NaN;
}

async function fetchJsonWithTimeout(url: string, options: RequestInit = {}, timeoutMs = 10000): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        ...(options.headers || {}),
      },
    });
    if (!res.ok) {
      throw new Error(`Upstream HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

type TrafficLevel = 'blue' | 'yellow' | 'red' | 'black' | 'unavailable';

function classifyTrafficRatio(currentSpeed: number, freeFlowSpeed: number): TrafficLevel {
  if (!Number.isFinite(currentSpeed) || !Number.isFinite(freeFlowSpeed) || freeFlowSpeed <= 0) {
    return 'unavailable';
  }
  const ratio = currentSpeed / freeFlowSpeed;
  if (ratio >= 0.72) return 'blue';
  if (ratio >= 0.45) return 'yellow'; // Oren — jem sikit
  if (ratio >= 0.16) return 'red'; // Merah — jem betul, gerak sikit
  return 'black'; // Hitam — jem terus tak bergerak
}

function trafficLevelColor(level: TrafficLevel): string {
  switch (level) {
    case 'blue':
      return '#2563EB';
    case 'yellow':
      return '#F97316'; // Oren
    case 'red':
      return '#EF4444';
    case 'black':
      return '#0B0F19';
    default:
      return '#8B5CF6';
  }
}

function computeWeightedP90Speed(speedsKmh: number[], weights: number[]): number {
  const items: Array<{s: number; w: number}> = [];
  let totalW = 0;
  for (let i = 0; i < speedsKmh.length; i++) {
    const s = speedsKmh[i];
    const w = weights[i] > 0 ? weights[i] : 10;
    if (Number.isFinite(s) && s > 0) {
      items.push({s, w});
      totalW += w;
    }
  }
  if (items.length === 0 || totalW <= 0) return 55;
  items.sort((a, b) => a.s - b.s);
  const target = totalW * 0.9;
  let acc = 0;
  for (const item of items) {
    acc += item.w;
    if (acc >= target) return Math.max(35, item.s);
  }
  return Math.max(35, items[items.length - 1].s);
}

function classifyCorridorSpeed(speedKmh: number, refSpeedKmh: number): TrafficLevel {
  if (!Number.isFinite(speedKmh) || speedKmh <= 0) return 'unavailable';
  if (speedKmh < 12) return 'black';
  if (speedKmh < 20) return 'red';
  return classifyTrafficRatio(speedKmh, Math.max(35, refSpeedKmh));
}

function buildOsrmRoadSpeedSegments(
  coords: Array<[number, number]>,
  speedsMs: number[],
  distancesM: number[],
): {
  segments: Array<{
    coordinates: Array<[number, number]>;
    level: TrafficLevel;
    color: string;
    currentSpeed: number;
    freeFlowSpeed: number;
    startIndex: number;
    endIndex: number;
  }>;
  overallLevel: TrafficLevel;
} {
  if (!Array.isArray(coords) || coords.length < 2 || !Array.isArray(speedsMs) || speedsMs.length === 0) {
    return {segments: [], overallLevel: 'unavailable'};
  }

  const limit = Math.min(coords.length - 1, speedsMs.length);
  const speedsKmh: number[] = [];
  const weights: number[] = [];
  let weightedSpeedSum = 0;
  let totalWeight = 0;

  for (let i = 0; i < limit; i++) {
    const rawMs = Number(speedsMs[i]);
    const speedKmh = Number.isFinite(rawMs) && rawMs > 0 ? rawMs * 3.6 : 40;
    const dist = Number.isFinite(Number(distancesM[i])) && Number(distancesM[i]) > 0 ? Number(distancesM[i]) : 10;
    speedsKmh.push(speedKmh);
    weights.push(dist);
    weightedSpeedSum += speedKmh * dist;
    totalWeight += dist;
  }

  const refSpeedKmh = computeWeightedP90Speed(speedsKmh, weights);

  const segments: Array<{
    coordinates: Array<[number, number]>;
    level: TrafficLevel;
    color: string;
    currentSpeed: number;
    freeFlowSpeed: number;
    startIndex: number;
    endIndex: number;
  }> = [];

  let curLevel: TrafficLevel | null = null;
  let curStart = 0;
  let curCoords: Array<[number, number]> = [];
  let curSpeedSum = 0;
  let curSpeedCount = 0;

  const flush = (endIdx: number) => {
    if (curLevel && curCoords.length >= 2) {
      const avgKmh = Math.round(curSpeedSum / Math.max(1, curSpeedCount));
      segments.push({
        coordinates: curCoords,
        level: curLevel,
        color: trafficLevelColor(curLevel),
        currentSpeed: avgKmh,
        freeFlowSpeed: Math.round(refSpeedKmh),
        startIndex: curStart,
        endIndex: endIdx,
      });
    }
  };

  for (let i = 0; i < limit; i++) {
    const speedKmh = speedsKmh[i];
    const lvl = classifyCorridorSpeed(speedKmh, refSpeedKmh);
    if (lvl !== curLevel) {
      flush(i);
      curLevel = lvl;
      curStart = i;
      curCoords = [coords[i], coords[i + 1]];
      curSpeedSum = speedKmh;
      curSpeedCount = 1;
    } else {
      curCoords.push(coords[i + 1]);
      curSpeedSum += speedKmh;
      curSpeedCount += 1;
    }
  }
  flush(limit);

  const avgRouteKmh = totalWeight > 0 ? weightedSpeedSum / totalWeight : refSpeedKmh;
  return {
    segments,
    overallLevel: classifyCorridorSpeed(avgRouteKmh, refSpeedKmh),
  };
}

const app = express();
app.use(express.json({limit: '256kb'}));

// Security headers suitable for iframe preview & PWA
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({ok: true, service: 'IMRAN MAPS Proxy'});
});

// Free approximate IP-based location fallback (used ONLY when device GPS is unavailable/denied)
app.get('/api/ip-location', async (req, res) => {
  const fwd = req.headers['x-forwarded-for'];
  const rawIp = typeof fwd === 'string' ? fwd.split(',')[0].trim() : '';
  const isPrivateIp =
    !rawIp ||
    rawIp === '127.0.0.1' ||
    rawIp === '::1' ||
    rawIp.startsWith('10.') ||
    rawIp.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(rawIp);

  const safeIp = !isPrivateIp && /^[0-9a-fA-F.:]+$/.test(rawIp) ? rawIp : '';
  const cacheKey = `iploc:${safeIp || 'self'}`;
  const cached = getCached<any>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  try {
    const url = safeIp
      ? `https://get.geojs.io/v1/ip/geo/${encodeURIComponent(safeIp)}.json`
      : 'https://get.geojs.io/v1/ip/geo.json';
    const data = await fetchJsonWithTimeout(url, {}, 6000);
    const lat = parseFiniteNumber(data?.latitude);
    const lon = parseFiniteNumber(data?.longitude);
    if (isValidCoord(lat, lon)) {
      const payload = {
        available: true,
        lat,
        lon,
        city: String(data.city || ''),
        region: String(data.region || ''),
        country: String(data.country || ''),
        source: 'GeoJS IP',
      };
      setCached(cacheKey, payload, 10 * 60 * 1000);
      res.json(payload);
      return;
    }
  } catch {
    // try secondary free connector
  }

  try {
    const url = safeIp ? `https://ipwho.is/${encodeURIComponent(safeIp)}` : 'https://ipwho.is/';
    const data = await fetchJsonWithTimeout(url, {}, 6000);
    const lat = parseFiniteNumber(data?.latitude);
    const lon = parseFiniteNumber(data?.longitude);
    if (data?.success !== false && isValidCoord(lat, lon)) {
      const payload = {
        available: true,
        lat,
        lon,
        city: String(data.city || ''),
        region: String(data.region || ''),
        country: String(data.country || ''),
        source: 'ipwho.is',
      };
      setCached(cacheKey, payload, 10 * 60 * 1000);
      res.json(payload);
      return;
    }
  } catch {
    // ignore
  }

  res.json({available: false});
});

app.get('/api/capabilities', (_req, res) => {
  res.json({
    liveTrafficAvailable: Boolean(TOMTOM_API_KEY),
    aiVoiceAvailable: Boolean(audioAi),
    trafficProvider: TOMTOM_API_KEY ? 'TomTom Traffic Flow & Routing' : null,
    routingProvider: TOMTOM_API_KEY
      ? 'TomTom + OSRM + Valhalla (OpenStreetMap)'
      : 'OSRM + Valhalla (OpenStreetMap · Percuma)',
    geocodingProvider: 'Nominatim + Photon (OpenStreetMap · Percuma)',
    trafficLightsProvider: 'Overpass API (OpenStreetMap · Percuma)',
    avoidTollSupported: true,
  });
});

// Server-side AI TTS voice allowlist (prevents arbitrary client injection into speech_metadata)
const TTS_VOICE_ALLOWLIST: Record<
  string,
  {name: string; voice: 'Charon' | 'Fenrir' | 'Puck' | 'Kore' | 'Zephyr'; style: string; forcedLanguage?: 'en-US' | 'ms-MY'}
> = {
  charon_deep: {
    name: 'Haris',
    voice: 'Charon',
    style: 'Very deep, resonant, warm baritone male voice speaking clearly and calmly like a luxury car GPS navigator',
  },
  fenrir_bold: {
    name: 'Hakim',
    voice: 'Fenrir',
    style: 'Bold, firm, confident male voice with crisp, energetic road-guidance delivery',
  },
  puck_friendly: {
    name: 'Amir',
    voice: 'Puck',
    style: 'Warm, upbeat, friendly young male voice sounding natural, helpful, and encouraging',
  },
  charon_calm: {
    name: 'Zul',
    voice: 'Charon',
    style: 'Mature, relaxed, soothing low-pitched male voice speaking smoothly at a measured unhurried pace',
  },
  kore_clear: {
    name: 'Aisyah',
    voice: 'Kore',
    style: 'Clear, poised, warm female voice like a professional navigation announcer',
  },
  zephyr_gentle: {
    name: 'Yasmin',
    voice: 'Zephyr',
    style: 'Soft, gentle, soothing female voice speaking politely and calmly for stress-free driving',
  },
  kore_warm: {
    name: 'Farah',
    voice: 'Kore',
    style: 'Cheerful, bright, welcoming female voice with natural lively intonation',
  },
  zephyr_steady: {
    name: 'Nadia',
    voice: 'Zephyr',
    style: 'Mature, slightly lower-pitched, assured female voice delivering direct, confident navigation instructions',
  },
  defaults_google_maps: {
    name: 'Defaults Google Maps Voice',
    voice: 'Kore',
    forcedLanguage: 'en-US',
    style: 'Neutral, ultra-clear, calm, classic turn-by-turn English GPS navigation female voice with crisp, even pacing and concise studio delivery, no overly emotional inflection',
  },
};

const TONE_STYLE_NUANCES: Record<string, string> = {
  gentle: 'extra soft, warm, gentle, relaxed pacing',
  firm: 'crisp, authoritative, focused, direct cadence',
  bright: 'energetic, lively, friendly, upbeat expression',
};

const ttsAudioCache = new Map<string, CacheEntry<{data: string; mimeType: string; voiceName: string}>>();
let ttsQuotaCooldownUntil = 0;

// Multi-persona AI TTS endpoint (Bahasa Melayu & English via gemini-3.8-flash-lite-tts)
app.post('/api/tts', async (req, res) => {
  if (!audioAi) {
    res.status(503).json({
      available: false,
      error: 'AI TTS service is not configured on the server.',
    });
    return;
  }

  const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (rawText.length < 1 || rawText.length > 320) {
    res.status(400).json({available: false, error: 'Text must be between 1 and 320 characters.'});
    return;
  }

  const voiceId = typeof req.body?.voiceId === 'string' ? req.body.voiceId.trim() : 'charon_deep';
  const preset = TTS_VOICE_ALLOWLIST[voiceId] || TTS_VOICE_ALLOWLIST.charon_deep;
  const language = preset.forcedLanguage || (req.body?.language === 'en' ? 'en-US' : 'ms-MY');
  const tone = typeof req.body?.tone === 'string' ? req.body.tone.trim() : 'standard';
  const toneHint = TONE_STYLE_NUANCES[tone];
  const langPron = language === 'ms-MY' ? 'Malaysian Bahasa Melayu' : 'clear neutral English';
  const styleDesc = toneHint
    ? `${preset.style}; ${toneHint}; natural ${langPron} pronunciation`
    : `${preset.style}; natural ${langPron} pronunciation`;

  const cacheKey = `${voiceId}|${language}|${tone}|${rawText}`;
  const cachedEntry = ttsAudioCache.get(cacheKey);
  if (cachedEntry && Date.now() <= cachedEntry.expiresAt) {
    res.json({
      available: true,
      voiceId,
      voiceName: cachedEntry.data.voiceName,
      mimeType: cachedEntry.data.mimeType,
      data: cachedEntry.data.data,
    });
    return;
  }

  // Fail fast during active 429 cooldown so live navigation switches to spoken fallback without delay
  if (Date.now() < ttsQuotaCooldownUntil) {
    const retryAfterSec = Math.max(5, Math.ceil((ttsQuotaCooldownUntil - Date.now()) / 1000));
    res.status(429).json({
      available: false,
      error: 'TTS quota temporarily reached.',
      retryAfterSec,
    });
    return;
  }

  const runTts = async () => {
    return audioAi.interactions.create({
      model: 'gemini-3.8-flash-lite-tts',
      input: [
        {
          type: 'text',
          text: rawText,
          annotations: [
            {
              type: 'speech_metadata',
              style: styleDesc,
            },
          ],
        },
      ],
      response_format: {type: 'audio'},
      generation_config: {
        speech_config: [
          {
            language,
            voice: preset.voice,
          },
        ],
      },
      store: false,
    });
  };

  try {
    let interaction;
    try {
      interaction = await runTts();
    } catch (firstErr: any) {
      const firstStatus = Number(firstErr?.status || firstErr?.code);
      if (firstStatus === 400 || firstStatus === 429 || firstStatus === 403) throw firstErr;
      await new Promise((r) => setTimeout(r, 450));
      interaction = await runTts();
    }

    const audio = interaction.output_audio;
    if (!audio?.data) {
      res.status(502).json({available: false, error: 'Upstream TTS returned no audio data.'});
      return;
    }

    const mimeType = audio.mime_type || 'audio/wav';
    if (ttsAudioCache.size > 220) {
      const oldestKey = ttsAudioCache.keys().next().value;
      if (oldestKey) ttsAudioCache.delete(oldestKey);
    }
    ttsAudioCache.set(cacheKey, {
      expiresAt: Date.now() + 6 * 60 * 60 * 1000,
      data: {data: audio.data, mimeType, voiceName: preset.name},
    });

    res.json({
      available: true,
      voiceId,
      voiceName: preset.name,
      mimeType,
      data: audio.data,
    });
  } catch (err: any) {
    const status = Number(err?.status || err?.code);
    if (status === 429) {
      ttsQuotaCooldownUntil = Date.now() + 45_000;
    }
    const msg =
      status === 429
        ? 'TTS quota temporarily reached.'
        : 'AI TTS generation temporarily unavailable.';
    res.status(status === 429 ? 429 : 502).json({
      available: false,
      error: msg,
      ...(status === 429 ? {retryAfterSec: 45} : {}),
    });
  }
});

function parseDirectCoordinates(raw: string): {lat: number; lon: number} | null {
  const s = raw.trim();
  // Match Google Maps "@lat,lon" URLs or query params
  const urlMatch = s.match(/@(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
  if (urlMatch) {
    const la = Number(urlMatch[1]);
    const lo = Number(urlMatch[2]);
    if (isValidCoord(la, lo)) return {lat: la, lon: lo};
  }
  const plainMatch = s.match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (plainMatch) {
    const la = Number(plainMatch[1]);
    const lo = Number(plainMatch[2]);
    if (isValidCoord(la, lo)) return {lat: la, lon: lo};
  }
  return null;
}

function buildRichDisplayName(addr: any, fallback: string): string {
  if (!addr || typeof addr !== 'object') return fallback;
  const streetPart = [addr.house_number, addr.road || addr.pedestrian || addr.path || addr.track]
    .filter(Boolean)
    .join(' ');
  const locality = addr.hamlet || addr.neighbourhood || addr.quarter || addr.suburb || addr.village || addr.isolated_dwelling || '';
  const town = addr.city || addr.town || addr.city_district || addr.district || addr.county || '';
  const state = addr.state || '';
  const postcode = addr.postcode || '';
  const parts = [streetPart, locality, town, [postcode, state].filter(Boolean).join(' '), addr.country].filter(Boolean);
  const deduped: string[] = [];
  for (const p of parts) {
    const norm = String(p).trim();
    if (norm && !deduped.some((d) => d.toLowerCase() === norm.toLowerCase())) {
      deduped.push(norm);
    }
  }
  return deduped.length > 0 ? deduped.join(', ') : fallback;
}

function approxDistMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * 111320;
  const dLon = (lon2 - lon1) * 111320 * Math.cos(((lat1 + lat2) * Math.PI) / 360);
  return Math.hypot(dLat, dLon);
}

function mapNominatimItem(item: any, q: string) {
  const addr = item?.address || {};
  const namedName = item?.namedetails?.name || item?.name || '';
  const streetName = [addr.house_number, addr.road].filter(Boolean).join(' ');
  const localName = namedName || streetName || addr.hamlet || addr.village || addr.neighbourhood || item?.display_name?.split(',')[0] || q;
  const richDisplay = item?.display_name || buildRichDisplayName(addr, String(localName));
  return {
    id: String(item.place_id ?? `nom-${item.lat},${item.lon}`),
    name: String(localName),
    displayName: String(richDisplay),
    lat: Number(item.lat),
    lon: Number(item.lon),
    type: String(item.type || item.class || 'place'),
    category: String(item.category || item.class || ''),
    road: String(addr.road || addr.hamlet || addr.village || ''),
    openingHoursRaw: typeof item?.extratags?.opening_hours === 'string' ? item.extratags.opening_hours : undefined,
  };
}

function mapPhotonFeature(f: any, i: number, q: string) {
  const coords = f?.geometry?.coordinates || [];
  const p = f?.properties || {};
  const streetPart = [p.housenumber, p.street].filter(Boolean).join(' ');
  const parts = [
    p.name,
    streetPart,
    p.locality || p.district || p.suburb,
    p.city || p.county,
    [p.postcode, p.state].filter(Boolean).join(' '),
    p.country,
  ].filter(Boolean);
  const deduped: string[] = [];
  for (const part of parts) {
    const norm = String(part).trim();
    if (norm && !deduped.some((d) => d.toLowerCase() === norm.toLowerCase())) {
      deduped.push(norm);
    }
  }
  const bestName = p.name || streetPart || p.locality || p.district || p.city || q;
  return {
    id: String(p.osm_id ? `photon-${p.osm_type || 'n'}-${p.osm_id}` : `photon-${i}-${coords[1]},${coords[0]}`),
    name: String(bestName),
    displayName: deduped.join(', ') || String(bestName),
    lat: Number(coords[1]),
    lon: Number(coords[0]),
    type: String(p.osm_value || p.type || 'place'),
    category: String(p.osm_key || ''),
    road: String(p.street || p.locality || ''),
  };
}

// Geocoding proxy: parallel OpenStreetMap Nominatim + Photon (finds remote kampung, lorong & hidden addresses)
app.get('/api/geocode', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2 || q.length > 220) {
    res.status(400).json({error: 'Query must be between 2 and 220 characters.'});
    return;
  }
  const lang = req.query.lang === 'en' ? 'en,ms' : 'ms,en';
  const lat = parseFiniteNumber(req.query.lat);
  const lon = parseFiniteNumber(req.query.lon);
  const hasBias = isValidCoord(lat, lon);

  // Instant direct coordinate or Google Maps URL parsing
  const directCoord = parseDirectCoordinates(q);
  if (directCoord) {
    res.json({
      results: [
        {
          id: `coord-${directCoord.lat.toFixed(5)},${directCoord.lon.toFixed(5)}`,
          name: `${directCoord.lat.toFixed(5)}, ${directCoord.lon.toFixed(5)}`,
          displayName: req.query.lang === 'en' ? 'Exact GPS Coordinates' : 'Koordinat GPS Tepat',
          lat: directCoord.lat,
          lon: directCoord.lon,
          type: 'coordinates',
          category: 'coordinates',
        },
      ],
      provider: 'Direct GPS Coordinates',
    });
    return;
  }

  const cacheKey = `geo2:${lang}:${q.toLowerCase()}:${hasBias ? `${lat.toFixed(1)},${lon.toFixed(1)}` : 'none'}`;
  const cached = getCached<any>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  const nomParams = new URLSearchParams({
    q,
    format: 'jsonv2',
    addressdetails: '1',
    extratags: '1',
    namedetails: '1',
    dedupe: '0',
    limit: '10',
    'accept-language': lang,
  });
  if (hasBias) {
    const d = 1.2;
    nomParams.set('viewbox', `${(lon - d).toFixed(4)},${(lat + d).toFixed(4)},${(lon + d).toFixed(4)},${(lat - d).toFixed(4)}`);
    nomParams.set('bounded', '0');
  }

  const pParams = new URLSearchParams({
    q,
    limit: '10',
    lang: req.query.lang === 'en' ? 'en' : 'default',
  });
  if (hasBias) {
    pParams.set('lat', String(lat));
    pParams.set('lon', String(lon));
  }

  const [nomRes, photonRes] = await Promise.allSettled([
    fetchJsonWithTimeout(`https://nominatim.openstreetmap.org/search?${nomParams.toString()}`, {}, 8000),
    fetchJsonWithTimeout(`https://photon.komoot.io/api/?${pParams.toString()}`, {}, 8000),
  ]);

  let merged: Array<{
    id: string;
    name: string;
    displayName: string;
    lat: number;
    lon: number;
    type: string;
    category: string;
    road?: string;
  }> = [];

  if (nomRes.status === 'fulfilled' && Array.isArray(nomRes.value)) {
    merged.push(
      ...nomRes.value
        .map((item: any) => mapNominatimItem(item, q))
        .filter((r: any) => isValidCoord(r.lat, r.lon)),
    );
  }
  if (photonRes.status === 'fulfilled' && Array.isArray(photonRes.value?.features)) {
    merged.push(
      ...photonRes.value.features
        .map((f: any, i: number) => mapPhotonFeature(f, i, q))
        .filter((r: any) => isValidCoord(r.lat, r.lon)),
    );
  }

  // Broader global Nominatim fallback if biased search returned fewer than 3 hits
  if (merged.length < 3 && hasBias) {
    try {
      const globalParams = new URLSearchParams({
        q,
        format: 'jsonv2',
        addressdetails: '1',
        extratags: '1',
        namedetails: '1',
        dedupe: '0',
        limit: '10',
        'accept-language': lang,
      });
      const globalRaw = await fetchJsonWithTimeout(`https://nominatim.openstreetmap.org/search?${globalParams.toString()}`, {}, 7500);
      if (Array.isArray(globalRaw)) {
        merged.push(
          ...globalRaw
            .map((item: any) => mapNominatimItem(item, q))
            .filter((r: any) => isValidCoord(r.lat, r.lon)),
        );
      }
    } catch {
      // ignore optional fallback error
    }
  }

  if (merged.length === 0 && nomRes.status === 'rejected' && photonRes.status === 'rejected') {
    res.status(502).json({error: 'Geocoding service temporarily unavailable.', results: []});
    return;
  }

  // Deduplicate by proximity (< 40m) and matching normalized name
  const unique: typeof merged = [];
  for (const item of merged) {
    const normName = item.name.toLowerCase().trim();
    const isDup = unique.some(
      (u) =>
        u.name.toLowerCase().trim() === normName &&
        approxDistMeters(u.lat, u.lon, item.lat, item.lon) < 40,
    );
    if (!isDup) unique.push(item);
    if (unique.length >= 14) break;
  }

  const provider =
    nomRes.status === 'fulfilled' && photonRes.status === 'fulfilled'
      ? 'OpenStreetMap Nominatim + Photon'
      : nomRes.status === 'fulfilled'
        ? 'OpenStreetMap Nominatim'
        : 'Photon (OpenStreetMap)';
  const payload = {results: unique, provider};
  setCached(cacheKey, payload, 5 * 60 * 1000);
  res.json(payload);
});

// Reverse geocoding proxy (Nominatim zoom=18 + Photon fallback for remote locations)
app.get('/api/reverse', async (req, res) => {
  const lat = parseFiniteNumber(req.query.lat);
  const lon = parseFiniteNumber(req.query.lon);
  if (!isValidCoord(lat, lon)) {
    res.status(400).json({error: 'Invalid coordinates.'});
    return;
  }
  const lang = req.query.lang === 'en' ? 'en,ms' : 'ms,en';
  const cacheKey = `rev2:${lang}:${lat.toFixed(4)},${lon.toFixed(4)}`;
  const cached = getCached<any>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  try {
    const params = new URLSearchParams({
      lat: String(lat),
      lon: String(lon),
      format: 'jsonv2',
      addressdetails: '1',
      namedetails: '1',
      extratags: '1',
      zoom: '18',
      'accept-language': lang,
    });
    const url = `https://nominatim.openstreetmap.org/reverse?${params.toString()}`;
    const raw = await fetchJsonWithTimeout(url, {}, 8000);
    if (!raw || raw.error) throw new Error('nominatim_empty');
    const addr = raw?.address || {};
    const streetPart = [addr.house_number, addr.road || addr.pedestrian || addr.track].filter(Boolean).join(' ');
    const locality = addr.hamlet || addr.village || addr.neighbourhood || addr.suburb || addr.isolated_dwelling || '';
    const name =
      raw?.namedetails?.name ||
      raw?.name ||
      streetPart ||
      locality ||
      raw?.display_name?.split(',')[0] ||
      `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    const displayName = raw?.display_name || buildRichDisplayName(addr, `${lat.toFixed(5)}, ${lon.toFixed(5)}`);
    const payload = {
      name: String(name),
      displayName: String(displayName),
      lat,
      lon,
      road: String(addr.road || locality || ''),
      type: String(raw?.type || raw?.class || 'place'),
      category: String(raw?.category || raw?.class || ''),
      openingHoursRaw: typeof raw?.extratags?.opening_hours === 'string' ? raw.extratags.opening_hours : undefined,
      provider: 'OpenStreetMap Nominatim',
    };
    setCached(cacheKey, payload, 10 * 60 * 1000);
    res.json(payload);
  } catch {
    // Fallback to Photon reverse geocoding before raw coordinates
    try {
      const pRaw = await fetchJsonWithTimeout(
        `https://photon.komoot.io/reverse?lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lon))}&limit=1`,
        {},
        7000,
      );
      const feat = Array.isArray(pRaw?.features) ? pRaw.features[0] : null;
      if (feat) {
        const mapped = mapPhotonFeature(feat, 0, `${lat.toFixed(5)}, ${lon.toFixed(5)}`);
        const payload = {
          name: mapped.name,
          displayName: mapped.displayName,
          lat,
          lon,
          road: mapped.road || '',
          type: mapped.type,
          category: mapped.category,
          provider: 'Photon (OpenStreetMap)',
        };
        setCached(cacheKey, payload, 10 * 60 * 1000);
        res.json(payload);
        return;
      }
    } catch {
      // fall through to raw coordinates
    }
    res.json({
      name: `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
      displayName: `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
      lat,
      lon,
      road: '',
      type: 'place',
      category: '',
      provider: 'Coordinates fallback',
    });
  }
});

// Helper functions for free Wikimedia/Wikipedia real place photo lookup
const SKIP_PHOTO_KEYWORDS =
  /(flag|coat[_ ]of[_ ]arms|logo|icon|map|locator|seal|emblem|diagram|chart|symbol|stamp|banner|signature|graffiti|plaque|poster|blank|placeholder)/i;

function isSafePhotoUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (!host.endsWith('wikimedia.org') && !host.endsWith('wikipedia.org')) return false;
    const p = parsed.pathname.toLowerCase();
    if (p.endsWith('.svg') || p.endsWith('.pdf') || p.endsWith('.tif') || p.endsWith('.tiff')) return false;
    if (!/\.(jpe?g|png|webp)(\b|$)/i.test(p)) return false;
    if (SKIP_PHOTO_KEYWORDS.test(decodeURIComponent(p))) return false;
    return true;
  } catch {
    return false;
  }
}

function tokenizePlaceName(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !['the', 'dan', 'for', 'near', 'jalan', 'lorong', 'taman', 'kuala', 'lumpur', 'malaysia', 'bandar'].includes(w));
}

function hasTitleOverlap(queryName: string, candidateTitle: string): boolean {
  const qNorm = queryName.toLowerCase().trim();
  const cNorm = candidateTitle.toLowerCase().trim();
  if (!qNorm || !cNorm) return false;
  if (cNorm.includes(qNorm) || qNorm.includes(cNorm)) return true;
  const qTokens = tokenizePlaceName(qNorm);
  const cTokens = new Set(tokenizePlaceName(cNorm));
  if (qTokens.length === 0) return false;
  const matches = qTokens.filter((t) => cTokens.has(t)).length;
  return matches >= Math.min(2, qTokens.length);
}

async function queryWikipediaPhoto(
  host: 'ms.wikipedia.org' | 'en.wikipedia.org',
  cleanName: string,
  lat: number,
  lon: number,
): Promise<{url: string; attribution: string; source: string} | null> {
  // 1) Search by cleaned place name
  if (cleanName.length >= 3) {
    try {
      const params = new URLSearchParams({
        action: 'query',
        generator: 'search',
        gsrsearch: cleanName,
        gsrlimit: '4',
        prop: 'pageimages',
        piprop: 'thumbnail|name',
        pithumbsize: '480',
        format: 'json',
      });
      const data = await fetchJsonWithTimeout(`https://${host}/w/api.php?${params.toString()}`, {}, 6000);
      const pages = data?.query?.pages ? Object.values(data.query.pages) : [];
      const sorted = (pages as any[]).sort((a, b) => Number(a.index || 99) - Number(b.index || 99));
      for (const page of sorted) {
        const title = String(page?.title || '');
        const thumb = page?.thumbnail?.source;
        if (hasTitleOverlap(cleanName, title) && isSafePhotoUrl(thumb)) {
          return {
            url: thumb,
            attribution: `${title} · Wikipedia`,
            source: host,
          };
        }
      }
    } catch {
      // ignore and continue to geosearch
    }
  }

  // 2) Nearby geosearch within 250m (only if name matches article title)
  try {
    const params = new URLSearchParams({
      action: 'query',
      generator: 'geosearch',
      ggscoord: `${lat}|${lon}`,
      ggsradius: '250',
      ggslimit: '6',
      prop: 'pageimages',
      piprop: 'thumbnail|name',
      pithumbsize: '480',
      format: 'json',
    });
    const data = await fetchJsonWithTimeout(`https://${host}/w/api.php?${params.toString()}`, {}, 6000);
    const pages = data?.query?.pages ? Object.values(data.query.pages) : [];
    for (const page of pages as any[]) {
      const title = String(page?.title || '');
      const thumb = page?.thumbnail?.source;
      if (isSafePhotoUrl(thumb) && (cleanName.length < 3 || hasTitleOverlap(cleanName, title))) {
        return {
          url: thumb,
          attribution: `${title} · Wikipedia`,
          source: host,
        };
      }
    }
  } catch {
    // ignore
  }

  return null;
}

async function queryCommonsPhoto(
  cleanName: string,
): Promise<{url: string; attribution: string; source: string} | null> {
  if (cleanName.length < 4) return null;
  try {
    const params = new URLSearchParams({
      action: 'query',
      generator: 'search',
      gsrnamespace: '6',
      gsrsearch: `${cleanName} filetype:bitmap`,
      gsrlimit: '5',
      prop: 'imageinfo',
      iiprop: 'url|mime',
      iiurlwidth: '480',
      format: 'json',
    });
    const data = await fetchJsonWithTimeout(`https://commons.wikimedia.org/w/api.php?${params.toString()}`, {}, 6500);
    const pages = data?.query?.pages ? Object.values(data.query.pages) : [];
    const sorted = (pages as any[]).sort((a, b) => Number(a.index || 99) - Number(b.index || 99));
    for (const page of sorted) {
      const title = String(page?.title || '').replace(/^File:/i, '');
      const info = Array.isArray(page?.imageinfo) ? page.imageinfo[0] : null;
      const mime = String(info?.mime || '').toLowerCase();
      const thumbUrl = info?.thumburl || info?.url;
      if (
        (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp') &&
        hasTitleOverlap(cleanName, title) &&
        isSafePhotoUrl(thumbUrl)
      ) {
        return {
          url: thumbUrl,
          attribution: 'Wikimedia Commons',
          source: 'commons.wikimedia.org',
        };
      }
    }
  } catch {
    // ignore
  }
  return null;
}

// Free real place photo lookup (Wikipedia PageImages + Wikimedia Commons, zero API key required)
app.get('/api/place-photo', async (req, res) => {
  const lat = parseFiniteNumber(req.query.lat);
  const lon = parseFiniteNumber(req.query.lon);
  if (!isValidCoord(lat, lon)) {
    res.status(400).json({available: false, error: 'Invalid coordinates.'});
    return;
  }
  const rawName = typeof req.query.name === 'string' ? req.query.name.trim() : '';
  const cleanName = rawName.split(',')[0].trim().slice(0, 100);
  const lang = req.query.lang === 'en' ? 'en' : 'ms';
  const cacheKey = `photo:${lang}:${cleanName.toLowerCase()}:${lat.toFixed(3)},${lon.toFixed(3)}`;
  const cached = getCached<any>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  const hosts: Array<'ms.wikipedia.org' | 'en.wikipedia.org'> =
    lang === 'en' ? ['en.wikipedia.org', 'ms.wikipedia.org'] : ['ms.wikipedia.org', 'en.wikipedia.org'];

  let found: {url: string; attribution: string; source: string} | null = null;
  for (const host of hosts) {
    found = await queryWikipediaPhoto(host, cleanName, lat, lon);
    if (found) break;
  }
  if (!found && cleanName.length >= 4) {
    found = await queryCommonsPhoto(cleanName);
  }

  if (found) {
    const payload = {available: true, ...found};
    setCached(cacheKey, payload, 6 * 60 * 60 * 1000);
    res.json(payload);
    return;
  }

  const miss = {available: false};
  setCached(cacheKey, miss, 15 * 60 * 1000);
  res.json(miss);
});

// Traffic Flow Segment sampling (only real provider data when TOMTOM_API_KEY is configured)
app.post('/api/traffic', async (req, res) => {
  const updatedAt = new Date().toISOString();
  if (!TOMTOM_API_KEY) {
    res.json({
      available: false,
      reason: 'no_provider_key',
      updatedAt,
      segments: [],
      overallLevel: 'unavailable',
      message: 'TRAFFIC DATA UNAVAILABLE',
    });
    return;
  }

  const points: unknown = req.body?.points;
  if (!Array.isArray(points) || points.length === 0) {
    res.status(400).json({error: 'Provide route sample points.'});
    return;
  }

  // Clamp to max 10 evenly distributed sample coordinates
  const validPts: Array<[number, number]> = [];
  for (const pt of points.slice(0, 12)) {
    if (Array.isArray(pt) && pt.length >= 2) {
      const lon = parseFiniteNumber(pt[0]);
      const lat = parseFiniteNumber(pt[1]);
      if (isValidCoord(lat, lon)) validPts.push([lon, lat]);
    }
  }
  if (validPts.length === 0) {
    res.status(400).json({error: 'No valid coordinates provided.'});
    return;
  }

  try {
    const cacheKey = `tf:${validPts.map(([lo, la]) => `${la.toFixed(3)},${lo.toFixed(3)}`).join('|')}`;
    const cached = getCached<any>(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    const sampleResults = await Promise.all(
      validPts.slice(0, 8).map(async ([lon, lat]) => {
        const url = `https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json?point=${encodeURIComponent(`${lat},${lon}`)}&unit=KMPH&key=${encodeURIComponent(TOMTOM_API_KEY)}`;
        try {
          const data = await fetchJsonWithTimeout(url, {}, 6500);
          const fsd = data?.flowSegmentData;
          if (!fsd) return null;
          const currentSpeed = Number(fsd.currentSpeed);
          const freeFlowSpeed = Number(fsd.freeFlowSpeed);
          const level = classifyTrafficRatio(currentSpeed, freeFlowSpeed);
          const coords = Array.isArray(fsd.coordinates?.coordinate)
            ? fsd.coordinates.coordinate
                .map((c: any) => [Number(c.longitude), Number(c.latitude)] as [number, number])
                .filter(([lo, la]: [number, number]) => isValidCoord(la, lo))
            : [];
          return {
            lat,
            lon,
            currentSpeed,
            freeFlowSpeed,
            confidence: Number(fsd.confidence ?? 0),
            roadClosure: Boolean(fsd.roadClosure),
            level,
            color: trafficLevelColor(level),
            coordinates: coords,
          };
        } catch {
          return null;
        }
      }),
    );

    const segments = sampleResults.filter((s): s is NonNullable<typeof s> => s !== null);
    if (segments.length === 0) {
      res.json({
        available: false,
        reason: 'upstream_empty',
        updatedAt,
        segments: [],
        overallLevel: 'unavailable',
        message: 'TRAFFIC DATA UNAVAILABLE',
      });
      return;
    }

    const severityRank: Record<TrafficLevel, number> = {
      unavailable: 0,
      blue: 1,
      yellow: 2,
      red: 3,
      black: 4,
    };
    let worst: TrafficLevel = 'blue';
    for (const s of segments) {
      if (severityRank[s.level] > severityRank[worst]) worst = s.level;
    }

    const payload = {
      available: true,
      provider: 'TomTom Live Traffic Flow',
      updatedAt,
      segments,
      overallLevel: worst,
      overallColor: trafficLevelColor(worst),
    };
    setCached(cacheKey, payload, 60 * 1000);
    res.json(payload);
  } catch {
    res.json({
      available: false,
      reason: 'upstream_error',
      updatedAt,
      segments: [],
      overallLevel: 'unavailable',
      message: 'TRAFFIC DATA UNAVAILABLE',
    });
  }
});

// Helper to map TomTom routes into unified route format when TOMTOM_API_KEY is available
async function fetchTomTomRoutes(
  from: [number, number],
  to: [number, number],
  avoidTolls: boolean,
  lang: string,
): Promise<any[]> {
  const params = new URLSearchParams({
    key: TOMTOM_API_KEY,
    traffic: 'true',
    travelMode: 'car',
    instructionsType: 'coded',
    language: lang === 'en' ? 'en-US' : 'ms-MY',
    sectionType: 'traffic',
    maxAlternatives: '3',
    routeRepresentation: 'polyline',
    computeTravelTimeFor: 'all',
  });
  if (avoidTolls) params.set('avoid', 'tollRoads');

  const locations = `${from[1]},${from[0]}:${to[1]},${to[0]}`;
  const url = `https://api.tomtom.com/routing/1/calculateRoute/${encodeURIComponent(locations)}/json?${params.toString()}`;
  const data = await fetchJsonWithTimeout(url, {}, 12000);
  if (!Array.isArray(data?.routes)) return [];

  return data.routes.map((rt: any, idx: number) => {
    const leg = rt.legs?.[0];
    const pts: Array<[number, number]> = Array.isArray(leg?.points)
      ? leg.points.map((p: any) => [Number(p.longitude), Number(p.latitude)] as [number, number])
      : [];
    const summary = rt.summary || {};
    const travelSec = Number(summary.travelTimeInSeconds || 0);
    const noTrafficSec = Number(summary.noTrafficTravelTimeInSeconds || travelSec);
    const delaySec = Math.max(0, Number(summary.trafficDelayInSeconds ?? (travelSec - noTrafficSec)));
    const distanceM = Number(summary.lengthInMeters || 0);

    const trafficRatio = travelSec > 0 ? noTrafficSec / travelSec : 1;
    const overallTraffic: TrafficLevel = classifyTrafficRatio(trafficRatio * 100, 100);

    const sections = Array.isArray(rt.sections) ? rt.sections : [];
    const trafficSegments: Array<{
      coordinates: Array<[number, number]>;
      level: TrafficLevel;
      color: string;
      startIndex: number;
      endIndex: number;
    }> = [];
    for (const sec of sections) {
      if (sec.sectionType === 'TRAFFIC' && typeof sec.startPointIndex === 'number' && typeof sec.endPointIndex === 'number') {
        const segCoords = pts.slice(sec.startPointIndex, sec.endPointIndex + 1);
        if (segCoords.length >= 2) {
          let level: TrafficLevel = 'blue';
          const mag = Number(sec.magnitudeOfDelay ?? 0);
          if (mag >= 4) level = 'black';
          else if (mag === 3) level = 'red';
          else if (mag === 2 || mag === 1) level = 'yellow';
          else level = 'blue';
          trafficSegments.push({
            coordinates: segCoords,
            level,
            color: trafficLevelColor(level),
            startIndex: sec.startPointIndex,
            endIndex: sec.endPointIndex,
          });
        }
      }
    }

    const instructions = Array.isArray(rt.guidance?.instructions) ? rt.guidance.instructions : [];
    const steps = instructions.map((ins: any, sIdx: number) => {
      const m = String(ins.maneuver || 'STRAIGHT').toUpperCase();
      let type = 'continue';
      let modifier = 'straight';
      if (m.includes('ARRIVE')) type = 'arrive';
      else if (m.includes('DEPART')) type = 'depart';
      else if (m.includes('ROUNDABOUT')) type = 'roundabout';
      else if (m.includes('UTURN')) { type = 'turn'; modifier = 'uturn'; }
      else if (m.includes('SHARP_LEFT')) { type = 'turn'; modifier = 'sharp left'; }
      else if (m.includes('SHARP_RIGHT')) { type = 'turn'; modifier = 'sharp right'; }
      else if (m.includes('SLIGHT_LEFT') || m.includes('KEEP_LEFT')) { type = 'turn'; modifier = 'slight left'; }
      else if (m.includes('SLIGHT_RIGHT') || m.includes('KEEP_RIGHT')) { type = 'turn'; modifier = 'slight right'; }
      else if (m.includes('LEFT')) { type = 'turn'; modifier = 'left'; }
      else if (m.includes('RIGHT')) { type = 'turn'; modifier = 'right'; }
      else if (m.includes('ENTER_MOTORWAY') || m.includes('MOTORWAY')) type = 'on ramp';
      else if (m.includes('EXIT_MOTORWAY') || m.includes('TAKE_EXIT')) type = 'off ramp';
      else if (m.includes('MERGE')) type = 'merge';

      const nextOffset = instructions[sIdx + 1]?.routeOffsetInMeters ?? distanceM;
      const stepDist = Math.max(0, Number(nextOffset) - Number(ins.routeOffsetInMeters ?? 0));
      return {
        index: sIdx,
        distance: stepDist,
        duration: distanceM > 0 ? (stepDist / distanceM) * travelSec : 0,
        name: String(ins.street || ins.roadNumbers?.[0] || ''),
        ref: String(ins.roadNumbers?.join(', ') || ''),
        type,
        modifier,
        exit: Number(ins.roundaboutExitNumber) > 0 ? Number(ins.roundaboutExitNumber) : undefined,
        location: [Number(ins.point?.longitude ?? from[0]), Number(ins.point?.latitude ?? from[1])] as [number, number],
        rawInstruction: String(ins.message || ''),
        hasToll: Boolean(ins.street && /toll|tol/i.test(ins.street)),
        isTunnel: /tunnel|terowong/i.test(String(ins.message || ins.street || '')),
        isBridge: /bridge|flyover|jejambat|viaduct|overpass/i.test(String(ins.message || ins.street || '')),
      };
    });

    return {
      id: `${avoidTolls ? 'tomtom-notoll' : 'tomtom'}-${idx}`,
      provider: 'TomTom Live Traffic Routing',
      category: avoidTolls ? 'avoid_toll' : idx === 0 ? 'fastest' : 'alternative',
      distance: distanceM,
      duration: travelSec,
      baseDuration: noTrafficSec,
      trafficDelay: delaySec,
      trafficAvailable: true,
      trafficSource: 'tomtom_live',
      trafficLevel: overallTraffic,
      trafficColor: trafficLevelColor(overallTraffic),
      trafficSegments,
      hasToll: avoidTolls ? false : Boolean(sections.some((s: any) => s.sectionType === 'TOLL_ROAD')),
      tollInfoAvailable: true,
      geometry: {type: 'LineString', coordinates: pts},
      steps,
    };
  });
}

// Decode Valhalla/Google precision-6 polyline to [lon, lat] coordinates
function decodePolyline6(encoded: string): Array<[number, number]> {
  const coords: Array<[number, number]> = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  while (index < encoded.length) {
    let result = 0;
    let shift = 0;
    let b: number;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;

    result = 0;
    shift = 0;
    do {
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lon += result & 1 ? ~(result >> 1) : result >> 1;

    coords.push([lon / 1e6, lat / 1e6]);
  }
  return coords;
}

// Free OpenStreetMap Valhalla connector (supports true avoid_tolls & shortest routing with zero API key!)
async function fetchValhallaAvoidTollRoute(
  from: [number, number],
  to: [number, number],
  shortest: boolean,
  lang: string,
  bearing?: number | null,
): Promise<any | null> {
  const originLoc: Record<string, unknown> = {lon: from[0], lat: from[1]};
  if (bearing != null && Number.isFinite(bearing)) {
    originLoc.heading = Math.round(((bearing % 360) + 360) % 360);
    originLoc.heading_tolerance = 55;
  }
  const body = {
    locations: [
      originLoc,
      {lon: to[0], lat: to[1]},
    ],
    costing: 'auto',
    costing_options: {
      auto: {
        use_tolls: shortest ? 0.5 : 0,
        shortest,
      },
    },
    directions_options: {
      units: 'kilometers',
      language: lang === 'en' ? 'en-US' : 'ms-MY',
    },
  };
  const data = await fetchJsonWithTimeout(
    'https://valhalla1.openstreetmap.de/route',
    {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body),
    },
    9000,
  );
  const trip = data?.trip;
  const leg = trip?.legs?.[0];
  if (!trip || !leg || typeof leg.shape !== 'string') return null;

  const coords = decodePolyline6(leg.shape);
  if (coords.length < 2) return null;

  const maneuvers = Array.isArray(leg.maneuvers) ? leg.maneuvers : [];
  const steps = maneuvers.map((m: any, idx: number) => {
    const t = Number(m.type ?? 0);
    let type = 'continue';
    let modifier = 'straight';
    if (t === 4 || t === 5 || t === 6) type = 'arrive';
    else if (t === 1 || t === 2 || t === 3) type = 'depart';
    else if (t === 26 || t === 27) type = 'roundabout';
    else if (t === 12 || t === 13) { type = 'turn'; modifier = 'uturn'; }
    else if (t === 15) { type = 'turn'; modifier = 'left'; }
    else if (t === 10) { type = 'turn'; modifier = 'right'; }
    else if (t === 16 || t === 24) { type = 'turn'; modifier = 'slight left'; }
    else if (t === 9 || t === 23) { type = 'turn'; modifier = 'slight right'; }
    else if (t === 14) { type = 'turn'; modifier = 'sharp left'; }
    else if (t === 11) { type = 'turn'; modifier = 'sharp right'; }
    else if (t === 18 || t === 19) type = 'on ramp';
    else if (t === 20 || t === 21) type = 'off ramp';
    else if (t === 25) type = 'merge';

    const shapeIdx = Math.min(coords.length - 1, Math.max(0, Number(m.begin_shape_index ?? 0)));
    const street = Array.isArray(m.street_names) ? m.street_names.join(', ') : '';
    const ins = String(m.instruction || '');
    const textHint = `${street} ${ins}`.toLowerCase();
    return {
      index: idx,
      distance: Number(m.length ?? 0) * 1000,
      duration: Number(m.time ?? 0),
      name: street,
      ref: '',
      type,
      modifier,
      location: coords[shapeIdx],
      hasToll: Boolean(m.toll),
      isTunnel: /tunnel|terowong|underpass/.test(textHint),
      isBridge: /bridge|flyover|jejambat|overpass|viaduct/.test(textHint),
      rawInstruction: ins,
    };
  });

  const vRawSegs: Array<{sIdx: number; eIdx: number; lenM: number; kmh: number}> = [];
  let vWeightedSpeed = 0;
  let vTotalDist = 0;
  for (const m of maneuvers) {
    const sIdx = Math.max(0, Math.min(coords.length - 1, Number(m.begin_shape_index ?? 0)));
    const eIdx = Math.max(sIdx, Math.min(coords.length - 1, Number(m.end_shape_index ?? sIdx)));
    const lenM = Number(m.length ?? 0) * 1000;
    const durS = Number(m.time ?? 0);
    if (eIdx > sIdx && durS > 0 && lenM > 0) {
      const kmh = (lenM / durS) * 3.6;
      vRawSegs.push({sIdx, eIdx, lenM, kmh});
      vWeightedSpeed += kmh * lenM;
      vTotalDist += lenM;
    }
  }
  const vRefSpeed = computeWeightedP90Speed(
    vRawSegs.map((s) => s.kmh),
    vRawSegs.map((s) => s.lenM),
  );
  const valhallaSegs = vRawSegs.map((s) => {
    const lvl = classifyCorridorSpeed(s.kmh, vRefSpeed);
    return {
      coordinates: coords.slice(s.sIdx, s.eIdx + 1),
      level: lvl,
      color: trafficLevelColor(lvl),
      currentSpeed: Math.round(s.kmh),
      freeFlowSpeed: Math.round(vRefSpeed),
      startIndex: s.sIdx,
      endIndex: s.eIdx,
    };
  });
  const vOverall: TrafficLevel =
    vTotalDist > 0 ? classifyCorridorSpeed(vWeightedSpeed / vTotalDist, vRefSpeed) : 'unavailable';

  const hasToll = Boolean(trip.summary?.has_toll);
  return {
    id: shortest ? 'valhalla-shortest' : 'valhalla-notoll',
    provider: 'Valhalla (OpenStreetMap)',
    category: shortest ? 'shortest' : 'avoid_toll',
    distance: Number(trip.summary?.length ?? 0) * 1000,
    duration: Number(trip.summary?.time ?? 0),
    baseDuration: Number(trip.summary?.time ?? 0),
    trafficDelay: null,
    trafficAvailable: valhallaSegs.length > 0,
    trafficSource: valhallaSegs.length > 0 ? 'osrm_speed_profile' : 'none',
    trafficLevel: vOverall,
    trafficColor: trafficLevelColor(vOverall),
    trafficSegments: valhallaSegs,
    hasToll,
    tollInfoAvailable: true,
    geometry: {type: 'LineString', coordinates: coords},
    steps,
  };
}

// Unified Routing Proxy (TomTom when key exists + free OSRM & Valhalla OpenStreetMap always available)
app.post('/api/route', async (req, res) => {
  const fromLon = parseFiniteNumber(req.body?.from?.lon);
  const fromLat = parseFiniteNumber(req.body?.from?.lat);
  const toLon = parseFiniteNumber(req.body?.to?.lon);
  const toLat = parseFiniteNumber(req.body?.to?.lat);
  const lang = req.body?.lang === 'en' ? 'en' : 'ms';
  const avoidTolls = Boolean(req.body?.avoidTolls);
  const rawBearing = req.body?.bearing;
  const bearing =
    rawBearing != null && Number.isFinite(Number(rawBearing))
      ? Math.round(((Number(rawBearing) % 360) + 360) % 360)
      : null;

  if (!isValidCoord(fromLat, fromLon) || !isValidCoord(toLat, toLon)) {
    res.status(400).json({error: 'Invalid origin or destination coordinates.'});
    return;
  }

  try {
    const updatedAt = new Date().toISOString();
    if (TOMTOM_API_KEY) {
      const [primaryRoutes, noTollRoutes] = await Promise.all([
        fetchTomTomRoutes([fromLon, fromLat], [toLon, toLat], false, lang).catch(() => []),
        fetchTomTomRoutes([fromLon, fromLat], [toLon, toLat], true, lang).catch(() => []),
      ]);
      const combined = [...primaryRoutes];
      if (noTollRoutes.length > 0) {
        const bestNoToll = noTollRoutes[0];
        const isDuplicate = combined.some(
          (r) => Math.abs(r.distance - bestNoToll.distance) < 40 && Math.abs(r.duration - bestNoToll.duration) < 15,
        );
        if (!isDuplicate || avoidTolls) {
          combined.push({...bestNoToll, category: 'avoid_toll'});
        }
      }
      if (combined.length > 0) {
        // Assign semantic route categories from real metrics
        let minDistIdx = 0;
        let minDelayIdx = 0;
        for (let i = 1; i < combined.length; i++) {
          if (combined[i].distance < combined[minDistIdx].distance) minDistIdx = i;
          if (combined[i].trafficDelay < combined[minDelayIdx].trafficDelay) minDelayIdx = i;
        }
        const tagged = combined.map((r, i) => {
          const tags: string[] = [];
          if (i === 0) tags.push('fastest');
          if (i === minDelayIdx && r.trafficAvailable && combined.length > 1) tags.push('less_traffic');
          if (i === minDistIdx) tags.push('shortest');
          if (r.category === 'avoid_toll') tags.push('avoid_toll');
          if (tags.length === 0) tags.push('alternative');
          return {...r, tags};
        });
        res.json({
          routes: tagged,
          trafficAvailable: true,
          trafficSource: 'tomtom_live',
          avoidTollSupported: true,
          provider: 'TomTom Live Traffic Routing',
          updatedAt,
        });
        return;
      }
    }

    // Real OpenStreetMap OSRM routing fallback (always available with no key!)
    const coordStr = `${fromLon.toFixed(6)},${fromLat.toFixed(6)};${toLon.toFixed(6)},${toLat.toFixed(6)}`;
    const baseOsrmUrl = `${OSRM_BASE_URL}/route/v1/driving/${coordStr}?alternatives=3&steps=true&geometries=geojson&overview=full&annotations=distance,duration,speed`;
    const bearingParam = bearing != null ? `&bearings=${bearing},75;` : '';
    let osrm = await fetchJsonWithTimeout(`${baseOsrmUrl}${bearingParam}`, {}, 12000).catch(() => null);
    if ((!osrm || osrm.code !== 'Ok' || !Array.isArray(osrm.routes) || osrm.routes.length === 0) && bearing != null) {
      // Retry without bearing constraint if phone faces a wall/one-way edge
      osrm = await fetchJsonWithTimeout(baseOsrmUrl, {}, 12000);
    }

    if (osrm?.code !== 'Ok' || !Array.isArray(osrm?.routes) || osrm.routes.length === 0) {
      res.status(404).json({error: 'No valid road route found between these coordinates.', routes: []});
      return;
    }

    const routes = osrm.routes.map((rt: any, idx: number) => {
      const leg = rt.legs?.[0];
      const rawSteps = Array.isArray(leg?.steps) ? leg.steps : [];
      const normalizeOsrmLanes = (raw: any): Array<{indications: string[]; valid: boolean}> | undefined => {
        if (!Array.isArray(raw) || raw.length < 2) return undefined;
        const cleaned = raw
          .map((ln: any) => ({
            indications: Array.isArray(ln?.indications)
              ? ln.indications.map((x: any) => String(x || '').toLowerCase()).filter(Boolean)
              : [],
            valid: Boolean(ln?.valid),
          }))
          .filter((ln: {indications: string[]; valid: boolean}) => ln.indications.length > 0 || ln.valid);
        return cleaned.length >= 2 ? cleaned : undefined;
      };

      const steps = rawSteps.map((st: any, sIdx: number) => {
        const man = st.maneuver || {};
        const name = String(st.name || '');
        const ref = String(st.ref || '');
        const mode = String(st.mode || 'driving');
        const rotaryName = String(st.rotary_name || '');
        const textHint = `${name} ${ref} ${st.destinations || ''}`.toLowerCase();
        const isTunnel = /tunnel|terowong|underpass|laluan bawah/.test(textHint);
        const isBridge = /flyover|jejambat|overpass|viaduct|bridge|jambatan|elevated|laluan atas/.test(textHint);
        const hasToll = /toll|tol|plus|lpt|duke|mex|npe|ldp|sprint|kesas|elite|skve|wce|spe|dash|suke|akleh/.test(textHint);
        const exitCount = typeof man.exit === 'number' ? man.exit : undefined;
        const manLoc: [number, number] = [Number(man.location?.[0] ?? fromLon), Number(man.location?.[1] ?? fromLat)];

        // OSRM provides real lane guidance (left-to-right) on the maneuver intersection itself
        // (st.intersections[0]) or, for some approaches, the final intersection of the prior step.
        let lanes = normalizeOsrmLanes(st.intersections?.[0]?.lanes);
        if (!lanes && sIdx > 0) {
          const prevInts = rawSteps[sIdx - 1]?.intersections;
          const prevLast = Array.isArray(prevInts) && prevInts.length > 0 ? prevInts[prevInts.length - 1] : null;
          if (prevLast?.lanes && Array.isArray(prevLast.location) && prevLast.location.length >= 2) {
            const dMeters = approxDistMeters(
              manLoc[1],
              manLoc[0],
              Number(prevLast.location[1]),
              Number(prevLast.location[0]),
            );
            if (dMeters <= 40) {
              lanes = normalizeOsrmLanes(prevLast.lanes);
            }
          }
        }
        // If current step has multiple intersections and the first lacks actionable lane split,
        // check only a very close second intersection belonging to the same junction.
        if (
          lanes &&
          !lanes.some((l) => !l.valid) &&
          Array.isArray(st.intersections) &&
          st.intersections.length > 1
        ) {
          const alt = st.intersections[1];
          if (alt?.lanes && Array.isArray(alt.location) && alt.location.length >= 2) {
            const dAlt = approxDistMeters(manLoc[1], manLoc[0], Number(alt.location[1]), Number(alt.location[0]));
            if (dAlt <= 25) {
              const altLanes = normalizeOsrmLanes(alt.lanes);
              if (altLanes && altLanes.some((l) => l.valid) && altLanes.some((l) => !l.valid)) {
                lanes = altLanes;
              }
            }
          }
        }

        return {
          index: sIdx,
          distance: Number(st.distance || 0),
          duration: Number(st.duration || 0),
          name,
          ref,
          destinations: String(st.destinations || ''),
          rotaryName,
          mode,
          type: String(man.type || 'continue'),
          modifier: String(man.modifier || ''),
          bearingBefore: Number(man.bearing_before ?? 0),
          bearingAfter: Number(man.bearing_after ?? 0),
          exit: exitCount,
          location: manLoc,
          isTunnel,
          isBridge,
          hasToll,
          ...(lanes ? {lanes, laneCount: lanes.length} : {}),
          rawInstruction: '',
        };
      });

      const coords: Array<[number, number]> = Array.isArray(rt.geometry?.coordinates)
        ? rt.geometry.coordinates
        : [];
      const annSpeeds: number[] = Array.isArray(leg?.annotation?.speed) ? leg.annotation.speed : [];
      const annDists: number[] = Array.isArray(leg?.annotation?.distance) ? leg.annotation.distance : [];
      const speedFlow = buildOsrmRoadSpeedSegments(coords, annSpeeds, annDists);

      const hasAnyTollCue = steps.some((s: any) => s.hasToll);
      return {
        id: `osrm-${idx}`,
        provider: 'OSRM (OpenStreetMap)',
        category: idx === 0 ? 'fastest' : 'alternative',
        distance: Number(rt.distance || 0),
        duration: Number(rt.duration || 0),
        baseDuration: Number(rt.duration || 0),
        trafficDelay: null,
        trafficAvailable: speedFlow.segments.length > 0,
        trafficSource: speedFlow.segments.length > 0 ? 'osrm_speed_profile' : 'none',
        trafficLevel: speedFlow.overallLevel,
        trafficColor: trafficLevelColor(speedFlow.overallLevel),
        trafficSegments: speedFlow.segments,
        hasToll: hasAnyTollCue ? true : null,
        tollInfoAvailable: false,
        geometry: rt.geometry,
        steps,
      };
    });

    // Query free Valhalla OpenStreetMap connector for real avoid-toll & shortest routes in parallel
    let avoidTollSupported = false;
    const [valhallaNoToll, valhallaShortest] = await Promise.all([
      fetchValhallaAvoidTollRoute([fromLon, fromLat], [toLon, toLat], false, lang, bearing).catch(() => null),
      fetchValhallaAvoidTollRoute([fromLon, fromLat], [toLon, toLat], true, lang, bearing).catch(() => null),
    ]);

    if (valhallaNoToll) {
      avoidTollSupported = true;
      const differs = Math.abs(valhallaNoToll.distance - routes[0].distance) > 80 || Math.abs(valhallaNoToll.duration - routes[0].duration) > 20;
      if (differs || avoidTolls) {
        routes.push(valhallaNoToll);
      }
    }
    if (valhallaShortest) {
      const differs = routes.every(
        (r: any) => Math.abs(r.distance - valhallaShortest.distance) > 100 || Math.abs(r.duration - valhallaShortest.duration) > 25,
      );
      if (differs) {
        routes.push(valhallaShortest);
      }
    }

    // Tag fastest, shortest, alternative based on real metrics
    let minDurIdx = 0;
    let minDistIdx = 0;
    for (let i = 1; i < routes.length; i++) {
      if (routes[i].duration < routes[minDurIdx].duration) minDurIdx = i;
      if (routes[i].distance < routes[minDistIdx].distance) minDistIdx = i;
    }

    const tagged = routes.map((r: any, i: number) => {
      const tags: string[] = [];
      if (i === minDurIdx) tags.push('fastest');
      if (i === minDistIdx || r.category === 'shortest') tags.push('shortest');
      if (r.category === 'avoid_toll') tags.push('avoid_toll');
      if (tags.length === 0) tags.push('alternative');
      return {...r, tags};
    });

    const anyFlow = tagged.some((r: any) => r.trafficAvailable);
    res.json({
      routes: tagged,
      trafficAvailable: anyFlow,
      trafficSource: anyFlow ? 'osrm_speed_profile' : 'none',
      avoidTollSupported,
      provider: valhallaNoToll || valhallaShortest ? 'OSRM + Valhalla (OpenStreetMap)' : 'OSRM (OpenStreetMap)',
      updatedAt,
    });
  } catch {
    res.status(502).json({error: 'Routing engine temporarily unavailable.', routes: []});
  }
});

const OVERPASS_MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
];

async function queryOverpass(query: string, timeoutMs = 9000): Promise<any | null> {
  const body = `data=${encodeURIComponent(query)}`;
  for (const ep of OVERPASS_MIRRORS) {
    try {
      const data = await fetchJsonWithTimeout(
        ep,
        {
          method: 'POST',
          headers: {'Content-Type': 'application/x-www-form-urlencoded'},
          body,
        },
        timeoutMs,
      );
      if (data && Array.isArray(data.elements)) return data;
    } catch {
      // try next Overpass mirror
    }
  }
  return null;
}

function pointToSegmentDistAndProgress(
  lat: number,
  lon: number,
  coords: Array<[number, number]>,
): {detourM: number; progressM: number} {
  const cosLat = Math.cos((lat * Math.PI) / 180);
  const mLat = 111320;
  const mLon = 111320 * cosLat;
  let minDist = Infinity;
  let bestProg = 0;
  let accDist = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const [aLon, aLat] = coords[i];
    const [bLon, bLat] = coords[i + 1];
    const ax = (aLon - lon) * mLon;
    const ay = (aLat - lat) * mLat;
    const bx = (bLon - lon) * mLon;
    const by = (bLat - lat) * mLat;
    const dx = bx - ax;
    const dy = by - ay;
    const segLen = Math.hypot(dx, dy);
    const lenSq = segLen * segLen;
    let t = 0;
    if (lenSq > 0) t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lenSq));
    const dist = Math.hypot(ax + t * dx, ay + t * dy);
    if (dist < minDist) {
      minDist = dist;
      bestProg = accDist + t * segLen;
    }
    accDist += segLen;
  }
  return {detourM: Math.round(minDist), progressM: Math.round(bestProg)};
}

// Track temporary Google Places API backoff on 429/403 so we never spam quota
let placesApiBlockedUntil = 0;

async function queryGooglePlacesHours(name: string, lat: number, lon: number, lang: string): Promise<any | null> {
  const apiKey = (process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
  if (!apiKey || Date.now() < placesApiBlockedUntil) return null;
  try {
    const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'places.id,places.displayName,places.location,places.regularOpeningHours,places.currentOpeningHours',
      },
      body: JSON.stringify({
        textQuery: name,
        languageCode: lang === 'en' ? 'en' : 'ms',
        pageSize: 3,
        locationBias: {
          circle: {center: {latitude: lat, longitude: lon}, radius: 250},
        },
      }),
    });
    if (res.status === 429 || res.status === 403 || res.status === 400) {
      // Halt immediately with cooldown — no automatic retry per Places API guardrails
      placesApiBlockedUntil = Date.now() + 5 * 60 * 1000;
      return null;
    }
    if (!res.ok) return null;
    const data = await res.json();
    const places = Array.isArray(data?.places) ? data.places : [];
    for (const p of places) {
      const pLat = Number(p?.location?.latitude);
      const pLon = Number(p?.location?.longitude);
      if (isValidCoord(pLat, pLon) && approxDistMeters(lat, lon, pLat, pLon) <= 300) {
        const hrs = p.currentOpeningHours || p.regularOpeningHours;
        if (hrs) return hrs;
      }
    }
  } catch {
    // ignore network failure
  }
  return null;
}

// Lookup real opening/closing hours for a destination place (OSM Overpass + optional Google Places API New)
app.get('/api/place-hours', async (req, res) => {
  const lat = parseFiniteNumber(req.query.lat);
  const lon = parseFiniteNumber(req.query.lon);
  const name = typeof req.query.name === 'string' ? req.query.name.trim().slice(0, 120) : '';
  const lang = req.query.lang === 'en' ? 'en' : 'ms';
  if (!isValidCoord(lat, lon)) {
    res.status(400).json({available: false, error: 'Invalid coordinates.'});
    return;
  }
  const cacheKey = `hrs:${lang}:${lat.toFixed(4)},${lon.toFixed(4)}:${name.toLowerCase().slice(0, 40)}`;
  const cached = getCached<any>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  // 1) Free OSM Overpass lookup around coordinates for exact `opening_hours` tag
  try {
    const q = `[out:json][timeout:8];(node["opening_hours"](around:60,${lat.toFixed(5)},${lon.toFixed(5)});way["opening_hours"](around:60,${lat.toFixed(5)},${lon.toFixed(5)}););out tags center 8;`;
    const data = await queryOverpass(q, 7000);
    if (data?.elements?.length) {
      const nameLow = name.toLowerCase();
      let best = data.elements.find((el: any) => {
        const elName = String(el?.tags?.name || '').toLowerCase();
        return elName && nameLow && (elName.includes(nameLow) || nameLow.includes(elName));
      });
      if (!best) best = data.elements[0];
      const rawHours = best?.tags?.opening_hours;
      if (typeof rawHours === 'string' && rawHours.trim()) {
        const payload = {available: true, source: 'osm', openingHoursRaw: rawHours.trim()};
        setCached(cacheKey, payload, 20 * 60 * 1000);
        res.json(payload);
        return;
      }
    }
  } catch {
    // fall through to Google Places check
  }

  // 2) Optional Google Places API (New) lookup when available
  if (name.length >= 2) {
    const gHours = await queryGooglePlacesHours(name, lat, lon, lang);
    if (gHours) {
      const payload = {available: true, source: 'google', googleOpeningHours: gHours};
      setCached(cacheKey, payload, 30 * 60 * 1000);
      res.json(payload);
      return;
    }
  }

  const miss = {available: false, source: 'none'};
  setCached(cacheKey, miss, 10 * 60 * 1000);
  res.json(miss);
});

// Search POIs directly along the upcoming navigation route (toilet, R&R, petrol, food, hotel, hospital, mall, airport, or free text)
app.post('/api/search-along-route', async (req, res) => {
  const category = typeof req.body?.category === 'string' ? req.body.category.trim().toLowerCase() : 'text';
  const queryText = typeof req.body?.query === 'string' ? req.body.query.trim().slice(0, 100) : '';
  const lang = req.body?.lang === 'en' ? 'en' : 'ms';
  const rawCoords = Array.isArray(req.body?.coords) ? req.body.coords : [];

  const coords: Array<[number, number]> = [];
  for (const c of rawCoords.slice(0, 300)) {
    if (Array.isArray(c) && c.length >= 2) {
      const lo = parseFiniteNumber(c[0]);
      const la = parseFiniteNumber(c[1]);
      if (isValidCoord(la, lo)) coords.push([lo, la]);
    }
  }
  if (coords.length < 2) {
    res.status(400).json({error: 'Provide upcoming route coordinates.', results: []});
    return;
  }

  // Clamp search window to first ~25 km of upcoming polyline so queries stay fast & relevant
  const windowCoords: Array<[number, number]> = [coords[0]];
  let cumM = 0;
  for (let i = 1; i < coords.length; i++) {
    cumM += approxDistMeters(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]);
    windowCoords.push(coords[i]);
    if (cumM >= 25000) break;
  }

  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (const [lo, la] of windowCoords) {
    if (la < south) south = la;
    if (la > north) north = la;
    if (lo < west) west = lo;
    if (lo > east) east = lo;
  }
  const pad = 0.015; // ~1.6km buffer around route corridor
  south = Math.max(-85, south - pad);
  north = Math.min(85, north + pad);
  west = Math.max(-180, west - pad);
  east = Math.min(180, east + pad);

  const cacheKey = `sar:${category}:${queryText.toLowerCase()}:${south.toFixed(2)},${west.toFixed(2)},${north.toFixed(2)},${east.toFixed(2)}`;
  const cached = getCached<any>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  const osmTagMap: Record<string, string[]> = {
    toilet: ['["amenity"="toilets"]'],
    rest_area: ['["highway"="rest_area"]', '["highway"="services"]', '["amenity"="parking"]'],
    fuel: ['["amenity"="fuel"]'],
    restaurant: ['["amenity"="restaurant"]', '["amenity"="fast_food"]', '["amenity"="cafe"]'],
    hotel: ['["tourism"="hotel"]', '["tourism"="motel"]', '["tourism"="guest_house"]'],
    hospital: ['["amenity"="hospital"]', '["amenity"="clinic"]', '["amenity"="pharmacy"]'],
    mall: ['["shop"="mall"]', '["shop"="supermarket"]', '["shop"="convenience"]'],
    airport: ['["aeroway"="aerodrome"]', '["aeroway"="terminal"]'],
  };

  try {
    if (category in osmTagMap && north - south <= 0.85 && east - west <= 0.85) {
      const bboxStr = `${south.toFixed(5)},${west.toFixed(5)},${north.toFixed(5)},${east.toFixed(5)}`;
      const clauses = osmTagMap[category]
        .map((f) => `node${f}(${bboxStr});way${f}(${bboxStr});`)
        .join('');
      const q = `[out:json][timeout:12];(${clauses});out tags center 120;`;
      const data = await queryOverpass(q, 9500);
      const elements = Array.isArray(data?.elements) ? data.elements : [];

      const fallbackNames: Record<string, {ms: string; en: string}> = {
        toilet: {ms: 'Tandas Awam', en: 'Public Restroom'},
        rest_area: {ms: 'Tempat Berhenti / R&R', en: 'Rest Area / Stop'},
        fuel: {ms: 'Stesen Minyak', en: 'Petrol Station'},
        restaurant: {ms: 'Kedai Makan', en: 'Restaurant'},
        hotel: {ms: 'Hotel', en: 'Hotel'},
        hospital: {ms: 'Hospital / Klinik', en: 'Hospital / Clinic'},
        mall: {ms: 'Kedai / Mall', en: 'Shop / Mall'},
        airport: {ms: 'Lapangan Terbang', en: 'Airport'},
      };

      const mapped = elements
        .map((el: any) => {
          const la = Number(el.lat ?? el.center?.lat);
          const lo = Number(el.lon ?? el.center?.lon);
          if (!isValidCoord(la, lo)) return null;
          const tags = el.tags || {};
          const {detourM, progressM} = pointToSegmentDistAndProgress(la, lo, windowCoords);
          if (detourM > 1800) return null;
          const name = String(
            tags.name || tags.brand || fallbackNames[category]?.[lang === 'en' ? 'en' : 'ms'] || category,
          );
          const displayParts = [
            tags['addr:street'] || tags['addr:place'] || tags.operator || tags.brand,
            tags['addr:city'] || tags['addr:suburb'],
          ].filter(Boolean);
          return {
            id: `sar-${el.type}-${el.id}`,
            name,
            displayName: displayParts.join(', ') || `${(progressM / 1000).toFixed(1)} km`,
            lat: la,
            lon: lo,
            type: String(tags.amenity || tags.highway || tags.tourism || tags.shop || tags.aeroway || category),
            category,
            distanceAheadM: progressM,
            detourM,
            openingHoursRaw: typeof tags.opening_hours === 'string' ? tags.opening_hours : undefined,
          };
        })
        .filter((x: any): x is NonNullable<typeof x> => x !== null)
        .sort((a: any, b: any) => a.distanceAheadM - b.distanceAheadM || a.detourM - b.detourM)
        .slice(0, 18);

      if (mapped.length > 0) {
        const payload = {results: mapped, provider: 'OpenStreetMap Along Route'};
        setCached(cacheKey, payload, 3 * 60 * 1000);
        res.json(payload);
        return;
      }
      // If Overpass returned empty (e.g. transient mirror rate limit), fall through to bounded Nominatim search
    }

    // Free-text or category-fallback query bounded strictly to the upcoming route corridor
    const fallbackSearchTerms: Record<string, string> = {
      toilet: 'toilet',
      rest_area: 'rest area',
      fuel: 'petrol station',
      restaurant: 'restaurant',
      hotel: 'hotel',
      hospital: 'hospital clinic',
      mall: 'shopping mall',
      airport: 'airport',
    };
    const effectiveQuery = queryText || fallbackSearchTerms[category] || category;
    const params = new URLSearchParams({
      q: effectiveQuery,
      format: 'jsonv2',
      addressdetails: '1',
      extratags: '1',
      namedetails: '1',
      limit: '15',
      viewbox: `${west.toFixed(4)},${north.toFixed(4)},${east.toFixed(4)},${south.toFixed(4)}`,
      bounded: '1',
      'accept-language': lang === 'en' ? 'en,ms' : 'ms,en',
    });
    const raw = await fetchJsonWithTimeout(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {}, 8000);
    const items = Array.isArray(raw) ? raw : [];
    const results = items
      .map((item: any) => {
        const mapped = mapNominatimItem(item, effectiveQuery);
        if (!isValidCoord(mapped.lat, mapped.lon)) return null;
        const {detourM, progressM} = pointToSegmentDistAndProgress(mapped.lat, mapped.lon, windowCoords);
        if (detourM > 3500) return null;
        return {...mapped, distanceAheadM: progressM, detourM};
      })
      .filter((x: any): x is NonNullable<typeof x> => x !== null)
      .sort((a: any, b: any) => a.distanceAheadM - b.distanceAheadM)
      .slice(0, 15);

    const payload = {results, provider: 'OpenStreetMap Nominatim Corridor'};
    if (results.length > 0) setCached(cacheKey, payload, 3 * 60 * 1000);
    res.json(payload);
  } catch {
    res.json({results: [], provider: 'Unavailable'});
  }
});

// Real traffic signals from OpenStreetMap Overpass API
app.get('/api/traffic-lights', async (req, res) => {
  const south = parseFiniteNumber(req.query.south);
  const west = parseFiniteNumber(req.query.west);
  const north = parseFiniteNumber(req.query.north);
  const east = parseFiniteNumber(req.query.east);

  if (!isValidCoord(south, west) || !isValidCoord(north, east) || north <= south || east <= west) {
    res.status(400).json({error: 'Invalid bounding box.'});
    return;
  }

  // Restrict huge queries to keep Overpass responsive
  const latSpan = north - south;
  const lonSpan = east - west;
  if (latSpan > 1.2 || lonSpan > 1.2) {
    res.json({lights: [], available: false, reason: 'bbox_too_large'});
    return;
  }

  const key = `tl:${south.toFixed(2)},${west.toFixed(2)},${north.toFixed(2)},${east.toFixed(2)}`;
  const cached = getCached<any>(key);
  if (cached) {
    res.json(cached);
    return;
  }

  try {
    const bboxStr = `${south.toFixed(5)},${west.toFixed(5)},${north.toFixed(5)},${east.toFixed(5)}`;
    const query = `[out:json][timeout:14];(node["highway"="traffic_signals"](${bboxStr});node["crossing"="traffic_signals"](${bboxStr}););out body 450;`;
    const body = `data=${encodeURIComponent(query)}`;
    const endpoints = [
      'https://overpass-api.de/api/interpreter',
      'https://overpass.kumi.systems/api/interpreter',
      'https://z.overpass-api.de/api/interpreter',
    ];

    let data: any = null;
    for (const ep of endpoints) {
      try {
        data = await fetchJsonWithTimeout(
          ep,
          {
            method: 'POST',
            headers: {'Content-Type': 'application/x-www-form-urlencoded'},
            body,
          },
          9000,
        );
        if (data && Array.isArray(data.elements)) break;
      } catch {
        // try next Overpass mirror
      }
    }

    if (!data || !Array.isArray(data.elements)) {
      res.json({lights: [], available: false, reason: 'upstream_unavailable'});
      return;
    }

    const seen = new Set<string>();
    const lights = data.elements
      .filter((el: any) => {
        if (el.type !== 'node' || !isValidCoord(Number(el.lat), Number(el.lon))) return false;
        const id = String(el.id);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      })
      .slice(0, 450)
      .map((el: any) => ({
        id: String(el.id),
        lat: Number(el.lat),
        lon: Number(el.lon),
        name: String(el.tags?.name || el.tags?.['crossing:markings'] || ''),
        source: 'OpenStreetMap',
      }));

    const payload = {lights, available: true, count: lights.length, source: 'OpenStreetMap Overpass'};
    setCached(key, payload, 15 * 60 * 1000);
    res.json(payload);
  } catch {
    res.json({lights: [], available: false, reason: 'error'});
  }
});

// Strict allowlist for open street-level image proxy (prevents SSRF while enabling CORS-clean Canvas 360° rendering)
const ALLOWED_STREET_VIEW_HOSTS = new Set([
  'panoramax.openstreetmap.fr',
  'api.panoramax.xyz',
  'cdn.kartaview.org',
  'upload.wikimedia.org',
]);

function isAllowedStreetViewImageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    if (ALLOWED_STREET_VIEW_HOSTS.has(u.hostname)) return true;
    if (u.hostname.endsWith('.panoramax.xyz') || u.hostname.endsWith('.panoramax.fr')) return true;
    return false;
  } catch {
    return false;
  }
}

app.get('/api/street-view-image', async (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  if (!isAllowedStreetViewImageUrl(rawUrl)) {
    res.status(400).send('Invalid image URL');
    return;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const upstream = await fetch(rawUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'IMRAN-MAPS/1.0 (Free Street View Viewer)',
        Accept: 'image/jpeg,image/webp,image/png,image/*;q=0.8',
      },
    });
    clearTimeout(timer);
    if (!upstream.ok) {
      res.status(upstream.status).send('Upstream image unavailable');
      return;
    }
    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    const buf = Buffer.from(await upstream.arrayBuffer());
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.send(buf);
  } catch {
    clearTimeout(timer);
    res.status(502).send('Failed to fetch image');
  }
});

// Free, legal, keyless true-color 360° & street-level imagery connector:
// Panoramax (CC-BY-SA-4.0 / Etalab 2.0) + KartaView CDN (CC-BY-SA) + Wikimedia Commons Geosearch fallback
app.get('/api/street-view', async (req, res) => {
  const lat = parseFiniteNumber(req.query.lat);
  const lon = parseFiniteNumber(req.query.lon);
  const lang = req.query.lang === 'en' ? 'en' : 'ms';
  if (!isValidCoord(lat, lon)) {
    res.status(400).json({available: false, photos: [], radiusSearchedM: 0, sourcesChecked: []});
    return;
  }

  const cacheKey = `freesv:${lat.toFixed(4)},${lon.toFixed(4)}:${lang}`;
  const cached = getCached<any>(cacheKey);
  if (cached) {
    res.json(cached);
    return;
  }

  interface NormalizedPhoto {
    id: string;
    source: 'panoramax' | 'kartaview' | 'wikimedia';
    lat: number;
    lon: number;
    distanceM: number;
    heading: number | null;
    capturedAt: string | null;
    sortMs: number;
    is360: boolean;
    url: string;
    thumbUrl: string;
    author: string;
    license: string;
    title?: string;
  }

  const queryPanoramax = async (padDeg: number): Promise<NormalizedPhoto[]> => {
    try {
      const bbox = `${(lon - padDeg).toFixed(5)},${(lat - padDeg).toFixed(5)},${(lon + padDeg).toFixed(5)},${(lat + padDeg).toFixed(5)}`;
      const data = await fetchJsonWithTimeout(
        `https://api.panoramax.xyz/api/search?bbox=${bbox}&limit=30`,
        {},
        7000,
      );
      const features = Array.isArray(data?.features) ? data.features : [];
      const out: NormalizedPhoto[] = [];
      for (const f of features) {
        const coords = f?.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) continue;
        const pLon = Number(coords[0]);
        const pLat = Number(coords[1]);
        if (!isValidCoord(pLat, pLon)) continue;
        const props = f?.properties || {};
        const assets = f?.assets || {};
        const url = String(assets?.sd?.href || assets?.hd?.href || props['geovisio:image'] || '');
        const thumbUrl = String(assets?.thumb?.href || props['geovisio:thumbnail'] || url);
        if (!url || !isAllowedStreetViewImageUrl(url)) continue;

        const fov = Number(props?.['pers:interior_orientation']?.field_of_view);
        const dims = props?.['pers:interior_orientation']?.sensor_array_dimensions;
        const exifW = Number(props?.exif?.['Exif.Image.ImageWidth'] || dims?.[0] || 0);
        const exifH = Number(props?.exif?.['Exif.Image.ImageLength'] || dims?.[1] || 0);
        const ratio = exifW > 0 && exifH > 0 ? exifW / exifH : 0;
        const is360 = (Number.isFinite(fov) && fov >= 300) || (ratio >= 1.92 && ratio <= 2.08);

        const rawDate = typeof props.datetime === 'string' ? props.datetime : null;
        const parsedMs = rawDate ? Date.parse(rawDate) : 0;
        const headingVal = Number(props['view:azimuth']);
        out.push({
          id: `px-${String(f.id || Math.random())}`,
          source: 'panoramax',
          lat: pLat,
          lon: pLon,
          distanceM: Math.round(approxDistMeters(lat, lon, pLat, pLon)),
          heading: Number.isFinite(headingVal) ? Math.round(((headingVal % 360) + 360) % 360) : null,
          capturedAt: rawDate,
          sortMs: Number.isFinite(parsedMs) ? parsedMs : 0,
          is360,
          url,
          thumbUrl: isAllowedStreetViewImageUrl(thumbUrl) ? thumbUrl : url,
          author: String(props['geovisio:producer'] || 'Panoramax contributor'),
          license: String(props.license || 'CC-BY-SA-4.0'),
        });
      }
      return out;
    } catch {
      return [];
    }
  };

  const queryKartaView = async (zoomLevel: number): Promise<NormalizedPhoto[]> => {
    try {
      const data = await fetchJsonWithTimeout(
        `https://api.kartaview.org/2.0/photo/?lat=${lat.toFixed(6)}&lng=${lon.toFixed(6)}&zoomLevel=${zoomLevel}`,
        {},
        7000,
      );
      const items = Array.isArray(data?.result?.data) ? data.result.data : [];
      const out: NormalizedPhoto[] = [];
      for (const it of items.slice(0, 40)) {
        const pLat = Number(it?.lat);
        const pLon = Number(it?.lng);
        if (!isValidCoord(pLat, pLon)) continue;
        // Prefer cdn.kartaview.org URLs (verified HTTP 200; raw storage13 nodes can 502)
        const url = String(it?.imageProcUrl || it?.imageLthUrl || it?.imageThUrl || '');
        const thumbUrl = String(it?.imageLthUrl || it?.imageThUrl || url);
        if (!url || !isAllowedStreetViewImageUrl(url)) continue;
        const rawShot = typeof it?.shotDate === 'string' ? it.shotDate : typeof it?.dateAdded === 'string' ? it.dateAdded : null;
        const isoShot = rawShot ? rawShot.replace(' ', 'T').replace(/\.000$/, '') + (rawShot.includes('T') ? '' : 'Z') : null;
        const parsedMs = isoShot ? Date.parse(isoShot) : 0;
        const headingVal = Number(it?.heading);
        const fov = Number(it?.fieldOfView);
        const w = Number(it?.width || 0);
        const h = Number(it?.height || 0);
        const ratio = w > 0 && h > 0 ? w / h : 0;
        const is360 =
          String(it?.isWrapped) === '1' ||
          String(it?.projection || '').toLowerCase().includes('equirect') ||
          (Number.isFinite(fov) && fov >= 300) ||
          (ratio >= 1.92 && ratio <= 2.08);
        out.push({
          id: `kv-${String(it.id || Math.random())}`,
          source: 'kartaview',
          lat: pLat,
          lon: pLon,
          distanceM: Math.round(approxDistMeters(lat, lon, pLat, pLon)),
          heading: Number.isFinite(headingVal) && headingVal > 0 ? Math.round(((headingVal % 360) + 360) % 360) : null,
          capturedAt: isoShot,
          sortMs: Number.isFinite(parsedMs) ? parsedMs : 0,
          is360,
          url,
          thumbUrl: isAllowedStreetViewImageUrl(thumbUrl) ? thumbUrl : url,
          author: String(it?.user?.username || 'KartaView contributor'),
          license: 'CC-BY-SA-4.0 (KartaView)',
        });
      }
      return out;
    } catch {
      return [];
    }
  };

  const queryWikimediaGeosearch = async (radiusM: number): Promise<NormalizedPhoto[]> => {
    try {
      const geoUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=geosearch&ggsnamespace=6&ggscoord=${lat.toFixed(5)}|${lon.toFixed(5)}&ggsradius=${Math.min(radiusM, 5000)}&ggslimit=16&prop=imageinfo|coordinates&iiprop=url|size|timestamp|extmetadata&iiurlwidth=1280&format=json&origin=*`;
      const data = await fetchJsonWithTimeout(geoUrl, {}, 7500);
      const pages = data?.query?.pages ? Object.values<any>(data.query.pages) : [];
      const out: NormalizedPhoto[] = [];
      for (const p of pages) {
        const info = Array.isArray(p?.imageinfo) ? p.imageinfo[0] : null;
        if (!info) continue;
        const mimeUrl = String(info?.thumburl || info?.url || '');
        if (!mimeUrl || !/\.(jpe?g|png|webp)(\?|$)/i.test(mimeUrl)) continue;
        if (!isAllowedStreetViewImageUrl(mimeUrl)) continue;
        const w = Number(info?.width || 0);
        const h = Number(info?.height || 0);
        // Skip tiny icons, maps, logos, SVG diagrams
        if (w > 0 && h > 0 && (w < 400 || h < 250)) continue;
        const title = String(p?.title || '').replace(/^File:/i, '').replace(/\.[^.]+$/, '');
        if (/(logo|icon|map|coat of arms|flag|seal|diagram|chart|signature|stamp)/i.test(title)) continue;
        const c = Array.isArray(p?.coordinates) ? p.coordinates[0] : null;
        const pLat = Number(c?.lat ?? lat);
        const pLon = Number(c?.lon ?? lon);
        const ts = typeof info?.timestamp === 'string' ? info.timestamp : null;
        const parsedMs = ts ? Date.parse(ts) : 0;
        const ext = info?.extmetadata || {};
        const artistRaw = String(ext?.Artist?.value || 'Wikimedia Commons').replace(/<[^>]+>/g, '').trim().slice(0, 60);
        const licRaw = String(ext?.LicenseShortName?.value || 'CC BY-SA');
        const ratio = w > 0 && h > 0 ? w / h : 0;
        out.push({
          id: `wm-${String(p.pageid || Math.random())}`,
          source: 'wikimedia',
          lat: pLat,
          lon: pLon,
          distanceM: Math.round(approxDistMeters(lat, lon, pLat, pLon)),
          heading: null,
          capturedAt: ts,
          sortMs: Number.isFinite(parsedMs) ? parsedMs : 0,
          is360: ratio >= 1.95 && ratio <= 2.05 && /(360|panorama|equirect)/i.test(title),
          url: mimeUrl,
          thumbUrl: String(info?.thumburl || mimeUrl),
          author: artistRaw || 'Wikimedia Commons',
          license: licRaw,
          title,
        });
      }
      return out;
    } catch {
      return [];
    }
  };

  const sourcesChecked: string[] = [];
  const collected: NormalizedPhoto[] = [];
  let radiusSearchedM = 0;

  // Progressive tiers so even remote villages/roads find the nearest real photos
  const tiers: Array<{padDeg: number; zoom: number; radiusM: number}> = [
    {padDeg: 0.0025, zoom: 16, radiusM: 300},
    {padDeg: 0.008, zoom: 15, radiusM: 900},
    {padDeg: 0.022, zoom: 14, radiusM: 2500},
  ];

  for (const tier of tiers) {
    radiusSearchedM = tier.radiusM;
    const [pxList, kvList] = await Promise.all([
      queryPanoramax(tier.padDeg),
      queryKartaView(tier.zoom),
    ]);
    if (!sourcesChecked.includes('Panoramax')) sourcesChecked.push('Panoramax');
    if (!sourcesChecked.includes('KartaView')) sourcesChecked.push('KartaView');
    collected.push(...pxList, ...kvList);
    // Stop expanding as soon as we have at least 4 real street-level photos (or found 360°!)
    if (collected.length >= 6 || collected.some((p) => p.is360)) break;
  }

  // Fallback to Wikimedia Commons geotagged real photos if still fewer than 2 street shots (e.g. rural towns/landmarks)
  if (collected.length < 2) {
    const wmList = await queryWikimediaGeosearch(3000);
    sourcesChecked.push('Wikimedia Commons');
    collected.push(...wmList);
    radiusSearchedM = Math.max(radiusSearchedM, 3000);
  }

  // Deduplicate by ID & keep up to 24 best photos sorted newest first (preferring 360° + close distance)
  const seen = new Set<string>();
  const unique = collected.filter((p) => {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  });

  // Sort: 360° photos first (if any), then newest capture date first, then closest distance
  unique.sort((a, b) => {
    if (a.is360 !== b.is360) return a.is360 ? -1 : 1;
    // Group photos into day buckets so newest date wins, with closest shot winning same day
    const dayA = Math.floor(a.sortMs / (86400 * 1000));
    const dayB = Math.floor(b.sortMs / (86400 * 1000));
    if (dayB !== dayA) return dayB - dayA;
    return a.distanceM - b.distanceM;
  });

  const finalPhotos = unique.slice(0, 24).map(({sortMs: _sortMs, ...rest}) => rest);

  const payload = {
    available: finalPhotos.length > 0,
    photos: finalPhotos,
    radiusSearchedM,
    sourcesChecked,
  };
  if (finalPhotos.length > 0) setCached(cacheKey, payload, 10 * 60 * 1000);
  res.json(payload);
});

async function startServer() {
  const httpServer = http.createServer(app);

  if (!IS_PROD) {
    const {createServer: createViteServer} = await import('vite');
    // In this preview environment HMR WebSocket port 24678 is never proxied,
    // so disable dead HMR sockets cleanly unless ENABLE_HMR=true is set.
    const hmrDisabled = process.env.ENABLE_HMR !== 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: hmrDisabled ? false : {server: httpServer},
        ws: hmrDisabled ? false : undefined,
      },
      appType: 'spa',
    });

    if (hmrDisabled) {
      app.get('/@vite/client', async (_req, res, next) => {
        try {
          const transformed = await vite.transformRequest('/@vite/client');
          if (!transformed?.code) return next();
          const patched = transformed.code
            .replaceAll('await wsTransport.connect(handlers);', 'return;')
            .replace('const socket = new WebSocket(socketUrl, "vite-ping");', 'return false;')
            .replaceAll('ws.send(JSON.stringify(data));', 'if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(data));');
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.send(patched);
        } catch {
          next();
        }
      });
    }

    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`IMRAN MAPS server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start IMRAN MAPS server:', err);
  process.exit(1);
});
