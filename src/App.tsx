import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
  Bookmark,
  Briefcase,
  Clock,
  Crosshair,
  Eye,
  GraduationCap,
  Home,
  Layers,
  Loader2,
  MapPin,
  Minus,
  Navigation,
  PictureInPicture2,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Square,
  Store,
  Tag,
  TrafficCone,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {AlongRouteSearch} from './components/AlongRouteSearch';
import {CompassControl} from './components/CompassControl';
import {MapCanvas} from './components/MapCanvas';
import {OfflineIndicator} from './components/PWAInstallButton';
import {PlaceThumbnail} from './components/PlaceThumbnail';
import {SettingsDrawer, type DrawerTab} from './components/SettingsDrawer';
import {SpeedometerWidget} from './components/SpeedometerWidget';
import {StreetViewModal} from './components/StreetViewModal';
import {TurnBanner} from './components/TurnBanner';
import type {
  AlongRoutePlace,
  AppSettings,
  LiveGpsState,
  NavigationRoute,
  OpeningHoursInfo,
  PlaceResult,
  PlaceTagCategory,
  SavedOfflineRoute,
  ServerCapabilities,
  TaggedPlace,
  TrafficLevel,
  TrafficLightNode,
  TrafficSegment,
} from './types/navigation';
import {
  fetchApproxLocation,
  fetchCapabilities,
  fetchPlaceHours,
  fetchRoutes,
  fetchTrafficFlow,
  fetchTrafficLights,
  reverseGeocode,
  searchPlaces,
} from './utils/api';
import {
  calculateBearing,
  computeRouteBounds,
  computeStepVertexIndices,
  detectDestinationSide,
  distanceAlongRouteFromProjection,
  distanceToLineStringMeters,
  formatDistance,
  formatDuration,
  formatEtaTime,
  haversineMeters,
  resolveTrueStepModifier,
  sampleRoutePoints,
  shortestAngleDelta,
  type DestinationSide,
} from './utils/geo';
import {
  getRouteTagLabel,
  getStrings,
  getTrafficLabel,
  getTrafficVoicePhrase,
  TRAFFIC_COLORS,
} from './utils/i18n';
import {formatOpeningHoursBadge} from './utils/openingHours';
import {
  loadFavorites,
  loadOfflineRoutes,
  loadRecentPlaces,
  loadSettings,
  loadTaggedPlaces,
  pushRecentPlace,
  removeTaggedPlace,
  saveFavorites,
  saveOfflineRoutes,
  saveSettings,
  upsertTaggedPlace,
} from './utils/storage';
import {getPlaceCategoryLabel} from './utils/placePhotos';
import {useDeviceCompass} from './utils/useDeviceCompass';
import {useFloatingPip} from './utils/useFloatingPip';
import {useWakeLock} from './utils/useWakeLock';
import {
  buildArrivalAnnouncement,
  buildCurveAheadPrompt,
  buildDistanceAnnouncement,
  buildStartNavigationAnnouncement,
  buildStepInstruction,
  buildStraightDistancePrompt,
  buildTrafficLightAheadPrompt,
  buildTrafficLightPassedPrompt,
  buildWrongTurnPrompt,
  getAdaptiveThresholds,
  getStepCueKey,
  voiceEngine,
} from './utils/voiceEngine';

const INITIAL_GPS: LiveGpsState = {
  status: 'searching',
  lat: null,
  lon: null,
  accuracy: null,
  heading: null,
  speedKmh: null,
  avgSpeedKmh: null,
  maxSpeedKmh: null,
  timestamp: null,
};

function parseClientCoordinates(raw: string): {lat: number; lon: number} | null {
  const s = raw.trim();
  const urlMatch = s.match(/@(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
  if (urlMatch) {
    const lat = Number(urlMatch[1]);
    const lon = Number(urlMatch[2]);
    if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return {lat, lon};
    }
  }
  const plainMatch = s.match(/^(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (plainMatch) {
    const lat = Number(plainMatch[1]);
    const lon = Number(plainMatch[2]);
    if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
      return {lat, lon};
    }
  }
  return null;
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const [capabilities, setCapabilities] = useState<ServerCapabilities | null>(null);
  const [gps, setGps] = useState<LiveGpsState>(INITIAL_GPS);
  const [manualOrigin, setManualOrigin] = useState<{lat: number; lon: number} | null>(null);
  const [pickingOrigin, setPickingOrigin] = useState(false);
  const [destination, setDestination] = useState<PlaceResult | null>(null);
  const [destinationPhotoAttribution, setDestinationPhotoAttribution] = useState<string | null>(null);

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<PlaceResult[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Routing state
  const [routes, setRoutes] = useState<NavigationRoute[]>([]);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [routeLoading, setRouteLoading] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);

  // Live traffic & road-flow status
  const [trafficSegments, setTrafficSegments] = useState<TrafficSegment[]>([]);
  const [trafficAvailable, setTrafficAvailable] = useState(false);
  const [trafficSource, setTrafficSource] = useState<'tomtom_live' | 'osrm_speed_profile' | 'none'>('none');
  const [trafficOverallLevel, setTrafficOverallLevel] = useState<TrafficLevel>('unavailable');
  const [trafficUpdatedAt, setTrafficUpdatedAt] = useState<string | null>(null);
  const [trafficLights, setTrafficLights] = useState<TrafficLightNode[]>([]);

  // Navigation runtime state
  const [isNavigating, setIsNavigating] = useState(false);
  const [followGps, setFollowGps] = useState(false);
  const [currentStepIdx, setCurrentStepIdx] = useState(0);
  const [routeProgressIdx, setRouteProgressIdx] = useState(0);
  const [remainingDistance, setRemainingDistance] = useState<number | null>(null);
  const [remainingDuration, setRemainingDuration] = useState<number | null>(null);
  const [etaUsingSpeed, setEtaUsingSpeed] = useState<number | null>(null);
  const [distanceToTurn, setDistanceToTurn] = useState<number | null>(null);
  const [approachingSignalDist, setApproachingSignalDist] = useState<number | null>(null);
  const [offRoutePrompt, setOffRoutePrompt] = useState(false);
  const [wrongTurnNotice, setWrongTurnNotice] = useState(false);
  const [arrivedBanner, setArrivedBanner] = useState(false);
  const [arrivedSide, setArrivedSide] = useState<DestinationSide | null>(null);

  // Map UI signals
  const [bearing, setBearing] = useState(0);
  const [recenterSignal, setRecenterSignal] = useState(0);
  const [fitRouteSignal, setFitRouteSignal] = useState(0);
  const [resetNorthSignal, setResetNorthSignal] = useState(0);
  const [zoomSignal, setZoomSignal] = useState<{delta: number; tick: number} | null>(null);

  // Drawer & local persistence
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('layers');
  const [recentPlaces, setRecentPlaces] = useState<PlaceResult[]>(() => loadRecentPlaces());
  const [favorites, setFavorites] = useState<PlaceResult[]>(() => loadFavorites());
  const [savedRoutes, setSavedRoutes] = useState<SavedOfflineRoute[]>(() => loadOfflineRoutes());
  const [taggedPlaces, setTaggedPlaces] = useState<TaggedPlace[]>(() => loadTaggedPlaces());
  const [tagModalOpen, setTagModalOpen] = useState(false);
  const [tagDraftCategory, setTagDraftCategory] = useState<PlaceTagCategory>('home');
  const [tagDraftLabel, setTagDraftLabel] = useState('');
  const [tagTargetPlace, setTagTargetPlace] = useState<PlaceResult | null>(null);

  // Google Maps Demo Key quota & billing banner state (top-level so unmounts never clear it)
  const [quotaExceeded, setQuotaExceeded] = useState(false);
  const [quotaDismissed, setQuotaDismissed] = useState(false);
  const [billingRequired, setBillingRequired] = useState(
    () => Boolean((window as unknown as {__gmpBillingRequired?: boolean}).__gmpBillingRequired),
  );
  const [billingDismissed, setBillingDismissed] = useState(false);

  // 360° Street View modal & Along-Route Search overlay & Opening Hours
  const [streetViewTarget, setStreetViewTarget] = useState<{
    lat: number;
    lon: number;
    title: string;
    subtitle?: string;
  } | null>(null);
  const [alongRouteSearchOpen, setAlongRouteSearchOpen] = useState(false);
  const [destinationHours, setDestinationHours] = useState<OpeningHoursInfo | null>(null);

  // Refs for non-overlapping real-time tracking & anti-flicker guards
  const speedSamplesRef = useRef<number[]>([]);
  const smoothedSpeedKmhRef = useRef<number | null>(null);
  const maxSpeedRef = useRef<number>(0);
  const announcedKeysRef = useRef<Set<string>>(new Set());
  const announcedLightsRef = useRef<Set<string>>(new Set());
  const announcedCurvesRef = useRef<Set<number>>(new Set());
  const approachedLightsRef = useRef<Map<string, {minDist: number}>>(new Map());
  const passedLightsRef = useRef<Set<string>>(new Set());
  const lastLightsFetchCenterRef = useRef<{lat: number; lon: number} | null>(null);
  const lastNavPosRef = useRef<{lat: number; lon: number} | null>(null);
  const navTravelHeadingRef = useRef<number | null>(null);
  const lastTrafficSpokenRef = useRef<TrafficLevel>('unavailable');
  const lastRerouteAtRef = useRef<number>(0);
  const lastAutoCenterRef = useRef<boolean>(false);
  const lastRouteKeyRef = useRef<string>('');
  const autoEndTripTimerRef = useRef<number | null>(null);

  const clearAutoEndTimer = useCallback(() => {
    if (autoEndTripTimerRef.current != null) {
      window.clearTimeout(autoEndTripTimerRef.current);
      autoEndTripTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      if (autoEndTripTimerRef.current != null) {
        window.clearTimeout(autoEndTripTimerRef.current);
        autoEndTripTimerRef.current = null;
      }
    };
  }, []);

  // Listen for Google Maps Platform quota & billing events from main.tsx / StreetViewModal
  useEffect(() => {
    const onQuotaExceeded = () => {
      setQuotaExceeded(true);
      setQuotaDismissed(false);
    };
    const onBillingRequired = () => {
      setBillingRequired(true);
      setBillingDismissed(false);
    };
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    window.addEventListener('gmp-billing-required', onBillingRequired);
    return () => {
      window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
      window.removeEventListener('gmp-billing-required', onBillingRequired);
    };
  }, []);

  // Dual-layer stay-awake: Screen Wake Lock while map is open + silent looping video while navigating
  useWakeLock(true, isNavigating);

  // Real phone magnetometer compass (Utara=0°, Timur=90°, Selatan=180°, Barat=270°)
  const deviceCompass = useDeviceCompass(true);
  // Prefer GPS course while moving (>= 4 km/h), otherwise use live phone magnetometer heading
  const activePhoneHeading =
    gps.heading != null && Number.isFinite(gps.heading) && gps.speedKmh != null && gps.speedKmh >= 4
      ? gps.heading
      : deviceCompass.headingDeg ?? gps.heading;
  const effectiveGps = useMemo(
    () => (activePhoneHeading != null && gps.heading !== activePhoneHeading ? {...gps, heading: activePhoneHeading} : gps),
    [gps, activePhoneHeading],
  );

  // Unlock mobile audio playback on first user interaction so async AI TTS always plays aloud
  useEffect(() => {
    const onFirstGesture = () => {
      voiceEngine.unlock();
    };
    window.addEventListener('pointerdown', onFirstGesture, {passive: true, once: true});
    window.addEventListener('touchstart', onFirstGesture, {passive: true, once: true});
    window.addEventListener('keydown', onFirstGesture, {passive: true, once: true});
    return () => {
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('touchstart', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
    };
  }, []);

  const s = getStrings(settings.language);
  const activeRoute = useMemo(
    () => routes.find((r) => r.id === selectedRouteId) || routes[0] || null,
    [routes, selectedRouteId],
  );
  // Precompute monotonic route-polyline vertex index for every maneuver step so voice, banner & map stay locked
  const stepRouteIndices = useMemo(
    () => (activeRoute ? computeStepVertexIndices(activeRoute.steps, activeRoute.geometry.coordinates) : ([] as number[])),
    [activeRoute],
  );
  const effectiveOrigin = useMemo(() => {
    if (gps.lat != null && gps.lon != null) return {lat: gps.lat, lon: gps.lon};
    return manualOrigin;
  }, [gps.lat, gps.lon, manualOrigin]);

  const isFavorite = useMemo(() => {
    if (!destination) return false;
    return favorites.some((f) => f.id === destination.id);
  }, [destination, favorites]);

  const activeDestinationTag = useMemo(() => {
    if (!destination) return null;
    return (
      taggedPlaces.find(
        (tp) =>
          tp.id === destination.id ||
          Math.hypot(tp.lat - destination.lat, tp.lon - destination.lon) < 0.0004,
      ) || null
    );
  }, [destination, taggedPlaces]);

  const homeTag = useMemo(() => taggedPlaces.find((tp) => tp.tagCategory === 'home') || null, [taggedPlaces]);
  const workTag = useMemo(() => taggedPlaces.find((tp) => tp.tagCategory === 'work') || null, [taggedPlaces]);
  const extraTags = useMemo(
    () => taggedPlaces.filter((tp) => tp.tagCategory !== 'home' && tp.tagCategory !== 'work'),
    [taggedPlaces],
  );

  // Persist settings & keep <html lang> synced
  useEffect(() => {
    saveSettings(settings);
    document.documentElement.lang = settings.language;
  }, [settings]);

  // Fetch backend proxy capabilities once
  useEffect(() => {
    fetchCapabilities()
      .then((cap) => {
        setCapabilities(cap);
        setTrafficAvailable(cap.liveTrafficAvailable);
      })
      .catch(() => {});
  }, []);

  // Fetch real shop/place opening hours whenever destination changes
  useEffect(() => {
    if (!destination) {
      setDestinationHours(null);
      return;
    }
    let cancelled = false;
    setDestinationHours(destination.openingHours || null);
    fetchPlaceHours(destination, settings.language)
      .then((info) => {
        if (!cancelled && info) setDestinationHours(info);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [destination, settings.language]);

  // Helper to apply a real live GPS position update
  const applyRealGpsPosition = useCallback((pos: GeolocationPosition) => {
    const {latitude, longitude, accuracy, heading, speed} = pos.coords;
    const speedKmh = speed != null && Number.isFinite(speed) && speed >= 0 ? speed * 3.6 : null;

    let avgSpeedKmh: number | null = null;
    let maxSpeedKmh: number | null = null;
    if (speedKmh != null) {
      speedSamplesRef.current.push(speedKmh);
      if (speedSamplesRef.current.length > 180) speedSamplesRef.current.shift();
      const sum = speedSamplesRef.current.reduce((a, b) => a + b, 0);
      avgSpeedKmh = sum / speedSamplesRef.current.length;
      if (speedKmh > maxSpeedRef.current) maxSpeedRef.current = speedKmh;
      maxSpeedKmh = maxSpeedRef.current;
    } else if (speedSamplesRef.current.length > 0) {
      const sum = speedSamplesRef.current.reduce((a, b) => a + b, 0);
      avgSpeedKmh = sum / speedSamplesRef.current.length;
      maxSpeedKmh = maxSpeedRef.current;
    }

    setGps({
      status: 'active',
      source: 'gps',
      lat: latitude,
      lon: longitude,
      accuracy: Number.isFinite(accuracy) ? accuracy : null,
      heading: heading != null && Number.isFinite(heading) ? heading : null,
      speedKmh,
      avgSpeedKmh,
      maxSpeedKmh,
      timestamp: pos.timestamp,
    });

    if (!lastAutoCenterRef.current) {
      lastAutoCenterRef.current = true;
      setFollowGps(true);
      setRecenterSignal((c) => c + 1);
    }
  }, []);

  // Automatic location detection: live high-accuracy GPS -> Wi-Fi network GPS -> free approximate IP fallback
  useEffect(() => {
    let cancelled = false;
    let gotRealGps = false;

    const fallbackToApproxIp = async (reason: 'denied' | 'unavailable') => {
      if (cancelled || gotRealGps) return;
      const ipLoc = await fetchApproxLocation();
      if (cancelled || gotRealGps) return;
      if (ipLoc.available && ipLoc.lat != null && ipLoc.lon != null) {
        const label = [ipLoc.city, ipLoc.region, ipLoc.country].filter(Boolean).join(', ');
        setGps({
          status: 'approximate',
          source: 'ip',
          placeLabel: label || undefined,
          lat: ipLoc.lat,
          lon: ipLoc.lon,
          accuracy: null,
          heading: null,
          speedKmh: null,
          avgSpeedKmh: null,
          maxSpeedKmh: null,
          timestamp: Date.now(),
        });
        if (!lastAutoCenterRef.current) {
          lastAutoCenterRef.current = true;
          setRecenterSignal((c) => c + 1);
        }
      } else {
        setGps((prev) => (prev.status === 'active' ? prev : {...prev, status: reason}));
      }
    };

    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      fallbackToApproxIp('unavailable');
      return () => {
        cancelled = true;
      };
    }

    // Immediate one-shot GPS request (fast Wi-Fi/network fallback if high accuracy times out)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        gotRealGps = true;
        if (!cancelled) applyRealGpsPosition(pos);
      },
      (err) => {
        if (cancelled || gotRealGps) return;
        if (err.code === err.PERMISSION_DENIED) {
          fallbackToApproxIp('denied');
          return;
        }
        navigator.geolocation.getCurrentPosition(
          (pos2) => {
            gotRealGps = true;
            if (!cancelled) applyRealGpsPosition(pos2);
          },
          () => fallbackToApproxIp('unavailable'),
          {enableHighAccuracy: false, maximumAge: 60000, timeout: 8000},
        );
      },
      {enableHighAccuracy: true, maximumAge: 5000, timeout: 9000},
    );

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        gotRealGps = true;
        if (!cancelled) applyRealGpsPosition(pos);
      },
      (err) => {
        if (!gotRealGps && !cancelled) {
          fallbackToApproxIp(err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable');
        }
      },
      {
        enableHighAccuracy: true,
        maximumAge: 2500,
        timeout: 15000,
      },
    );

    return () => {
      cancelled = true;
      navigator.geolocation.clearWatch(watchId);
    };
  }, [applyRealGpsPosition]);

  // Debounced OSM Nominatim + Photon place search + instant direct coordinate parsing
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    const direct = parseClientCoordinates(q);
    if (direct) {
      setSearchLoading(false);
      setSearchResults([
        {
          id: `coord-${direct.lat.toFixed(5)},${direct.lon.toFixed(5)}`,
          name: `${direct.lat.toFixed(5)}, ${direct.lon.toFixed(5)}`,
          displayName: settings.language === 'en' ? 'Exact GPS Coordinates' : 'Koordinat GPS Tepat',
          lat: direct.lat,
          lon: direct.lon,
          type: 'coordinates',
          category: 'coordinates',
        },
      ]);
      return;
    }
    const timer = setTimeout(() => {
      setSearchLoading(true);
      searchPlaces(q, settings.language, effectiveOrigin)
        .then((res) => setSearchResults(res))
        .catch(() => setSearchResults([]))
        .finally(() => setSearchLoading(false));
    }, 340);
    return () => clearTimeout(timer);
  }, [searchQuery, settings.language, effectiveOrigin]);

  const refreshLiveTraffic = useCallback(
    async (routeToSample: NavigationRoute | null) => {
      if (!routeToSample) return;
      const pts = sampleRoutePoints(routeToSample.geometry.coordinates, 8);
      if (pts.length === 0) return;
      try {
        const res = await fetchTrafficFlow(pts);
        setTrafficUpdatedAt(res.updatedAt);
        if (res.available) {
          setTrafficAvailable(true);
          setTrafficSource('tomtom_live');
          setTrafficOverallLevel(res.overallLevel);
          setTrafficSegments(res.segments);
          if (
            isNavigating &&
            settings.voice.announceTrafficConditions &&
            res.overallLevel !== 'unavailable' &&
            res.overallLevel !== lastTrafficSpokenRef.current
          ) {
            lastTrafficSpokenRef.current = res.overallLevel;
            const phrase = getTrafficVoicePhrase(res.overallLevel, settings.voice.language);
            if (phrase) voiceEngine.speak(phrase, settings.voice, 2);
          }
        } else if (routeToSample.trafficSegments && routeToSample.trafficSegments.length > 0) {
          // Keep real OpenStreetMap road-speed flow profile when live TomTom feed isn't configured
          setTrafficAvailable(true);
          setTrafficSource(routeToSample.trafficSource || 'osrm_speed_profile');
          setTrafficOverallLevel(routeToSample.trafficLevel);
          setTrafficSegments([]);
        } else {
          setTrafficAvailable(false);
          setTrafficSource('none');
          setTrafficOverallLevel('unavailable');
          setTrafficSegments([]);
        }
      } catch {
        if (!routeToSample.trafficSegments || routeToSample.trafficSegments.length === 0) {
          setTrafficAvailable(false);
          setTrafficSource('none');
          setTrafficOverallLevel('unavailable');
        }
      }
    },
    [isNavigating, settings.voice],
  );

  // Request real routes & OSM traffic lights when origin + destination are known
  const calculateRoute = useCallback(
    async (
      origin: {lat: number; lon: number},
      dest: PlaceResult,
      silent = false,
      headingBearing?: number | null,
    ) => {
      if (!silent) setRouteLoading(true);
      setRouteError(null);
      setOffRoutePrompt(false);
      setArrivedBanner(false);
      try {
        const data = await fetchRoutes(
          origin,
          {lat: dest.lat, lon: dest.lon},
          settings.language,
          settings.avoidTolls,
          headingBearing,
        );
        if (!data.routes || data.routes.length === 0) {
          if (!silent) {
            setRoutes([]);
            setSelectedRouteId(null);
            setRouteError(s.noRouteFound);
          }
          return;
        }
        // Prefer avoid_toll route if user enabled avoidTolls toggle
        let preferred = data.routes[0];
        if (settings.avoidTolls) {
          const noToll = data.routes.find((r) => r.tags.includes('avoid_toll'));
          if (noToll) preferred = noToll;
        }
        const hasRealFlow = Boolean(preferred.trafficAvailable && preferred.trafficSegments?.length > 0);
        setRoutes(data.routes);
        setSelectedRouteId(preferred.id);
        setTrafficAvailable(data.trafficAvailable || hasRealFlow || Boolean(capabilities?.liveTrafficAvailable));
        setTrafficSource(
          data.trafficSource === 'tomtom_live' || capabilities?.liveTrafficAvailable
            ? 'tomtom_live'
            : hasRealFlow
              ? preferred.trafficSource || 'osrm_speed_profile'
              : 'none',
        );
        setTrafficUpdatedAt(data.updatedAt);
        setTrafficOverallLevel(preferred.trafficLevel);
        setCurrentStepIdx(0);
        setRouteProgressIdx(0);
        setDistanceToTurn(null);
        setRemainingDistance(preferred.distance);
        setRemainingDuration(preferred.duration);
        announcedKeysRef.current.clear();
        announcedLightsRef.current.clear();
        announcedCurvesRef.current.clear();
        approachedLightsRef.current.clear();
        passedLightsRef.current.clear();
        lastNavPosRef.current = null;
        if (!silent) {
          setFitRouteSignal((c) => c + 1);
        }

        // Load real OSM traffic signals across route bounds (and immediately around origin for very long trips)
        const bounds = computeRouteBounds(preferred.geometry.coordinates);
        if (bounds) {
          const [[west, south], [east, north]] = bounds;
          const isLargeRoute = north - south > 1.0 || east - west > 1.0;
          const pad = isLargeRoute ? 0.04 : 0.025;
          const fetchBox = isLargeRoute
            ? {
                south: origin.lat - pad,
                west: origin.lon - pad,
                north: origin.lat + pad,
                east: origin.lon + pad,
              }
            : {
                south: south - pad,
                west: west - pad,
                north: north + pad,
                east: east + pad,
              };
          fetchTrafficLights(fetchBox)
            .then((tl) => {
              if (tl.available && tl.lights.length > 0) {
                setTrafficLights(tl.lights);
                lastLightsFetchCenterRef.current = {lat: origin.lat, lon: origin.lon};
              }
            })
            .catch(() => {});
        }
        if (data.trafficAvailable) {
          setTrafficSegments([]);
        } else {
          refreshLiveTraffic(preferred);
        }
      } catch {
        if (!silent) setRouteError(s.noRouteFound);
      } finally {
        if (!silent) setRouteLoading(false);
      }
    },
    [capabilities?.liveTrafficAvailable, refreshLiveTraffic, s.noRouteFound, settings.avoidTolls, settings.language],
  );

  // Rolling local OSM traffic-signal fetch around live GPS so long routes & wrong turns always have signals
  useEffect(() => {
    if (!settings.showTrafficLights || gps.lat == null || gps.lon == null) return;
    const prev = lastLightsFetchCenterRef.current;
    if (prev && haversineMeters(prev.lat, prev.lon, gps.lat, gps.lon) < 1600) return;
    lastLightsFetchCenterRef.current = {lat: gps.lat, lon: gps.lon};
    const pad = 0.035;
    fetchTrafficLights({
      south: gps.lat - pad,
      west: gps.lon - pad,
      north: gps.lat + pad,
      east: gps.lon + pad,
    })
      .then((tl) => {
        if (tl.available && tl.lights.length > 0) {
          setTrafficLights((existing) => {
            const byId = new Map<string, TrafficLightNode>();
            for (const item of existing) byId.set(item.id, item);
            for (const item of tl.lights) byId.set(item.id, item);
            return Array.from(byId.values()).slice(-500);
          });
        }
      })
      .catch(() => {});
  }, [gps.lat, gps.lon, settings.showTrafficLights]);

  // Only calculate route when destination, avoidTolls, manual origin, or FIRST origin changes
  // (Prevents map & UI flickering on every live GPS coordinate tick!)
  useEffect(() => {
    if (!destination || !effectiveOrigin || isNavigating) return;
    const originKey = manualOrigin
      ? `m:${manualOrigin.lat.toFixed(4)},${manualOrigin.lon.toFixed(4)}`
      : 'gps-initial';
    const key = `${destination.id}|${settings.avoidTolls}|${originKey}`;
    if (lastRouteKeyRef.current === key) return;
    lastRouteKeyRef.current = key;
    calculateRoute(effectiveOrigin, destination, false, activePhoneHeading);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destination?.id, Boolean(effectiveOrigin), manualOrigin?.lat, manualOrigin?.lon, settings.avoidTolls, isNavigating]);

  // Periodic live traffic refresh during active navigation when provider is configured
  useEffect(() => {
    if (!isNavigating || !activeRoute || !capabilities?.liveTrafficAvailable) return;
    const interval = setInterval(() => {
      refreshLiveTraffic(activeRoute);
    }, 90_000);
    return () => clearInterval(interval);
  }, [isNavigating, activeRoute, capabilities?.liveTrafficAvailable, refreshLiveTraffic]);

  // Real-time turn-by-turn guidance, distance announcements, signal alerts & off-route detection
  useEffect(() => {
    if (!isNavigating || !activeRoute || gps.lat == null || gps.lon == null) return;
    const coords = activeRoute.geometry.coordinates;
    const steps = activeRoute.steps;
    if (coords.length === 0 || steps.length === 0) return;

    // 1. Check deviation from route geometry with forward-biased local window (prevents looping/U-turn leg jumps)
    const projection = distanceToLineStringMeters(gps.lat, gps.lon, coords, routeProgressIdx);
    const {distance: distFromRoute, closestIndex, segmentIndex, t: segT} = projection;
    if (distFromRoute > 40 && Date.now() - lastRerouteAtRef.current > 12000 && destination) {
      if (settings.autoReroute) {
        lastRerouteAtRef.current = Date.now();
        setWrongTurnNotice(true);
        voiceEngine.speak(buildWrongTurnPrompt(settings.voice.language), settings.voice, 4, 'reroute');
        calculateRoute({lat: gps.lat, lon: gps.lon}, destination, true, gps.heading);
        setTimeout(() => setWrongTurnNotice(false), 5500);
      } else {
        setOffRoutePrompt(true);
      }
      return;
    } else if (distFromRoute <= 30 && offRoutePrompt) {
      setOffRoutePrompt(false);
    }

    // Update forward route progress index (throttled to >= 2 vertices to avoid map flicker)
    setRouteProgressIdx((prev) => (Math.abs(closestIndex - prev) >= 2 || closestIndex === 0 ? closestIndex : prev));

    // 2. Compute remaining distance smoothly from exact projected point on active road + REAL SPEED-BLENDED ETA!
    const remDist = distanceAlongRouteFromProjection(coords, segmentIndex, segT, coords.length - 1);
    setRemainingDistance(remDist);

    const avgRatio = activeRoute.distance > 0 ? Math.min(1, remDist / activeRoute.distance) : 0;
    const roadRemainingSec = activeRoute.duration * avgRatio;

    if (gps.speedKmh != null && Number.isFinite(gps.speedKmh) && gps.speedKmh >= 8) {
      const prevSmooth = smoothedSpeedKmhRef.current;
      smoothedSpeedKmhRef.current =
        prevSmooth == null ? gps.speedKmh : prevSmooth * 0.75 + gps.speedKmh * 0.25;
    }

    const smoothedKmh = smoothedSpeedKmhRef.current;
    if (smoothedKmh != null && smoothedKmh >= 10 && remDist > 60) {
      const liveSpeedMs = smoothedKmh / 3.6;
      const speedEtaSec = remDist / liveSpeedMs;
      // Blend 65% actual live vehicle speed with 35% road pace for realistic, stable ETA
      const blendedSec = Math.max(15, speedEtaSec * 0.65 + roadRemainingSec * 0.35);
      setRemainingDuration(blendedSec);
      setEtaUsingSpeed(Math.round(smoothedKmh));
    } else {
      setRemainingDuration(roadRemainingSec);
      setEtaUsingSpeed(null);
    }

    // 3. Advance step ONLY after the vehicle has actually PASSED the maneuver vertex (never skip turns 28m early!)
    let bestStepIdx = currentStepIdx;
    for (let i = Math.max(0, currentStepIdx); i < steps.length - 1; i++) {
      const sVertex = stepRouteIndices[i] ?? 0;
      const passedVertex =
        closestIndex > sVertex || (segmentIndex === sVertex && segT >= 0.4);
      if (i > currentStepIdx && passedVertex) {
        bestStepIdx = i;
      } else if (i > currentStepIdx) {
        break;
      }
    }
    if (bestStepIdx !== currentStepIdx) setCurrentStepIdx(bestStepIdx);

    const nextStepIdx = Math.min(bestStepIdx + 1, steps.length - 1);
    const nextStep = steps[nextStepIdx];
    const nextStepVertex = stepRouteIndices[nextStepIdx] ?? coords.length - 1;
    // Measure exact road distance smoothly along polyline from current projected position to the upcoming maneuver vertex
    const roadDistToNext =
      nextStepVertex > segmentIndex
        ? distanceAlongRouteFromProjection(coords, segmentIndex, segT, nextStepVertex)
        : haversineMeters(gps.lat, gps.lon, nextStep.location[1], nextStep.location[0]);
    const dToNext = Math.max(0, roadDistToNext);
    setDistanceToTurn(dToNext);

    // Derive reliable live forward travel heading (sensor -> movement -> route tangent)
    const prevNavPos = lastNavPosRef.current;
    if (prevNavPos && haversineMeters(prevNavPos.lat, prevNavPos.lon, gps.lat, gps.lon) >= 3) {
      navTravelHeadingRef.current = calculateBearing(prevNavPos.lat, prevNavPos.lon, gps.lat, gps.lon);
      lastNavPosRef.current = {lat: gps.lat, lon: gps.lon};
    } else if (!prevNavPos) {
      lastNavPosRef.current = {lat: gps.lat, lon: gps.lon};
    }
    const routeNextIdx = Math.min(coords.length - 1, closestIndex + 1);
    const routePrevIdx = Math.max(0, routeNextIdx - 1);
    const routeSegBearing =
      routeNextIdx > routePrevIdx
        ? calculateBearing(coords[routePrevIdx][1], coords[routePrevIdx][0], coords[routeNextIdx][1], coords[routeNextIdx][0])
        : null;
    const travelHeading =
      gps.heading != null && Number.isFinite(gps.heading) && (gps.speedKmh == null || gps.speedKmh >= 3)
        ? gps.heading
        : navTravelHeadingRef.current ?? routeSegBearing;

    // 4. Arrival check with accurate right/left/ahead destination side detection
    const destDist = destination ? haversineMeters(gps.lat, gps.lon, destination.lat, destination.lon) : remDist;
    if (destDist <= 30 || (nextStep.type === 'arrive' && dToNext <= 30)) {
      const arrKey = 'arrived';
      if (!announcedKeysRef.current.has(arrKey)) {
        announcedKeysRef.current.add(arrKey);
        let side: DestinationSide = 'ahead';
        if (destination) {
          // Walk ~25m back from route end so tiny curb kinks don't skew approach heading
          let approachHeading = travelHeading;
          const endCoord = coords[coords.length - 1];
          if (coords.length >= 2 && endCoord) {
            let backIdx = coords.length - 2;
            while (
              backIdx > 0 &&
              haversineMeters(coords[backIdx][1], coords[backIdx][0], endCoord[1], endCoord[0]) < 25
            ) {
              backIdx--;
            }
            if (haversineMeters(coords[backIdx][1], coords[backIdx][0], endCoord[1], endCoord[0]) >= 5) {
              approachHeading = calculateBearing(
                coords[backIdx][1],
                coords[backIdx][0],
                endCoord[1],
                endCoord[0],
              );
            }
          }
          // Prefer snapped road endpoint -> pin bearing when pin sits off the road centerline
          const pinOffsetFromRoad = endCoord
            ? haversineMeters(endCoord[1], endCoord[0], destination.lat, destination.lon)
            : 0;
          const refLat = endCoord && pinOffsetFromRoad >= 2 ? endCoord[1] : gps.lat;
          const refLon = endCoord && pinOffsetFromRoad >= 2 ? endCoord[0] : gps.lon;
          side = detectDestinationSide(approachHeading, refLat, refLon, destination.lat, destination.lon);
        }
        setArrivedSide(side);
        setArrivedBanner(true);
        setIsNavigating(false);
        setOffRoutePrompt(false);
        setWrongTurnNotice(false);
        setApproachingSignalDist(null);
        setRemainingDistance(0);
        setRemainingDuration(0);
        setEtaUsingSpeed(null);
        const arriveCueKey =
          side === 'right' ? 'arrive_right' : side === 'left' ? 'arrive_left' : 'arrive_ahead';
        voiceEngine.speak(buildArrivalAnnouncement(side, settings.voice.language), settings.voice, 5, arriveCueKey);
        // Automatically close/dismiss the finished trip after arrival voice finishes (~6.5s)
        clearAutoEndTimer();
        autoEndTripTimerRef.current = window.setTimeout(() => {
          autoEndTripTimerRef.current = null;
          lastRouteKeyRef.current = '';
          setIsNavigating(false);
          setFollowGps(false);
          setOffRoutePrompt(false);
          setWrongTurnNotice(false);
          setApproachingSignalDist(null);
          setRouteProgressIdx(0);
          setEtaUsingSpeed(null);
          setRemainingDistance(null);
          setRemainingDuration(null);
          setDestination(null);
          setRoutes([]);
          setSelectedRouteId(null);
          setRouteError(null);
          setSearchQuery('');
          setTrafficSegments([]);
          setArrivedBanner(false);
          setArrivedSide(null);
          announcedCurvesRef.current.clear();
          approachedLightsRef.current.clear();
          passedLightsRef.current.clear();
        }, 6500);
      }
      return;
    }

    // 5. Calm, non-confusing voice cues strictly aligned with real route geometry & exact step vertex
    const thresholds = getAdaptiveThresholds(gps.speedKmh, settings.voice.distanceAdaptive);
    const stepKeyBase = `step:${nextStepIdx}`;
    const nextMod = resolveTrueStepModifier(nextStep, coords, nextStepVertex);
    const nextType = (nextStep.type || '').toLowerCase();
    const isTrivialStraight =
      (nextType === 'continue' || nextType === 'new name' || nextType === 'depart') &&
      nextMod === 'straight' &&
      !nextStep.hasToll &&
      !nextStep.isTunnel &&
      !nextStep.isBridge;
    const nextCueKey = getStepCueKey(nextStep, coords, nextStepVertex);

    if (dToNext > 650 && !announcedKeysRef.current.has(`${stepKeyBase}:straight`)) {
      announcedKeysRef.current.add(`${stepKeyBase}:straight`);
      voiceEngine.speak(
        buildStraightDistancePrompt(dToNext, nextStep, settings.voice.language, coords, travelHeading, nextStepVertex),
        settings.voice,
        2,
        'straight',
        false,
      );
    } else if (!isTrivialStraight) {
      if (dToNext <= thresholds.now && !announcedKeysRef.current.has(`${stepKeyBase}:now`)) {
        announcedKeysRef.current.add(`${stepKeyBase}:now`);
        const isCurveMod =
          nextMod === 'sharp left' ||
          nextMod === 'sharp right' ||
          ((nextMod === 'slight left' || nextMod === 'slight right') && nextType !== 'fork');
        voiceEngine.speak(
          buildDistanceAnnouncement(nextStep, 'now', dToNext, settings.voice.language, coords, nextStepVertex),
          settings.voice,
          4,
          nextCueKey,
          !isCurveMod,
        );
      } else if (
        dToNext <= thresholds.prepare &&
        dToNext > thresholds.now &&
        !announcedKeysRef.current.has(`${stepKeyBase}:prepare`)
      ) {
        announcedKeysRef.current.add(`${stepKeyBase}:prepare`);
        voiceEngine.speak(
          buildDistanceAnnouncement(nextStep, 'prepare', dToNext, settings.voice.language, coords, nextStepVertex),
          settings.voice,
          3,
          nextCueKey,
          // Never substitute a distant advance warning with a saved "turn now" clip
          false,
        );
      }
    }

    // 6. Real OpenStreetMap traffic signal proximity (distance ahead in meters) & passed alert
    if (settings.showTrafficLights && trafficLights.length > 0) {
      let nearestAheadSignal: {id: string; dist: number} | null = null;
      let passedJustNow = false;

      for (const light of trafficLights) {
        if (passedLightsRef.current.has(light.id)) continue;
        const d = haversineMeters(gps.lat, gps.lon, light.lat, light.lon);
        if (d > 300 && !approachedLightsRef.current.has(light.id)) continue;

        const bearingToLight = calculateBearing(gps.lat, gps.lon, light.lat, light.lon);
        const angleDiff = travelHeading != null ? Math.abs(shortestAngleDelta(travelHeading, bearingToLight)) : 0;
        const isAhead = travelHeading == null || angleDiff <= 80;
        const isBehind = travelHeading != null && angleDiff >= 100;

        if ((isAhead && d <= 260) || (!isBehind && d <= 35)) {
          const prev = approachedLightsRef.current.get(light.id);
          approachedLightsRef.current.set(light.id, {minDist: prev ? Math.min(prev.minDist, d) : d});
          if (isAhead && d <= 260 && (!nearestAheadSignal || d < nearestAheadSignal.dist)) {
            nearestAheadSignal = {id: light.id, dist: d};
          }
        } else {
          const tracked = approachedLightsRef.current.get(light.id);
          if (tracked) {
            const passedCondition =
              tracked.minDist <= 55 &&
              ((isBehind && d >= 10) || (d > tracked.minDist + 18 && angleDiff >= 85));
            if (passedCondition) {
              approachedLightsRef.current.delete(light.id);
              passedLightsRef.current.add(light.id);
              passedJustNow = true;
            } else if (d > 320) {
              approachedLightsRef.current.delete(light.id);
            }
          }
        }
      }

      setApproachingSignalDist(nearestAheadSignal ? nearestAheadSignal.dist : null);

      if (passedJustNow && settings.voice.announceTrafficLights) {
        voiceEngine.speak(buildTrafficLightPassedPrompt(settings.voice.language), settings.voice, 3, 'light_passed');
      } else if (
        nearestAheadSignal &&
        nearestAheadSignal.dist <= 260 &&
        nearestAheadSignal.dist >= 25 &&
        settings.voice.announceTrafficLights &&
        !announcedLightsRef.current.has(nearestAheadSignal.id)
      ) {
        announcedLightsRef.current.add(nearestAheadSignal.id);
        voiceEngine.speak(
          buildTrafficLightAheadPrompt(nearestAheadSignal.dist, settings.voice.language),
          settings.voice,
          2,
          'light_ahead',
        );
      }
    } else {
      setApproachingSignalDist(null);
    }

    // 7. Sharp curve (selekoh) detection only when well clear of any upcoming turn step so cues never conflict
    const turnStepImminent = nextStep.type !== 'arrive' && dToNext <= 160;
    if (coords.length >= 6 && !turnStepImminent) {
      let accDist = 0;
      for (let i = closestIndex; i < coords.length - 3; i++) {
        accDist += haversineMeters(coords[i][1], coords[i][0], coords[i + 1][1], coords[i + 1][0]);
        if (accDist < 65) continue;
        if (accDist > 240) break;

        // Compare incoming vs outgoing tangent across a ~30-50m span
        const backIdx = Math.max(closestIndex, i - 2);
        const fwdIdx = Math.min(coords.length - 1, i + 2);
        const spanIn = haversineMeters(coords[backIdx][1], coords[backIdx][0], coords[i][1], coords[i][0]);
        const spanOut = haversineMeters(coords[i][1], coords[i][0], coords[fwdIdx][1], coords[fwdIdx][0]);
        if (spanIn < 18 || spanOut < 18) continue;

        const bIn = calculateBearing(coords[backIdx][1], coords[backIdx][0], coords[i][1], coords[i][0]);
        const bOut = calculateBearing(coords[i][1], coords[i][0], coords[fwdIdx][1], coords[fwdIdx][0]);
        const bend = shortestAngleDelta(bIn, bOut);
        const absBend = Math.abs(bend);
        if (absBend < 52 || absBend > 140) continue;

        // Skip if ANY upcoming turn maneuver step is within 160m of this curve vertex
        const nearAnyTurnStep = activeRoute.steps
          .slice(bestStepIdx + 1, bestStepIdx + 4)
          .some((st) => st.type !== 'arrive' && haversineMeters(coords[i][1], coords[i][0], st.location[1], st.location[0]) < 160);
        if (nearAnyTurnStep) continue;

        // Deduplicate curves within 4 indices of an already-announced curve
        let alreadyAnnounced = false;
        for (const prevIdx of announcedCurvesRef.current) {
          if (Math.abs(prevIdx - i) <= 4) {
            alreadyAnnounced = true;
            break;
          }
        }
        if (alreadyAnnounced) continue;

        announcedCurvesRef.current.add(i);
        const dir: 'left' | 'right' = bend > 0 ? 'right' : 'left';
        const isSharp = absBend >= 70;
        voiceEngine.speak(buildCurveAheadPrompt(dir, isSharp, accDist, settings.voice.language), settings.voice, 2, 'curve');
        break;
      }
    }
  }, [
    isNavigating,
    activeRoute,
    stepRouteIndices,
    gps.lat,
    gps.lon,
    gps.heading,
    gps.speedKmh,
    currentStepIdx,
    routeProgressIdx,
    destination,
    trafficLights,
    offRoutePrompt,
    calculateRoute,
    clearAutoEndTimer,
    settings.autoReroute,
    settings.showTrafficLights,
    settings.voice,
  ]);

  const handleSelectPlace = (place: PlaceResult) => {
    clearAutoEndTimer();
    setDestination(place);
    setSearchOpen(false);
    setSearchQuery(place.name);
    setIsNavigating(false);
    setArrivedBanner(false);
    setArrivedSide(null);
    setRecentPlaces(pushRecentPlace(place));
  };

  const handleMapTap = useCallback(
    async (lat: number, lon: number) => {
      if (isNavigating) return;
      setSearchOpen(false);
      if (pickingOrigin) {
        setManualOrigin({lat, lon});
        setPickingOrigin(false);
        return;
      }
      const place = await reverseGeocode(lat, lon, settings.language);
      clearAutoEndTimer();
      setDestination(place);
      setSearchQuery(place.name);
      setArrivedBanner(false);
      setArrivedSide(null);
    },
    [clearAutoEndTimer, isNavigating, pickingOrigin, settings.language],
  );

  const handleStartNavigation = () => {
    if (!activeRoute || !destination) return;
    clearAutoEndTimer();
    // Unlock audio playback and iOS magnetometer compass synchronously inside user tap
    voiceEngine.unlock();
    if (deviceCompass.needsPermission) {
      void deviceCompass.requestPermission();
    }
    setSettings((prev) => (prev.compassMode === 'heading-up' ? prev : {...prev, compassMode: 'heading-up'}));
    setIsNavigating(true);
    setFollowGps(true);
    setArrivedBanner(false);
    setArrivedSide(null);
    setCurrentStepIdx(0);
    setRouteProgressIdx(0);
    setWrongTurnNotice(false);
    setEtaUsingSpeed(null);
    smoothedSpeedKmhRef.current = null;
    setRemainingDistance(activeRoute.distance);
    setRemainingDuration(activeRoute.duration);
    announcedKeysRef.current.clear();
    announcedLightsRef.current.clear();
    announcedCurvesRef.current.clear();
    approachedLightsRef.current.clear();
    passedLightsRef.current.clear();
    lastNavPosRef.current = gps.lat != null && gps.lon != null ? {lat: gps.lat, lon: gps.lon} : null;
    navTravelHeadingRef.current = gps.heading != null && Number.isFinite(gps.heading) ? gps.heading : null;
    lastTrafficSpokenRef.current = 'unavailable';
    speedSamplesRef.current = [];
    maxSpeedRef.current = 0;

    const firstStepIdx = activeRoute.steps.length > 1 ? 1 : 0;
    const firstStep = activeRoute.steps[firstStepIdx];
    if (firstStep) {
      const coords = activeRoute.geometry.coordinates;
      const firstStepVertex = stepRouteIndices[firstStepIdx] ?? (coords.length - 1);
      const startProj =
        gps.lat != null && gps.lon != null && coords.length >= 2
          ? distanceToLineStringMeters(gps.lat, gps.lon, coords, 0)
          : null;
      const projectedLegDist =
        startProj && startProj.distance <= 50 && firstStepVertex > startProj.segmentIndex
          ? distanceAlongRouteFromProjection(coords, startProj.segmentIndex, startProj.t, firstStepVertex)
          : 0;
      const firstDist =
        projectedLegDist > 0 ? projectedLegDist : (activeRoute.steps[0]?.distance ?? firstStep.distance ?? 0);

      // Mark initial straight/prepare tier as already announced so live GPS tick never double-speaks start prompt
      const initThresholds = getAdaptiveThresholds(gps.speedKmh, settings.voice.distanceAdaptive);
      if (firstDist > 650) {
        announcedKeysRef.current.add(`step:${firstStepIdx}:straight`);
      } else if (firstDist <= initThresholds.prepare && firstDist > initThresholds.now) {
        announcedKeysRef.current.add(`step:${firstStepIdx}:prepare`);
      }

      // Compute initial compass travel bearing from first meaningful route segment (>= 15m)
      let startBearing: number | null = gps.heading != null && Number.isFinite(gps.heading) ? gps.heading : null;
      if (coords.length >= 2) {
        const [lon0, lat0] = coords[0];
        let acc = 0;
        for (let i = 1; i < coords.length; i++) {
          acc += haversineMeters(coords[i - 1][1], coords[i - 1][0], coords[i][1], coords[i][0]);
          if (acc >= 15 || i === coords.length - 1) {
            startBearing = calculateBearing(lat0, lon0, coords[i][1], coords[i][0]);
            break;
          }
        }
      }

      voiceEngine.speak(
        buildStartNavigationAnnouncement(
          startBearing,
          firstDist,
          firstStep,
          settings.voice.language,
          coords,
          activePhoneHeading,
          firstStepVertex,
        ),
        settings.voice,
        4,
        getStepCueKey(firstStep, coords, firstStepVertex),
        // Composite start-of-nav sentence must never be replaced by a premature "turn now" clip
        false,
      );
    }
    setAlongRouteSearchOpen(false);
    setRecenterSignal((c) => c + 1);
  };

  const handleSelectRoute = useCallback(
    (id: string) => {
      setSelectedRouteId(id);
      const found = routes.find((r) => r.id === id);
      if (found) {
        setCurrentStepIdx(0);
        setRouteProgressIdx(0);
        setDistanceToTurn(null);
        setRemainingDistance(found.distance);
        setRemainingDuration(found.duration);
        setTrafficOverallLevel(found.trafficLevel);
        announcedKeysRef.current.clear();
        announcedLightsRef.current.clear();
        announcedCurvesRef.current.clear();
        approachedLightsRef.current.clear();
        passedLightsRef.current.clear();
        lastNavPosRef.current = null;
      }
    },
    [routes],
  );

  const handleStopNavigation = () => {
    clearAutoEndTimer();
    setIsNavigating(false);
    setFollowGps(false);
    setOffRoutePrompt(false);
    setAlongRouteSearchOpen(false);
    setApproachingSignalDist(null);
    voiceEngine.stop();
    if (activeRoute) setFitRouteSignal((c) => c + 1);
  };

  const handleSelectAlongRouteStop = (place: AlongRoutePlace) => {
    clearAutoEndTimer();
    voiceEngine.unlock();
    setAlongRouteSearchOpen(false);
    setDestination(place);
    setSearchQuery(place.name);
    setArrivedBanner(false);
    setArrivedSide(null);
    setRecentPlaces(pushRecentPlace(place));
    const origin = gps.lat != null && gps.lon != null ? {lat: gps.lat, lon: gps.lon} : effectiveOrigin;
    if (origin) {
      setIsNavigating(true);
      setFollowGps(true);
      announcedKeysRef.current.clear();
      announcedLightsRef.current.clear();
      announcedCurvesRef.current.clear();
      approachedLightsRef.current.clear();
      passedLightsRef.current.clear();
      calculateRoute(origin, place, false, gps.heading);
      const phrase =
        settings.voice.language === 'en'
          ? `Rerouting to ${place.name}.`
          : `Laluan ditukar ke ${place.name}.`;
      voiceEngine.speak(phrase, settings.voice, 4, 'reroute');
    }
  };

  const handleOpenStreetView = (target?: {lat: number; lon: number; title: string; subtitle?: string} | null) => {
    if (target) {
      setStreetViewTarget(target);
      return;
    }
    if (destination) {
      setStreetViewTarget({
        lat: destination.lat,
        lon: destination.lon,
        title: destination.name,
        subtitle: destination.displayName,
      });
      return;
    }
    if (effectiveOrigin) {
      setStreetViewTarget({
        lat: effectiveOrigin.lat,
        lon: effectiveOrigin.lon,
        title: settings.language === 'en' ? 'Current Location' : 'Lokasi Semasa',
        subtitle: `${effectiveOrigin.lat.toFixed(5)}, ${effectiveOrigin.lon.toFixed(5)}`,
      });
    }
  };

  const handleClearDestination = () => {
    clearAutoEndTimer();
    handleStopNavigation();
    lastRouteKeyRef.current = '';
    setRouteProgressIdx(0);
    setWrongTurnNotice(false);
    setEtaUsingSpeed(null);
    setDestination(null);
    setDestinationHours(null);
    setRoutes([]);
    setSelectedRouteId(null);
    setRouteError(null);
    setSearchQuery('');
    setTrafficSegments([]);
    setArrivedBanner(false);
    setArrivedSide(null);
    announcedCurvesRef.current.clear();
    approachedLightsRef.current.clear();
    passedLightsRef.current.clear();
  };

  const handleToggleFavorite = () => {
    if (!destination) return;
    const exists = favorites.some((f) => f.id === destination.id);
    const next = exists ? favorites.filter((f) => f.id !== destination.id) : [destination, ...favorites];
    setFavorites(next);
    saveFavorites(next);
  };

  const getDefaultTagLabel = useCallback(
    (category: PlaceTagCategory) => {
      switch (category) {
        case 'home':
          return s.tagHome;
        case 'work':
          return s.tagWork;
        case 'school':
          return s.tagSchool;
        case 'shop':
          return s.tagShop;
        default:
          return '';
      }
    },
    [s.tagHome, s.tagSchool, s.tagShop, s.tagWork],
  );

  const openTagModal = (category: PlaceTagCategory, placeToTag?: PlaceResult | null) => {
    const existingTag = placeToTag
      ? taggedPlaces.find((tp) => tp.id === placeToTag.id || Math.hypot(tp.lat - placeToTag.lat, tp.lon - placeToTag.lon) < 0.0004)
      : null;
    const chosenCat = existingTag?.tagCategory || category;
    setTagDraftCategory(chosenCat);
    setTagDraftLabel(existingTag?.tagLabel || getDefaultTagLabel(chosenCat));
    setTagTargetPlace(placeToTag ?? destination ?? null);
    setTagModalOpen(true);
  };

  const handleSaveTag = () => {
    const target =
      tagTargetPlace ||
      (effectiveOrigin
        ? {
            id: `gps-${effectiveOrigin.lat.toFixed(5)},${effectiveOrigin.lon.toFixed(5)}`,
            name: `${effectiveOrigin.lat.toFixed(5)}, ${effectiveOrigin.lon.toFixed(5)}`,
            displayName: settings.language === 'en' ? 'Current GPS Location' : 'Lokasi GPS Semasa',
            lat: effectiveOrigin.lat,
            lon: effectiveOrigin.lon,
          }
        : null);
    if (!target) return;
    const label = (tagDraftLabel.trim() || getDefaultTagLabel(tagDraftCategory) || target.name).slice(0, 40);
    const entry: TaggedPlace = {
      ...target,
      tagCategory: tagDraftCategory,
      tagLabel: label,
      taggedAt: Date.now(),
    };
    setTaggedPlaces((prev) => upsertTaggedPlace(prev, entry));
    setTagModalOpen(false);
  };

  const handleUseCurrentGpsForTag = async () => {
    if (!effectiveOrigin) return;
    const rev = await reverseGeocode(effectiveOrigin.lat, effectiveOrigin.lon, settings.language);
    setTagTargetPlace(rev);
  };

  const handleNavigateTaggedPlace = (tp: TaggedPlace) => {
    clearAutoEndTimer();
    voiceEngine.unlock();
    if (deviceCompass.needsPermission) {
      void deviceCompass.requestPermission();
    }
    setDestination(tp);
    setSearchOpen(false);
    setSearchQuery(tp.tagLabel);
    setIsNavigating(false);
    setArrivedBanner(false);
    setArrivedSide(null);
    setRecentPlaces(pushRecentPlace(tp));
    if (effectiveOrigin) {
      calculateRoute(effectiveOrigin, tp, false, activePhoneHeading);
    }
  };

  const handleRemoveTag = (idOrCategory: string) => {
    setTaggedPlaces((prev) => removeTaggedPlace(prev, idOrCategory));
  };

  const handleSaveOfflineRoute = () => {
    if (!activeRoute || !destination || !effectiveOrigin) return;
    const item: SavedOfflineRoute = {
      id: `${destination.id}-${Date.now()}`,
      savedAt: new Date().toISOString(),
      destination,
      origin: effectiveOrigin,
      route: activeRoute,
      trafficLights,
    };
    const next = [item, ...savedRoutes.filter((r) => r.destination.id !== destination.id)];
    setSavedRoutes(next);
    saveOfflineRoutes(next);
  };

  const handleLoadOfflineRoute = (saved: SavedOfflineRoute) => {
    setDestination(saved.destination);
    setManualOrigin(gps.lat == null ? saved.origin : null);
    setRoutes([saved.route]);
    setSelectedRouteId(saved.route.id);
    setTrafficLights(saved.trafficLights || []);
    setSearchQuery(saved.destination.name);
    setFitRouteSignal((c) => c + 1);
  };

  const handleDeleteOfflineRoute = (id: string) => {
    const next = savedRoutes.filter((r) => r.id !== id);
    setSavedRoutes(next);
    saveOfflineRoutes(next);
  };

  const handleToggleCompassMode = () => {
    const nextMode = settings.compassMode === 'heading-up' ? 'north-up' : 'heading-up';
    setSettings((prev) => ({...prev, compassMode: nextMode}));
    if (nextMode === 'north-up') setResetNorthSignal((c) => c + 1);
  };

  const openDrawer = (tab: DrawerTab) => {
    setDrawerTab(tab);
    setDrawerOpen(true);
  };

  const currentDisplayStepIdx = activeRoute
    ? Math.min(currentStepIdx + 1, activeRoute.steps.length - 1)
    : 0;
  const followingDisplayStepIdx =
    activeRoute && currentStepIdx + 2 < activeRoute.steps.length ? currentStepIdx + 2 : -1;
  const currentStep = activeRoute
    ? activeRoute.steps[currentDisplayStepIdx] || activeRoute.steps[0]
    : null;
  const currentStepVertexIdx = activeRoute ? stepRouteIndices[currentDisplayStepIdx] : undefined;
  const followingStep =
    activeRoute && followingDisplayStepIdx >= 0 ? activeRoute.steps[followingDisplayStepIdx] : null;
  const followingStepVertexIdx =
    activeRoute && followingDisplayStepIdx >= 0 ? stepRouteIndices[followingDisplayStepIdx] : undefined;
  const upcomingCoords = useMemo(
    () => (activeRoute ? activeRoute.geometry.coordinates.slice(routeProgressIdx) : []),
    [activeRoute, routeProgressIdx],
  );
  const destinationHoursBadge = useMemo(
    () => formatOpeningHoursBadge(destinationHours, settings.language),
    [destinationHours, settings.language],
  );
  const activeTurnInstruction = currentStep
    ? buildStepInstruction(currentStep, settings.language, activeRoute?.geometry.coordinates, currentStepVertexIdx)
    : '';
  const activeTurnModifier = currentStep
    ? currentStep.type === 'arrive'
      ? 'arrive'
      : resolveTrueStepModifier(currentStep, activeRoute?.geometry.coordinates, currentStepVertexIdx)
    : 'straight';

  const pip = useFloatingPip({
    isNavigating,
    turnText: activeTurnInstruction,
    distanceToTurnText: currentStep
      ? formatDistance(distanceToTurn ?? currentStep.distance, settings.language)
      : '--',
    etaClockText: activeRoute
      ? formatEtaTime(remainingDuration ?? activeRoute.duration, settings.language)
      : '--',
    remainingDistText: activeRoute
      ? formatDistance(remainingDistance ?? activeRoute.distance, settings.language)
      : '--',
    remainingDurText: activeRoute
      ? formatDuration(remainingDuration ?? activeRoute.duration, settings.language)
      : '--',
    speedKmh: gps.speedKmh,
    modifier: activeTurnModifier,
    language: settings.language,
  });

  return (
    <div className="relative h-dvh w-screen overflow-hidden bg-[#09090D] text-[#F8FAFC]">
      {/* Google Cloud Billing Required Banner (for embedded 360° Street View) */}
      {billingRequired && !billingDismissed && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm flex items-center justify-center gap-3">
          <span>
            {settings.language === 'en' ? (
              <>
                Embedded 360° Street View requires Billing enabled on your Google Cloud project (
                <a
                  href="https://console.cloud.google.com/project/_/billing/enable"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline font-semibold text-amber-950 hover:text-amber-800"
                >
                  enable Billing
                </a>
                ). Navigation, GPS, voice, and along-route search continue to work normally.
              </>
            ) : (
              <>
                Paparan 360° Street View terbenam memerlukan Billing diaktifkan pada projek Google Cloud (
                <a
                  href="https://console.cloud.google.com/project/_/billing/enable"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline font-semibold text-amber-950 hover:text-amber-800"
                >
                  aktifkan Billing
                </a>
                ). Navigasi, GPS, suara dan carian sepanjang laluan tetap berfungsi seperti biasa.
              </>
            )}
          </span>
          <button
            type="button"
            onClick={() => setBillingDismissed(true)}
            aria-label={s.close}
            className="p-1 rounded hover:bg-amber-200/70 text-amber-900 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Mandatory Demo Key Quota Banner (dismissible, top-level z-50) */}
      {quotaExceeded && !quotaDismissed && !billingRequired && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm flex items-center justify-center gap-3">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
          <button
            type="button"
            onClick={() => setQuotaDismissed(true)}
            aria-label={s.close}
            className="p-1 rounded hover:bg-amber-200/70 text-amber-900 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Primary Full-Viewport Interactive Map */}
      <div className="absolute inset-0">
        <MapCanvas
          mapMode={settings.mapMode}
          darkMapBase={settings.darkMapBase}
          compassMode={settings.compassMode}
          isNavigating={isNavigating}
          followGps={followGps}
          gps={effectiveGps}
          manualOrigin={manualOrigin}
          destination={destination}
          routes={routes}
          selectedRouteId={selectedRouteId}
          routeProgressIdx={routeProgressIdx}
          trafficSegments={trafficSegments}
          showTrafficLayer={settings.showTrafficLayer}
          showTrafficLights={settings.showTrafficLights}
          trafficLights={trafficLights}
          onMapTap={handleMapTap}
          onSelectRoute={handleSelectRoute}
          onUserPan={() => setFollowGps(false)}
          onBearingChange={setBearing}
          recenterSignal={recenterSignal}
          fitRouteSignal={fitRouteSignal}
          zoomSignal={zoomSignal}
          resetNorthSignal={resetNorthSignal}
        />
      </div>

      {/* Top Overlay Zone: Brand + Search OR Active Turn-by-Turn Banner */}
      <div className="pointer-events-none fixed top-0 left-0 right-0 z-30 px-3 sm:px-4 pt-safe">
        <div className="pointer-events-auto flex flex-col gap-2">
          {isNavigating ? (
            <TurnBanner
              step={currentStep}
              nextStep={followingStep}
              stepVertexIdx={currentStepVertexIdx}
              nextStepVertexIdx={followingStepVertexIdx}
              routeCoords={activeRoute?.geometry.coordinates}
              distanceToTurn={distanceToTurn}
              approachingSignalDistance={approachingSignalDist}
              language={settings.language}
              onStop={handleStopNavigation}
              onOpenAlongRouteSearch={() => setAlongRouteSearchOpen((v) => !v)}
              onTogglePip={pip.togglePip}
              pipActive={pip.active}
              pipSupported={pip.supported}
              onOpenStreetView={() => handleOpenStreetView()}
            />
          ) : (
            <header className="w-full max-w-4xl mx-auto flex flex-wrap sm:flex-nowrap items-center gap-2 sm:gap-3 rounded-2xl bg-[#12101A]/90 border border-[#2E2547] backdrop-blur-xl px-3 py-2 shadow-2xl shadow-black/50">
              <div className="flex items-center gap-2 shrink-0 pr-1">
                <img
                  src="/icon.svg"
                  alt=""
                  className="w-7 h-7 rounded-lg shrink-0"
                />
                <span className="font-[var(--font-display)] text-sm sm:text-base font-bold tracking-tight text-white whitespace-nowrap">
                  {s.brand}
                </span>
              </div>

              {/* Search box */}
              <div className="relative flex-1 min-w-[160px]">
                <Search className="w-4 h-4 text-purple-300 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onFocus={() => setSearchOpen(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setSearchOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && searchResults.length > 0) {
                      e.preventDefault();
                      handleSelectPlace(searchResults[0]);
                    }
                  }}
                  placeholder={s.searchPlaceholder}
                  aria-label={s.searchPlaceholder}
                  className="w-full min-h-[44px] rounded-xl bg-[#09090D]/90 border border-[#2A233A] focus:border-purple-400 pl-9 pr-9 text-sm text-white placeholder:text-slate-400 outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setSearchResults([]);
                      searchInputRef.current?.focus();
                    }}
                    aria-label={s.close}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-400 hover:text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}

                {/* Search Results / Recent Dropdown */}
                {searchOpen && (searchLoading || searchResults.length > 0 || searchQuery.trim().length >= 2 || recentPlaces.length > 0) && (
                  <div className="absolute left-0 right-0 top-[calc(100%+8px)] max-h-[55dvh] overflow-y-auto rounded-2xl bg-[#12101A]/98 border border-[#2E2547] backdrop-blur-xl shadow-2xl shadow-black/80 divide-y divide-[#2A233A] z-50">
                    {searchLoading && (
                      <div className="flex items-center gap-2 px-4 py-2 text-xs text-purple-300 bg-[#09090D]/55">
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>{s.searching}</span>
                      </div>
                    )}
                    {!searchLoading && searchQuery.trim().length >= 2 && searchResults.length === 0 && (
                      <div className="px-4 py-3 text-sm text-slate-400">{s.noResults}</div>
                    )}
                    {searchQuery.trim().length >= 2 &&
                      searchResults.map((place) => (
                        <button
                          key={place.id}
                          type="button"
                          onClick={() => handleSelectPlace(place)}
                          className={`w-full text-left px-3 py-2.5 min-h-[56px] hover:bg-purple-600/18 flex items-center gap-3 transition-opacity ${
                            searchLoading ? 'opacity-70' : 'opacity-100'
                          }`}
                        >
                          <PlaceThumbnail
                            place={place}
                            language={settings.language}
                            fetchLive={false}
                            className="w-12 h-9 rounded-lg"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-baseline gap-2 min-w-0">
                              <span className="text-sm font-medium text-white truncate">{place.name}</span>
                              <span className="text-[10px] text-purple-300/90 shrink-0">
                                {getPlaceCategoryLabel(place, settings.language)}
                              </span>
                            </div>
                            <div className="text-xs text-slate-400 line-clamp-1">{place.displayName}</div>
                          </div>
                        </button>
                      ))}
                    {searchQuery.trim().length < 2 && recentPlaces.length > 0 && (
                      <>
                        <div className="px-4 py-2 text-[11px] font-medium text-purple-300 bg-[#09090D]/60">
                          {s.recentPlaces}
                        </div>
                        {recentPlaces.map((place) => (
                          <button
                            key={place.id}
                            type="button"
                            onClick={() => handleSelectPlace(place)}
                            className="w-full text-left px-3 py-2.5 min-h-[54px] hover:bg-purple-600/18 flex items-center gap-3 transition-colors"
                          >
                            <PlaceThumbnail
                              place={place}
                              language={settings.language}
                              fetchLive={false}
                              className="w-12 h-9 rounded-lg"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="text-sm font-medium text-slate-100 truncate">{place.name}</div>
                              <div className="text-xs text-slate-400 line-clamp-1">{place.displayName}</div>
                            </div>
                          </button>
                        ))}
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => setSearchOpen(false)}
                      className="w-full py-2.5 text-xs font-medium text-slate-400 hover:text-white bg-[#09090D]/40"
                    >
                      {s.close}
                    </button>
                  </div>
                )}
              </div>

              {/* Action buttons */}
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => openDrawer('layers')}
                  aria-label={s.layersTitle}
                  title={s.layersTitle}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-200 hover:text-white hover:bg-purple-600/25 transition-colors"
                >
                  <Layers className="w-5 h-5" />
                </button>
                <button
                  type="button"
                  onClick={() => openDrawer('voice')}
                  aria-label={s.voiceTitle}
                  title={s.voiceTitle}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-200 hover:text-white hover:bg-purple-600/25 transition-colors"
                >
                  {settings.voice.enabled ? <Volume2 className="w-5 h-5 text-purple-300" /> : <VolumeX className="w-5 h-5 text-slate-400" />}
                </button>
                <button
                  type="button"
                  onClick={() => openDrawer('offline')}
                  aria-label={s.settingsTitle}
                  title={s.settingsTitle}
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-200 hover:text-white hover:bg-purple-600/25 transition-colors"
                >
                  <Settings className="w-5 h-5" />
                </button>
              </div>
            </header>
          )}

          {/* One-Tap Place Tags Bar (Rumah, Tempat Kerja & Custom Saved Tags) */}
          {!isNavigating && (
            <div className="max-w-4xl mx-auto w-full flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
              <button
                type="button"
                onClick={() => (homeTag ? handleNavigateTaggedPlace(homeTag) : openTagModal('home', destination))}
                title={homeTag ? homeTag.name : s.unsetTagHint}
                className={`shrink-0 min-h-[38px] px-3 rounded-xl border text-xs font-medium backdrop-blur-md flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                  homeTag
                    ? 'bg-purple-600/90 border-purple-400/80 text-white hover:bg-purple-500 shadow-md shadow-purple-950/40'
                    : 'bg-[#12101A]/88 border-[#2E2547] border-dashed text-slate-300 hover:border-purple-400 hover:text-white'
                }`}
              >
                <Home className="w-3.5 h-3.5 shrink-0" />
                <span>{homeTag ? homeTag.tagLabel : s.tagHome}</span>
              </button>

              <button
                type="button"
                onClick={() => (workTag ? handleNavigateTaggedPlace(workTag) : openTagModal('work', destination))}
                title={workTag ? workTag.name : s.unsetTagHint}
                className={`shrink-0 min-h-[38px] px-3 rounded-xl border text-xs font-medium backdrop-blur-md flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                  workTag
                    ? 'bg-purple-600/90 border-purple-400/80 text-white hover:bg-purple-500 shadow-md shadow-purple-950/40'
                    : 'bg-[#12101A]/88 border-[#2E2547] border-dashed text-slate-300 hover:border-purple-400 hover:text-white'
                }`}
              >
                <Briefcase className="w-3.5 h-3.5 shrink-0" />
                <span>{workTag ? workTag.tagLabel : s.tagWork}</span>
              </button>

              {extraTags.map((tp) => {
                const TagIcon =
                  tp.tagCategory === 'school'
                    ? GraduationCap
                    : tp.tagCategory === 'shop'
                      ? Store
                      : Tag;
                return (
                  <button
                    key={`${tp.tagCategory}-${tp.id}`}
                    type="button"
                    onClick={() => handleNavigateTaggedPlace(tp)}
                    title={tp.name}
                    className="shrink-0 min-h-[38px] px-3 rounded-xl border bg-[#1C1829]/92 border-purple-500/45 text-purple-100 hover:bg-purple-600/35 hover:border-purple-400 text-xs font-medium backdrop-blur-md flex items-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    <TagIcon className="w-3.5 h-3.5 shrink-0 text-purple-300" />
                    <span className="max-w-[130px] truncate">{tp.tagLabel}</span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => openTagModal('custom', destination)}
                title={s.tagPlaceBtn}
                className="shrink-0 min-h-[38px] px-2.5 rounded-xl border bg-[#12101A]/85 border-[#2E2547] hover:border-purple-400 text-slate-300 hover:text-white text-xs font-medium backdrop-blur-md flex items-center gap-1 transition-colors whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span>{s.tagPlaceBtn}</span>
              </button>
            </div>
          )}

          {/* Traffic status strip & offline indicator */}
          <div className="max-w-4xl mx-auto w-full flex flex-wrap items-center justify-center sm:justify-start gap-2">
            <OfflineIndicator language={settings.language} />
            {!trafficAvailable && (
              <button
                type="button"
                onClick={() => openDrawer('layers')}
                className="text-[11px] font-medium text-amber-200/95 bg-[#12101A]/90 border border-amber-500/40 hover:border-amber-400 backdrop-blur-md px-2.5 py-1 rounded-lg transition-colors"
              >
                {s.trafficDataUnavailable}
              </button>
            )}
            {trafficAvailable && activeRoute && (
              <button
                type="button"
                onClick={() => openDrawer('layers')}
                className="flex items-center gap-2 text-[11px] text-white bg-[#12101A]/90 border border-[#2E2547] hover:border-purple-400 backdrop-blur-md px-2.5 py-1 rounded-lg transition-colors"
              >
                <span
                  className="w-2.5 h-2.5 rounded-sm border border-white/40"
                  style={{backgroundColor: TRAFFIC_COLORS[trafficOverallLevel]}}
                />
                <span>{getTrafficLabel(trafficOverallLevel, settings.language)}</span>
                {trafficSource === 'osrm_speed_profile' && (
                  <span className="text-[10px] text-purple-300/90">· {s.roadFlowProfileLabel}</span>
                )}
                {trafficSource === 'tomtom_live' && trafficUpdatedAt && (
                  <span className="font-mono tabular-nums text-slate-400">
                    {new Date(trafficUpdatedAt).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})}
                  </span>
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Wrong-Turn Auto-Reroute Notice */}
      {wrongTurnNotice && (
        <div className="fixed top-28 left-1/2 -translate-x-1/2 z-40 w-[92vw] max-w-md rounded-2xl bg-purple-950/95 border border-purple-400/70 px-4 py-3 shadow-2xl flex items-center gap-2.5 backdrop-blur-md">
          <RefreshCw className="w-4 h-4 text-purple-300 animate-spin shrink-0" />
          <span className="text-xs sm:text-sm text-purple-100">{s.wrongTurnRerouting}</span>
        </div>
      )}

      {/* Off-Route Prompt Banner */}
      {offRoutePrompt && destination && (
        <div className="fixed top-28 left-1/2 -translate-x-1/2 z-40 w-[92vw] max-w-md rounded-2xl bg-[#1C1829]/95 border border-amber-400/60 p-3.5 shadow-2xl flex items-center justify-between gap-3 backdrop-blur-md">
          <span className="text-xs sm:text-sm text-amber-100">{s.reroutePrompt}</span>
          <button
            type="button"
            onClick={() => {
              if (effectiveOrigin) {
                setOffRoutePrompt(false);
                calculateRoute(effectiveOrigin, destination, false, gps.heading);
              }
            }}
            className="min-h-[40px] px-3 rounded-xl bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white whitespace-nowrap shrink-0 flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{s.rerouteNow}</span>
          </button>
        </div>
      )}

      {/* Arrival Toast */}
      {arrivedBanner && destination && (
        <div className="fixed top-32 left-1/2 -translate-x-1/2 z-40 w-[92vw] max-w-md rounded-2xl bg-purple-950/95 border border-purple-400 p-4 shadow-2xl text-center backdrop-blur-xl">
          <div className="text-base font-bold font-[var(--font-display)] text-white">{s.arrivedTitle}</div>
          {arrivedSide && (
            <div className="text-sm font-medium text-purple-200 mt-1">
              {arrivedSide === 'right'
                ? s.arrivedSideRight
                : arrivedSide === 'left'
                  ? s.arrivedSideLeft
                  : s.arrivedSideAhead}
            </div>
          )}
          <div className="text-xs text-slate-300 mt-0.5 truncate">{destination.name}</div>
          <div className="text-[11px] text-purple-300/90 mt-1.5">
            {settings.language === 'en'
              ? 'Trip complete — closing automatically'
              : 'Perjalanan tamat — ditutup secara automatik'}
          </div>
          <button
            type="button"
            onClick={handleClearDestination}
            className="mt-3 min-h-[42px] px-5 rounded-xl bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white"
          >
            {s.clearDestination}
          </button>
        </div>
      )}

      {/* Floating Right Control Rail (Compass, Recenter, Traffic Lights, Voice, Zoom) */}
      <div className="fixed right-3 sm:right-4 top-1/2 -translate-y-1/2 z-20 flex flex-col items-center gap-2">
        <CompassControl
          bearing={bearing}
          gpsHeading={activePhoneHeading}
          compassMode={settings.compassMode}
          language={settings.language}
          onToggleMode={handleToggleCompassMode}
          needsPermission={deviceCompass.needsPermission}
          onRequestPermission={() => void deviceCompass.requestPermission()}
        />

        <button
          type="button"
          onClick={() => {
            setFollowGps(true);
            setRecenterSignal((c) => c + 1);
            if (gps.source !== 'gps' && typeof navigator !== 'undefined' && 'geolocation' in navigator) {
              navigator.geolocation.getCurrentPosition(
                (pos) => applyRealGpsPosition(pos),
                () => {},
                {enableHighAccuracy: true, timeout: 8000, maximumAge: 0},
              );
            }
          }}
          title={s.recenter}
          aria-label={s.recenter}
          className={`min-h-[48px] min-w-[48px] flex items-center justify-center rounded-2xl border backdrop-blur-md shadow-lg shadow-black/45 transition-colors ${
            followGps
              ? 'bg-purple-600 border-purple-400 text-white'
              : 'bg-[#12101A]/90 border-[#2E2547] text-slate-100 hover:border-purple-400'
          }`}
        >
          <Crosshair className="w-5 h-5" />
        </button>

        <button
          type="button"
          onClick={() => handleOpenStreetView()}
          title="360° Street View"
          aria-label="360° Street View"
          disabled={!destination && !effectiveOrigin}
          className="min-h-[46px] min-w-[46px] flex items-center justify-center rounded-2xl border backdrop-blur-md shadow-lg shadow-black/45 transition-colors bg-[#12101A]/90 border-[#2E2547] text-purple-200 hover:border-purple-400 hover:text-white disabled:opacity-40"
        >
          <Eye className="w-5 h-5" />
        </button>

        <button
          type="button"
          onClick={() => setSettings((p) => ({...p, showTrafficLights: !p.showTrafficLights}))}
          title={s.trafficLightsLabel}
          aria-label={s.trafficLightsLabel}
          className={`min-h-[46px] min-w-[46px] flex items-center justify-center rounded-2xl border backdrop-blur-md shadow-lg shadow-black/45 transition-colors ${
            settings.showTrafficLights
              ? 'bg-[#1C1829]/95 border-purple-400/70 text-amber-300'
              : 'bg-[#12101A]/85 border-[#2E2547] text-slate-400 hover:text-white'
          }`}
        >
          <TrafficCone className="w-5 h-5" />
        </button>

        <button
          type="button"
          onClick={() =>
            setSettings((p) => ({...p, voice: {...p.voice, enabled: !p.voice.enabled}}))
          }
          title={s.voiceEnabled}
          aria-label={s.voiceEnabled}
          className="min-h-[46px] min-w-[46px] hidden sm:flex items-center justify-center rounded-2xl bg-[#12101A]/90 border border-[#2E2547] text-slate-100 hover:border-purple-400 backdrop-blur-md shadow-lg shadow-black/45"
        >
          {settings.voice.enabled ? <Volume2 className="w-5 h-5 text-purple-300" /> : <VolumeX className="w-5 h-5 text-slate-400" />}
        </button>

        <div className="hidden sm:flex flex-col rounded-2xl bg-[#12101A]/90 border border-[#2E2547] backdrop-blur-md overflow-hidden shadow-lg shadow-black/45">
          <button
            type="button"
            onClick={() => setZoomSignal((z) => ({delta: 1, tick: (z?.tick || 0) + 1}))}
            aria-label="Zoom in"
            className="min-h-[44px] min-w-[46px] flex items-center justify-center text-slate-100 hover:bg-purple-600/25 border-b border-[#2A233A]"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setZoomSignal((z) => ({delta: -1, tick: (z?.tick || 0) + 1}))}
            aria-label="Zoom out"
            className="min-h-[44px] min-w-[46px] flex items-center justify-center text-slate-100 hover:bg-purple-600/25"
          >
            <Minus className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Live GPS Speedometer Widget */}
      <div
        className={`fixed left-3 sm:left-4 z-20 transition-all ${
          destination ? 'bottom-[230px] sm:bottom-[210px] md:bottom-8' : 'bottom-10'
        }`}
      >
        <div className="sm:hidden">
          <SpeedometerWidget gps={gps} language={settings.language} compact />
        </div>
        <div className="hidden sm:block">
          <SpeedometerWidget gps={gps} language={settings.language} />
        </div>
      </div>

      {/* Empty state quiet hint (only when no destination selected) */}
      {!destination && !isNavigating && (
        <div className="pointer-events-none fixed bottom-8 left-1/2 -translate-x-1/2 z-10 hidden sm:flex items-center gap-2 rounded-xl bg-[#12101A]/85 border border-[#2E2547] backdrop-blur-md px-3.5 py-2 text-xs text-slate-300 shadow-lg">
          <MapPin className="w-3.5 h-3.5 text-red-400 shrink-0" />
          <span>{s.tapMapHint}</span>
        </div>
      )}

      {/* Bottom Destination & Alternative Routes Panel */}
      {destination && (
        <section className="fixed bottom-0 left-0 right-0 md:left-auto md:right-4 md:bottom-4 z-30 md:w-[440px] pb-safe md:pb-0">
          <div className="rounded-t-3xl md:rounded-3xl bg-[#12101A]/95 border-t md:border border-[#2E2547] backdrop-blur-xl shadow-2xl shadow-black/75 p-4 space-y-3">
            {/* Destination Header with real/fallback category thumbnail */}
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3 min-w-0 flex-1">
                <PlaceThumbnail
                  place={destination}
                  language={settings.language}
                  fetchLive
                  onAttribution={setDestinationPhotoAttribution}
                  className="w-20 h-[60px] rounded-xl shadow-md shadow-black/40"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] font-medium text-purple-300 truncate">
                    {getPlaceCategoryLabel(destination, settings.language)}
                  </div>
                  <h2 className="text-base font-semibold font-[var(--font-display)] text-white truncate leading-tight">
                    {destination.name}
                  </h2>
                  <p className="text-xs text-slate-400 line-clamp-2 leading-snug mt-0.5">
                    {destination.displayName}
                  </p>
                  {destinationHoursBadge && (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <Clock className="w-3 h-3 shrink-0 text-slate-400" />
                      <span
                        className={`font-semibold ${
                          destinationHoursBadge.tone === 'open'
                            ? 'text-emerald-300'
                            : destinationHoursBadge.tone === 'closed'
                              ? 'text-rose-300'
                              : 'text-slate-300'
                        }`}
                      >
                        {destinationHoursBadge.statusText}
                      </span>
                      {destinationHoursBadge.detailText && (
                        <span className="text-slate-300/90">
                          · {destinationHoursBadge.detailText}
                        </span>
                      )}
                    </div>
                  )}
                  {destinationPhotoAttribution && (
                    <div className="text-[10px] text-slate-500 truncate mt-0.5">
                      {destinationPhotoAttribution}
                    </div>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => handleOpenStreetView({lat: destination.lat, lon: destination.lon, title: destination.name, subtitle: destination.displayName})}
                  aria-label="360° Street View"
                  title="360° Street View"
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-purple-600/25 text-purple-300"
                >
                  <Eye className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => openTagModal(activeDestinationTag?.tagCategory || 'home', destination)}
                  aria-label={s.tagPlaceBtn}
                  title={s.tagPlaceBtn}
                  className={`min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl transition-colors ${
                    activeDestinationTag
                      ? 'bg-purple-600/30 text-purple-200 hover:bg-purple-600/45'
                      : 'hover:bg-white/10 text-slate-300'
                  }`}
                >
                  <Tag className={`w-4 h-4 ${activeDestinationTag ? 'text-purple-300 fill-purple-400/30' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={handleToggleFavorite}
                  aria-label={s.addFavorite}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-white/10 text-slate-300"
                >
                  <Bookmark className={`w-4 h-4 ${isFavorite ? 'fill-purple-400 text-purple-400' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={handleClearDestination}
                  aria-label={s.clearDestination}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-white/10 text-slate-300"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Active navigation metrics OR Route chooser */}
            {isNavigating && activeRoute ? (
              <div className="flex items-center justify-between gap-3 pt-2 border-t border-[#2A233A]">
                <div className="flex items-center gap-4 min-w-0">
                  <div>
                    <div className="font-mono tabular-nums text-xl font-semibold text-white leading-none">
                      {formatDuration(remainingDuration ?? activeRoute.duration, settings.language)}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1">
                      {etaUsingSpeed != null ? `${s.etaBySpeed}: ${etaUsingSpeed} ${s.unitKmh}` : s.etaByRoad}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono tabular-nums text-lg font-medium text-purple-300 leading-none">
                      {formatDistance(remainingDistance ?? activeRoute.distance, settings.language)}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1">{s.distance}</div>
                  </div>
                  <div>
                    <div className="font-mono tabular-nums text-base sm:text-lg font-medium text-amber-200 leading-none whitespace-nowrap">
                      {formatEtaTime(remainingDuration ?? activeRoute.duration, settings.language)}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1">{s.arriving}</div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {pip.supported && (
                    <button
                      type="button"
                      onClick={() => void pip.togglePip()}
                      title={settings.language === 'en' ? 'Floating mini window' : 'Tetingkap terapung kecil'}
                      aria-label={settings.language === 'en' ? 'Floating mini window' : 'Tetingkap terapung kecil'}
                      className={`min-h-[48px] min-w-[44px] rounded-xl border flex items-center justify-center transition-colors ${
                        pip.active
                          ? 'bg-purple-600 border-purple-400 text-white'
                          : 'bg-[#1C1829] border-[#2E2547] text-purple-200 hover:border-purple-400'
                      }`}
                    >
                      <PictureInPicture2 className="w-4 h-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleStopNavigation}
                    className="min-h-[48px] px-4 rounded-xl bg-red-600 hover:bg-red-500 text-xs font-bold text-white flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Square className="w-3.5 h-3.5 fill-current" />
                    <span>{s.stopNavigation}</span>
                  </button>
                </div>
              </div>
            ) : (
              <>
                {!effectiveOrigin && (
                  <div className="rounded-xl bg-[#09090D]/80 border border-[#2A233A] p-3 text-xs text-slate-300 space-y-2">
                    <p>{pickingOrigin ? (settings.language === 'en' ? 'Tap anywhere on the map to set your starting point.' : 'Ketik mana-mana lokasi pada peta untuk menetapkan titik mula.') : s.needGpsForRoute}</p>
                    <button
                      type="button"
                      onClick={() => setPickingOrigin((v) => !v)}
                      className={`min-h-[40px] px-3 rounded-lg border font-medium transition-colors ${
                        pickingOrigin
                          ? 'bg-cyan-600/25 border-cyan-400 text-cyan-100'
                          : 'bg-[#1C1829] border-purple-500/40 text-purple-200 hover:border-purple-400'
                      }`}
                    >
                      {pickingOrigin ? s.close : s.previewFromKL}
                    </button>
                  </div>
                )}

                {manualOrigin && gps.lat == null && (
                  <div className="flex items-center justify-between gap-2 text-[11px] text-cyan-300">
                    <span>{s.originSetLabel}</span>
                    <button
                      type="button"
                      onClick={() => setManualOrigin(null)}
                      className="underline hover:text-white"
                    >
                      {s.clearManualOrigin}
                    </button>
                  </div>
                )}

                {routeLoading && (
                  <div className="flex items-center gap-2 py-2 text-sm text-purple-300">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{s.calculatingRoute}</span>
                  </div>
                )}

                {routeError && (
                  <p className="text-xs text-red-300 py-1">{routeError}</p>
                )}

                {!routeLoading && routes.length > 0 && (
                  <div className="flex gap-2 overflow-x-auto pb-1 -mx-1 px-1">
                    {routes.map((rt) => {
                      const active = rt.id === (activeRoute?.id || '');
                      return (
                        <button
                          key={rt.id}
                          type="button"
                          onClick={() => handleSelectRoute(rt.id)}
                          className={`text-left shrink-0 min-w-[165px] max-w-[210px] rounded-2xl p-2.5 border transition-colors ${
                            active
                              ? 'bg-purple-600/22 border-purple-400 text-white'
                              : 'bg-[#09090D]/75 border-[#2A233A] text-slate-300 hover:border-purple-500/40'
                          }`}
                        >
                          <div className="text-[11px] font-medium text-purple-300 truncate">
                            {rt.tags.map((t) => getRouteTagLabel(t, settings.language)).join(' · ')}
                          </div>
                          <div className="mt-1 flex items-baseline gap-2">
                            <span className="font-mono tabular-nums text-base font-semibold text-white">
                              {formatDuration(rt.duration, settings.language)}
                            </span>
                            <span className="font-mono tabular-nums text-xs text-slate-400">
                              {formatDistance(rt.distance, settings.language)}
                            </span>
                          </div>
                          <div className="mt-1 text-[10px] text-slate-400 flex items-center gap-1.5 flex-wrap">
                            <span className="text-amber-200/95 font-medium whitespace-nowrap">
                              {formatEtaTime(rt.duration, settings.language)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>
                              {rt.tollInfoAvailable
                                ? rt.hasToll
                                  ? s.tollYes
                                  : s.tollNo
                                : rt.hasToll
                                  ? s.tollYes
                                  : s.tollUnknown}
                            </span>
                            {rt.trafficAvailable && rt.trafficDelay != null && rt.trafficDelay > 30 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-amber-300">
                                  +{formatDuration(rt.trafficDelay, settings.language)}
                                </span>
                              </>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}

                {activeRoute && (
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={handleStartNavigation}
                      className="flex-1 min-h-[48px] rounded-xl bg-purple-600 hover:bg-purple-500 active:scale-[0.99] text-sm font-bold text-white flex items-center justify-center gap-2 shadow-lg shadow-purple-900/50 transition-all"
                    >
                      <Navigation className="w-4 h-4 fill-current" />
                      <span>{s.startNavigation}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openDrawer('routes')}
                      className="min-h-[48px] px-3.5 rounded-xl bg-[#1C1829] border border-[#2E2547] hover:border-purple-400 text-xs font-medium text-purple-200 whitespace-nowrap"
                    >
                      {s.stepsList}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      )}

      {/* Place Tagging Modal (Rumah / Tempat Kerja / Sekolah / Kedai / Tersuai) */}
      {tagModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setTagModalOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={s.tagModalTitle}
            className="w-full max-w-md rounded-3xl bg-[#12101A] border border-[#2E2547] shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Tag className="w-4 h-4 text-purple-400" />
                <h2 className="text-base font-semibold font-[var(--font-display)] text-white">{s.tagModalTitle}</h2>
              </div>
              <button
                type="button"
                onClick={() => setTagModalOpen(false)}
                aria-label={s.close}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-400 hover:text-white hover:bg-white/10"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Target location preview */}
            <div className="rounded-xl bg-[#09090D]/80 border border-[#2A233A] p-3 space-y-2">
              {tagTargetPlace ? (
                <div>
                  <div className="text-sm font-medium text-white truncate">{tagTargetPlace.name}</div>
                  <div className="text-[11px] text-slate-400 line-clamp-2">{tagTargetPlace.displayName}</div>
                </div>
              ) : (
                <div className="text-xs text-slate-400">
                  {settings.language === 'en'
                    ? 'Tap the map or search a place first, or use your current GPS location below.'
                    : 'Ketik peta atau cari tempat dahulu, atau guna lokasi GPS semasa di bawah.'}
                </div>
              )}
              {effectiveOrigin && (
                <button
                  type="button"
                  onClick={handleUseCurrentGpsForTag}
                  className="min-h-[36px] px-3 rounded-lg bg-[#1C1829] border border-purple-500/40 hover:border-purple-400 text-xs font-medium text-purple-200 flex items-center gap-1.5"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                  <span>{s.tagUseCurrentGps}</span>
                </button>
              )}
            </div>

            {/* Tag Category Buttons */}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {(
                [
                  {id: 'home' as PlaceTagCategory, label: s.tagHome, Icon: Home},
                  {id: 'work' as PlaceTagCategory, label: s.tagWork, Icon: Briefcase},
                  {id: 'school' as PlaceTagCategory, label: s.tagSchool, Icon: GraduationCap},
                  {id: 'shop' as PlaceTagCategory, label: s.tagShop, Icon: Store},
                  {id: 'custom' as PlaceTagCategory, label: s.tagCustom, Icon: Tag},
                ]
              ).map(({id, label, Icon}) => {
                const active = tagDraftCategory === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setTagDraftCategory(id);
                      if (id !== 'custom') setTagDraftLabel(getDefaultTagLabel(id));
                      else setTagDraftLabel('');
                    }}
                    className={`min-h-[44px] px-3 rounded-xl border text-xs font-medium flex items-center gap-2 transition-colors ${
                      active
                        ? 'bg-purple-600 border-purple-400 text-white'
                        : 'bg-[#09090D]/70 border-[#2A233A] text-slate-300 hover:border-purple-500/50'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{label}</span>
                  </button>
                );
              })}
            </div>

            {/* Custom Label Input */}
            <input
              type="text"
              value={tagDraftLabel}
              onChange={(e) => setTagDraftLabel(e.target.value)}
              placeholder={s.customTagPlaceholder}
              maxLength={40}
              className="w-full min-h-[44px] rounded-xl bg-[#09090D]/90 border border-[#2A233A] focus:border-purple-400 px-3 text-sm text-white placeholder:text-slate-500 outline-none"
            />

            <div className="flex items-center gap-2 pt-1">
              {tagTargetPlace && activeDestinationTag && activeDestinationTag.id === tagTargetPlace.id && (
                <button
                  type="button"
                  onClick={() => {
                    handleRemoveTag(activeDestinationTag.id);
                    setTagModalOpen(false);
                  }}
                  className="min-h-[46px] px-4 rounded-xl bg-red-600/20 border border-red-500/40 hover:bg-red-600/35 text-xs font-semibold text-red-200"
                >
                  {s.removeTagBtn}
                </button>
              )}
              <button
                type="button"
                disabled={!tagTargetPlace && !effectiveOrigin}
                onClick={handleSaveTag}
                className="flex-1 min-h-[46px] rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-45 text-sm font-semibold text-white"
              >
                {s.saveTagBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Comprehensive Settings / Layers / Voice / Offline Drawer */}
      <SettingsDrawer
        open={drawerOpen}
        initialTab={drawerTab}
        settings={settings}
        capabilities={capabilities}
        activeRoute={activeRoute}
        trafficUpdatedAt={trafficUpdatedAt}
        trafficAvailable={trafficAvailable}
        trafficOverallLevel={trafficOverallLevel}
        savedRoutes={savedRoutes}
        favorites={favorites}
        recentPlaces={recentPlaces}
        taggedPlaces={taggedPlaces}
        onClose={() => setDrawerOpen(false)}
        onUpdateSettings={(patch) => setSettings((prev) => ({...prev, ...patch}))}
        onUpdateVoice={(patch) => setSettings((prev) => ({...prev, voice: {...prev.voice, ...patch}}))}
        onRefreshTraffic={() => refreshLiveTraffic(activeRoute)}
        onSaveCurrentOffline={handleSaveOfflineRoute}
        onLoadOfflineRoute={handleLoadOfflineRoute}
        onDeleteOfflineRoute={handleDeleteOfflineRoute}
        onSelectPlace={handleSelectPlace}
        onRemoveFavorite={(id) => {
          const next = favorites.filter((f) => f.id !== id);
          setFavorites(next);
          saveFavorites(next);
        }}
        onNavigateTaggedPlace={handleNavigateTaggedPlace}
        onRemoveTaggedPlace={handleRemoveTag}
      />

      {/* Search Along Route Overlay (during active navigation) */}
      <AlongRouteSearch
        open={alongRouteSearchOpen && isNavigating}
        upcomingCoords={upcomingCoords}
        language={settings.language}
        onSelectPlace={handleSelectAlongRouteStop}
        onClose={() => setAlongRouteSearchOpen(false)}
      />

      {/* Free, Legal, True-Color 360° & Street View Modal (Panoramax + KartaView + Wikimedia Commons) */}
      {streetViewTarget && (
        <StreetViewModal
          open={Boolean(streetViewTarget)}
          lat={streetViewTarget.lat}
          lon={streetViewTarget.lon}
          title={streetViewTarget.title}
          subtitle={streetViewTarget.subtitle}
          language={settings.language}
          phoneHeadingDeg={activePhoneHeading}
          onClose={() => setStreetViewTarget(null)}
        />
      )}
    </div>
  );
}
