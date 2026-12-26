export type AppLanguage = 'ms' | 'en';

export type MapDisplayMode = 'standard' | 'satellite' | 'terrain' | '3d';

export type CompassMode = 'north-up' | 'heading-up';

export type VoiceGender = 'female' | 'male';

export type TrafficLevel = 'blue' | 'yellow' | 'red' | 'black' | 'unavailable';

export type RouteTag = 'fastest' | 'less_traffic' | 'shortest' | 'alternative' | 'avoid_toll';

export interface OpeningHoursInfo {
  isOpen: boolean | null;
  is24Hours?: boolean;
  opensAt?: string | null; // formatted 12-hour time
  closesAt?: string | null; // formatted 12-hour time
  todayHours?: string | null;
  raw?: string | null;
  source: 'google' | 'osm' | 'none';
}

export interface PlaceResult {
  id: string;
  name: string;
  displayName: string;
  lat: number;
  lon: number;
  type?: string;
  category?: string;
  road?: string;
  openingHoursRaw?: string;
  openingHours?: OpeningHoursInfo;
}

export interface AlongRoutePlace extends PlaceResult {
  distanceAheadM: number;
  detourM: number;
}

export type PlaceTagCategory = 'home' | 'work' | 'school' | 'shop' | 'custom';

export interface TaggedPlace extends PlaceResult {
  tagCategory: PlaceTagCategory;
  tagLabel: string;
  taggedAt: number;
}

export interface RouteLaneInfo {
  indications: string[];
  valid: boolean;
}

export interface RouteStep {
  index: number;
  distance: number; // meters
  duration: number; // seconds
  name: string;
  ref?: string;
  destinations?: string;
  rotaryName?: string;
  mode?: string;
  type: string;
  modifier: string;
  bearingBefore?: number;
  bearingAfter?: number;
  exit?: number;
  location: [number, number]; // [lon, lat]
  isTunnel?: boolean;
  isBridge?: boolean;
  hasToll?: boolean;
  lanes?: RouteLaneInfo[];
  laneCount?: number;
  rawInstruction?: string;
}

export interface TrafficSegment {
  coordinates: Array<[number, number]>;
  level: TrafficLevel;
  color: string;
  currentSpeed?: number;
  freeFlowSpeed?: number;
  confidence?: number;
  startIndex?: number;
  endIndex?: number;
}

export interface NavigationRoute {
  id: string;
  provider: string;
  category: string;
  tags: RouteTag[];
  distance: number; // meters
  duration: number; // seconds
  baseDuration: number; // seconds without traffic
  trafficDelay: number | null; // seconds
  trafficAvailable: boolean;
  trafficSource?: 'tomtom_live' | 'osrm_speed_profile' | 'none';
  trafficLevel: TrafficLevel;
  trafficColor: string;
  trafficSegments: TrafficSegment[];
  hasToll: boolean | null;
  tollInfoAvailable: boolean;
  geometry: {
    type: 'LineString';
    coordinates: Array<[number, number]>;
  };
  steps: RouteStep[];
}

export interface TrafficLightNode {
  id: string;
  lat: number;
  lon: number;
  name?: string;
  source: string;
}

export interface ServerCapabilities {
  liveTrafficAvailable: boolean;
  aiVoiceAvailable?: boolean;
  trafficProvider: string | null;
  routingProvider: string;
  geocodingProvider: string;
  trafficLightsProvider: string;
  avoidTollSupported: boolean;
}

export type VoiceTone = 'standard' | 'gentle' | 'firm' | 'bright';

export type VoiceEngineMode = 'ai' | 'device';

export type AiVoicePresetId =
  | 'charon_deep'
  | 'fenrir_bold'
  | 'puck_friendly'
  | 'charon_calm'
  | 'kore_clear'
  | 'zephyr_gentle'
  | 'kore_warm'
  | 'zephyr_steady'
  | 'defaults_google_maps';

export interface VoiceSettings {
  enabled: boolean;
  engineMode: VoiceEngineMode;
  aiVoiceId: AiVoicePresetId;
  lockAiVoice: boolean;
  language: AppLanguage;
  gender: VoiceGender;
  tone: VoiceTone;
  voiceURI: string;
  volume: number; // 0..1
  rate: number; // 0.7..1.4
  announceTrafficLights: boolean;
  announceTrafficConditions: boolean;
  distanceAdaptive: boolean;
}

export interface AppSettings {
  language: AppLanguage;
  mapMode: MapDisplayMode;
  darkMapBase: boolean;
  compassMode: CompassMode;
  showTrafficLayer: boolean;
  showTrafficLights: boolean;
  autoReroute: boolean;
  avoidTolls: boolean;
  voice: VoiceSettings;
}

export interface LiveGpsState {
  status: 'searching' | 'active' | 'approximate' | 'denied' | 'unavailable';
  source?: 'gps' | 'ip';
  placeLabel?: string;
  lat: number | null;
  lon: number | null;
  accuracy: number | null;
  heading: number | null;
  speedKmh: number | null;
  avgSpeedKmh: number | null;
  maxSpeedKmh: number | null;
  timestamp: number | null;
}

export interface SavedOfflineRoute {
  id: string;
  savedAt: string;
  destination: PlaceResult;
  origin: {lat: number; lon: number};
  route: NavigationRoute;
  trafficLights: TrafficLightNode[];
}

export interface StreetViewPhoto {
  id: string;
  source: 'panoramax' | 'kartaview' | 'wikimedia';
  lat: number;
  lon: number;
  distanceM: number;
  heading: number | null;
  capturedAt: string | null;
  is360: boolean;
  url: string;
  thumbUrl: string;
  author: string;
  license: string;
  title?: string;
}

export interface FreeStreetViewResponse {
  available: boolean;
  photos: StreetViewPhoto[];
  radiusSearchedM: number;
  sourcesChecked: string[];
}
