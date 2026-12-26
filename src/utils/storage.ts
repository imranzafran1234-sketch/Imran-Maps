import type {AppSettings, PlaceResult, SavedOfflineRoute, TaggedPlace} from '../types/navigation';

const KEYS = {
  settings: 'imran_maps_settings_v1',
  recent: 'imran_maps_recent_v1',
  favorites: 'imran_maps_favorites_v1',
  offlineRoutes: 'imran_maps_offline_routes_v1',
  tags: 'imran_maps_tags_v1',
};

export const DEFAULT_SETTINGS: AppSettings = {
  language: 'ms',
  mapMode: 'standard',
  darkMapBase: true,
  compassMode: 'heading-up',
  showTrafficLayer: true,
  showTrafficLights: true,
  autoReroute: true,
  avoidTolls: false,
  voice: {
    enabled: true,
    engineMode: 'ai',
    aiVoiceId: 'charon_deep',
    lockAiVoice: true,
    language: 'ms',
    gender: 'male',
    tone: 'standard',
    voiceURI: '',
    volume: 1,
    rate: 1.0,
    announceTrafficLights: true,
    announceTrafficConditions: true,
    distanceAdaptive: true,
  },
};

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(KEYS.settings);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      voice: {...DEFAULT_SETTINGS.voice, ...(parsed.voice || {})},
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(KEYS.settings, JSON.stringify(settings));
  } catch {
    // storage full or restricted
  }
}

export function loadRecentPlaces(): PlaceResult[] {
  try {
    const raw = localStorage.getItem(KEYS.recent);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function pushRecentPlace(place: PlaceResult): PlaceResult[] {
  const existing = loadRecentPlaces().filter((p) => p.id !== place.id && Math.hypot(p.lat - place.lat, p.lon - place.lon) > 0.0005);
  const next = [place, ...existing].slice(0, 8);
  try {
    localStorage.setItem(KEYS.recent, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function loadFavorites(): PlaceResult[] {
  try {
    const raw = localStorage.getItem(KEYS.favorites);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveFavorites(places: PlaceResult[]): void {
  try {
    localStorage.setItem(KEYS.favorites, JSON.stringify(places.slice(0, 20)));
  } catch {
    // ignore
  }
}

export function loadOfflineRoutes(): SavedOfflineRoute[] {
  try {
    const raw = localStorage.getItem(KEYS.offlineRoutes);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function saveOfflineRoutes(routes: SavedOfflineRoute[]): void {
  try {
    localStorage.setItem(KEYS.offlineRoutes, JSON.stringify(routes.slice(0, 10)));
  } catch {
    // ignore
  }
}

export function loadTaggedPlaces(): TaggedPlace[] {
  try {
    const raw = localStorage.getItem(KEYS.tags);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveTaggedPlaces(places: TaggedPlace[]): void {
  try {
    localStorage.setItem(KEYS.tags, JSON.stringify(places.slice(0, 24)));
  } catch {
    // ignore
  }
}

export function upsertTaggedPlace(current: TaggedPlace[], entry: TaggedPlace): TaggedPlace[] {
  const normLabel = entry.tagLabel.trim().toLowerCase();
  const filtered = current.filter((item) => {
    if (entry.tagCategory === 'home' || entry.tagCategory === 'work') {
      return item.tagCategory !== entry.tagCategory;
    }
    return item.tagLabel.trim().toLowerCase() !== normLabel && item.id !== entry.id;
  });
  const next = [entry, ...filtered].slice(0, 24);
  saveTaggedPlaces(next);
  return next;
}

export function removeTaggedPlace(current: TaggedPlace[], idOrCategory: string): TaggedPlace[] {
  const next = current.filter((item) => item.id !== idOrCategory && item.tagCategory !== idOrCategory);
  saveTaggedPlaces(next);
  return next;
}
