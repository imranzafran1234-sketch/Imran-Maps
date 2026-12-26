import React, {useEffect, useRef} from 'react';
import {
  AttributionControl,
  Map as MapLibreMap,
  Marker,
  ScaleControl,
  setWorkerUrl,
  type GeoJSONSource,
  type MapMouseEvent,
  type TerrainSpecification,
} from 'maplibre-gl';
import rawMaplibreWorker from 'maplibre-gl/dist/maplibre-gl-worker.mjs?raw';
import type {
  CompassMode,
  LiveGpsState,
  MapDisplayMode,
  NavigationRoute,
  PlaceResult,
  TrafficLightNode,
  TrafficSegment,
} from '../types/navigation';
import {calculateBearing, computeRouteBounds, haversineMeters} from '../utils/geo';
import {getMapStyle, getOsmFallbackStyle, TERRARIUM_DEM_SOURCE} from '../utils/mapStyles';

interface MapCanvasProps {
  mapMode: MapDisplayMode;
  darkMapBase: boolean;
  compassMode: CompassMode;
  isNavigating: boolean;
  followGps: boolean;
  gps: LiveGpsState;
  manualOrigin: {lat: number; lon: number} | null;
  destination: PlaceResult | null;
  routes: NavigationRoute[];
  selectedRouteId: string | null;
  routeProgressIdx: number;
  trafficSegments: TrafficSegment[];
  showTrafficLayer: boolean;
  showTrafficLights: boolean;
  trafficLights: TrafficLightNode[];
  onMapTap: (lat: number, lon: number) => void;
  onSelectRoute: (routeId: string) => void;
  onUserPan: () => void;
  onBearingChange: (bearing: number) => void;
  recenterSignal: number;
  fitRouteSignal: number;
  zoomSignal: {delta: number; tick: number} | null;
  resetNorthSignal: number;
}

const DEFAULT_CENTER: [number, number] = [101.6869, 3.139]; // Kuala Lumpur default viewport until real GPS arrives
const DEFAULT_ZOOM = 11.5;

let cachedWorkerBlobUrl: string | null = null;
function ensureMaplibreWorkerUrl(): void {
  if (typeof window === 'undefined' || cachedWorkerBlobUrl) return;
  try {
    // Strip trailing ESM default export & sourcemap comment so the self-contained
    // worker runs cleanly as BOTH a module worker and a classic Worker fallback,
    // completely bypassing Vite .vite/deps paths and proxy/service-worker fetches.
    const classicSafeCode = rawMaplibreWorker
      .replace(/\bexport\s*\{[^}]*\}\s*;?/g, '')
      .replace(/\/\/#\s*sourceMappingURL=.*$/gm, '');
    const blob = new Blob([classicSafeCode], {type: 'text/javascript'});
    cachedWorkerBlobUrl = URL.createObjectURL(blob);
    setWorkerUrl(cachedWorkerBlobUrl);
  } catch (err) {
    console.error('Failed to initialize MapLibre worker blob URL:', err);
  }
}

const SOURCE_IDS = {
  altRoutes: 'imran-alt-routes',
  passedRoute: 'imran-passed-route',
  activeRoute: 'imran-active-route',
  trafficOverlay: 'imran-traffic-overlay',
  trafficLights: 'imran-traffic-lights',
};

function findFirstLabelLayerId(map: MapLibreMap): string | undefined {
  const layers = map.getStyle()?.layers;
  if (!layers) return undefined;
  for (const layer of layers) {
    if (layer.type === 'symbol' && (layer.layout as Record<string, unknown> | undefined)?.['text-field']) {
      return layer.id;
    }
  }
  return undefined;
}

/**
 * Ensures all sea/ocean, lakes, ponds, lagoons, bays, canals, and rivers render
 * in clear, unmistakable blue with crisp coastal edges across both dark and light vector styles.
 */
function enhanceWaterLayers(map: MapLibreMap, darkBase: boolean): void {
  const layers = map.getStyle()?.layers;
  if (!layers) return;

  const waterFillColor = darkBase ? '#1969B8' : '#3B9EE8';
  const waterEdgeColor = darkBase ? '#38BDF8' : '#1D74C6';
  const riverLineColor = darkBase ? '#2589E0' : '#2589E0';
  const waterTextColor = darkBase ? '#7DD3FC' : '#0369A1';

  for (const layer of layers) {
    const id = String(layer.id || '').toLowerCase();
    const srcLayer = String((layer as Record<string, unknown>)['source-layer'] || '').toLowerCase();
    const combined = `${id} ${srcLayer}`;

    if (layer.type === 'fill' && /(water|ocean|sea|lake|pond|river|bay|lagoon|reservoir|basin|marina)/.test(combined)) {
      try {
        map.setPaintProperty(layer.id, 'fill-color', waterFillColor);
        map.setPaintProperty(layer.id, 'fill-outline-color', waterEdgeColor);
        map.setPaintProperty(layer.id, 'fill-opacity', 1);
      } catch {
        // ignore immutable or expression-constrained properties
      }
      continue;
    }

    if (layer.type === 'line' && /(waterway|river|stream|canal|drain|ditch|brook|water)/.test(combined)) {
      try {
        map.setPaintProperty(layer.id, 'line-color', riverLineColor);
        map.setPaintProperty(layer.id, 'line-opacity', 0.95);
      } catch {
        // ignore
      }
      continue;
    }

    if (layer.type === 'symbol' && /(water|ocean|sea|lake|bay|river|marine)/.test(combined)) {
      try {
        map.setPaintProperty(layer.id, 'text-color', waterTextColor);
      } catch {
        // ignore
      }
    }
  }
}

function shortestAngleDelta(fromDeg: number, toDeg: number): number {
  return (((toDeg - fromDeg) + 540) % 360) - 180;
}

function getForwardRouteBearing(
  routes: NavigationRoute[],
  selectedRouteId: string | null,
  progressIdx: number,
): number | null {
  const active = routes.find((r) => r.id === selectedRouteId) || routes[0];
  if (!active || active.geometry.coordinates.length < 2) return null;
  const coords = active.geometry.coordinates;
  const startIdx = Math.max(0, Math.min(progressIdx, coords.length - 2));
  const [startLon, startLat] = coords[startIdx];

  // Look ~30m-80m ahead so tiny curved vertices don't jitter the heading
  for (let i = startIdx + 1; i < coords.length; i++) {
    const [lon, lat] = coords[i];
    if (haversineMeters(startLat, startLon, lat, lon) >= 28 || i === coords.length - 1) {
      const d = haversineMeters(startLat, startLon, lat, lon);
      if (d >= 3) return calculateBearing(startLat, startLon, lat, lon);
    }
  }
  return null;
}

function createDestinationPinElement(): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'imran-dest-pin';
  el.style.width = '40px';
  el.style.height = '48px';
  el.style.cursor = 'pointer';
  el.setAttribute('aria-label', 'Destination Red Pin');
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 40 48');
  svg.setAttribute('width', '40');
  svg.setAttribute('height', '48');
  svg.style.filter = 'drop-shadow(0 6px 12px rgba(239, 68, 68, 0.5))';

  const pinPath = document.createElementNS(svgNS, 'path');
  pinPath.setAttribute(
    'd',
    'M20 2C11.16 2 4 9.16 4 18C4 29.25 20 46 20 46C20 46 36 29.25 36 18C36 9.16 28.84 2 20 2Z',
  );
  pinPath.setAttribute('fill', '#EF4444');
  pinPath.setAttribute('stroke', '#FFFFFF');
  pinPath.setAttribute('stroke-width', '2.5');

  const innerCircle = document.createElementNS(svgNS, 'circle');
  innerCircle.setAttribute('cx', '20');
  innerCircle.setAttribute('cy', '18');
  innerCircle.setAttribute('r', '6.5');
  innerCircle.setAttribute('fill', '#FFFFFF');

  svg.appendChild(pinPath);
  svg.appendChild(innerCircle);
  el.appendChild(svg);
  return el;
}

function createGpsMarkerElement(): HTMLDivElement {
  const el = document.createElement('div');
  el.style.width = '68px';
  el.style.height = '68px';
  el.style.display = 'flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  el.style.pointerEvents = 'none';
  el.setAttribute('aria-label', 'Current GPS Location');

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 68 68');
  svg.setAttribute('width', '68');
  svg.setAttribute('height', '68');
  svg.style.overflow = 'visible';

  // Soft purple/sky radial gradient for the directional heading cone beam
  const defs = document.createElementNS(svgNS, 'defs');
  const grad = document.createElementNS(svgNS, 'radialGradient');
  grad.setAttribute('id', 'imran-heading-beam');
  grad.setAttribute('cx', '34');
  grad.setAttribute('cy', '34');
  grad.setAttribute('r', '32');
  grad.setAttribute('gradientUnits', 'userSpaceOnUse');

  const stop0 = document.createElementNS(svgNS, 'stop');
  stop0.setAttribute('offset', '0%');
  stop0.setAttribute('stop-color', '#38BDF8');
  stop0.setAttribute('stop-opacity', '0.62');
  const stop1 = document.createElementNS(svgNS, 'stop');
  stop1.setAttribute('offset', '100%');
  stop1.setAttribute('stop-color', '#8B5CF6');
  stop1.setAttribute('stop-opacity', '0');
  grad.appendChild(stop0);
  grad.appendChild(stop1);
  defs.appendChild(grad);
  svg.appendChild(defs);

  // Subtle compass halo ring around vehicle
  const halo = document.createElementNS(svgNS, 'circle');
  halo.setAttribute('cx', '34');
  halo.setAttribute('cy', '34');
  halo.setAttribute('r', '19');
  halo.setAttribute('fill', '#8B5CF6');
  halo.setAttribute('fill-opacity', '0.16');
  halo.setAttribute('stroke', '#C4B5FD');
  halo.setAttribute('stroke-width', '1.25');
  halo.setAttribute('stroke-opacity', '0.45');
  svg.appendChild(halo);

  // Forward heading cone beam (rotates with whole marker = real compass direction!)
  const beam = document.createElementNS(svgNS, 'path');
  beam.setAttribute('d', 'M34 34 L17 7 A31 31 0 0 1 51 7 Z');
  beam.setAttribute('fill', 'url(#imran-heading-beam)');
  svg.appendChild(beam);

  // Counter-rotated true-North tick so even in heading-up mode the user sees real North orbiting
  const northGroup = document.createElementNS(svgNS, 'g');
  northGroup.setAttribute('class', 'gps-north-ring');
  const northDot = document.createElementNS(svgNS, 'path');
  northDot.setAttribute('d', 'M34 11.5 L37 16.5 L31 16.5 Z');
  northDot.setAttribute('fill', '#EF4444');
  northDot.setAttribute('stroke', '#09090D');
  northDot.setAttribute('stroke-width', '0.9');
  northGroup.appendChild(northDot);
  svg.appendChild(northGroup);

  // Prominent forward navigation chevron arrow extending clearly past the vehicle puck
  const arrowGroup = document.createElementNS(svgNS, 'g');
  arrowGroup.setAttribute('class', 'gps-heading-arrow');
  arrowGroup.style.filter = 'drop-shadow(0 2px 5px rgba(0, 0, 0, 0.55))';

  const arrow = document.createElementNS(svgNS, 'path');
  arrow.setAttribute('d', 'M34 9 L44.5 29.5 L34 24.5 L23.5 29.5 Z');
  arrow.setAttribute('fill', '#FFFFFF');
  arrow.setAttribute('stroke', '#6D28D9');
  arrow.setAttribute('stroke-width', '1.8');
  arrow.setAttribute('stroke-linejoin', 'round');
  arrowGroup.appendChild(arrow);
  svg.appendChild(arrowGroup);

  // Center vehicle position puck
  const puck = document.createElementNS(svgNS, 'circle');
  puck.setAttribute('cx', '34');
  puck.setAttribute('cy', '34');
  puck.setAttribute('r', '8.5');
  puck.setAttribute('fill', '#38BDF8');
  puck.setAttribute('stroke', '#FFFFFF');
  puck.setAttribute('stroke-width', '2.4');
  puck.style.filter = 'drop-shadow(0 2px 6px rgba(56, 189, 248, 0.65))';
  svg.appendChild(puck);

  el.appendChild(svg);
  return el;
}

function applyGpsMarkerHeading(marker: Marker, headingDeg: number): void {
  marker.setRotation(headingDeg);
  // Keep red North triangle locked to true map North while the marker arrow faces the phone compass
  const el = marker.getElement();
  const northEl = el.querySelector<SVGGElement>('.gps-north-ring');
  if (northEl) {
    northEl.setAttribute('transform', `rotate(${(-headingDeg).toFixed(1)} 34 34)`);
  }
}

function createManualOriginElement(): HTMLDivElement {
  const el = document.createElement('div');
  el.style.width = '24px';
  el.style.height = '24px';
  el.setAttribute('aria-label', 'Manual Start Point');
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '24');
  svg.setAttribute('height', '24');
  const c1 = document.createElementNS(svgNS, 'circle');
  c1.setAttribute('cx', '12');
  c1.setAttribute('cy', '12');
  c1.setAttribute('r', '9');
  c1.setAttribute('fill', '#06B6D4');
  c1.setAttribute('stroke', '#FFFFFF');
  c1.setAttribute('stroke-width', '2.5');
  const c2 = document.createElementNS(svgNS, 'circle');
  c2.setAttribute('cx', '12');
  c2.setAttribute('cy', '12');
  c2.setAttribute('r', '3.5');
  c2.setAttribute('fill', '#09090D');
  svg.appendChild(c1);
  svg.appendChild(c2);
  el.appendChild(svg);
  return el;
}

function registerTrafficLightIcon(map: MapLibreMap): void {
  if (map.hasImage('traffic-light-icon')) return;
  const size = 36;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  // Rounded dark housing with purple border (location icon only, no live phase claim)
  ctx.fillStyle = '#0F0D18';
  ctx.strokeStyle = '#C4B5FD';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(10, 3, 16, 30, 6);
  ctx.fill();
  ctx.stroke();

  // Neutral dim indicator lenses (white/muted to visually signify location marker, not live phase)
  const lamps = ['#EF4444', '#FACC15', '#22C55E'];
  lamps.forEach((col, i) => {
    ctx.fillStyle = col;
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.arc(18, 10 + i * 8, 2.7, 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.globalAlpha = 1;

  const imgData = ctx.getImageData(0, 0, size, size);
  map.addImage('traffic-light-icon', {
    width: size,
    height: size,
    data: imgData.data,
  });
}

export const MapCanvas: React.FC<MapCanvasProps> = ({
  mapMode,
  darkMapBase,
  compassMode,
  isNavigating,
  followGps,
  gps,
  manualOrigin,
  destination,
  routes,
  selectedRouteId,
  routeProgressIdx,
  trafficSegments,
  showTrafficLayer,
  showTrafficLights,
  trafficLights,
  onMapTap,
  onSelectRoute,
  onUserPan,
  onBearingChange,
  recenterSignal,
  fitRouteSignal,
  zoomSignal,
  resetNorthSignal,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const destMarkerRef = useRef<Marker | null>(null);
  const gpsMarkerRef = useRef<Marker | null>(null);
  const manualOriginMarkerRef = useRef<Marker | null>(null);
  const gpsAnimRef = useRef<{
    rafId: number | null;
    fromLon: number;
    fromLat: number;
    fromHeading: number;
    toLon: number;
    toLat: number;
    toHeading: number;
    startTime: number;
    duration: number;
    lastUpdateAt: number;
    curLon: number;
    curLat: number;
    curHeading: number;
  }>({
    rafId: null,
    fromLon: 0,
    fromLat: 0,
    fromHeading: 0,
    toLon: 0,
    toLat: 0,
    toHeading: 0,
    startTime: 0,
    duration: 900,
    lastUpdateAt: 0,
    curLon: 0,
    curLat: 0,
    curHeading: 0,
  });
  const fallbackUsedRef = useRef(false);
  const styleLoadedRef = useRef(false);
  const currentStyleKeyRef = useRef('');
  const lastCamRef = useRef<{lat: number; lon: number; bearing: number} | null>(null);
  const lastOverlaySigRef = useRef('');
  const lastTerrainKeyRef = useRef('');
  const lastReliablePosRef = useRef<{lat: number; lon: number} | null>(null);
  const derivedHeadingRef = useRef<number | null>(null);

  const onMapTapRef = useRef(onMapTap);
  const onSelectRouteRef = useRef(onSelectRoute);
  const onUserPanRef = useRef(onUserPan);
  const onBearingChangeRef = useRef(onBearingChange);
  onMapTapRef.current = onMapTap;
  onSelectRouteRef.current = onSelectRoute;
  onUserPanRef.current = onUserPan;
  onBearingChangeRef.current = onBearingChange;

  const latestDataRef = useRef({
    routes,
    selectedRouteId,
    routeProgressIdx,
    isNavigating,
    trafficSegments,
    showTrafficLayer,
    showTrafficLights,
    trafficLights,
    mapMode,
    darkMapBase,
  });
  latestDataRef.current = {
    routes,
    selectedRouteId,
    routeProgressIdx,
    isNavigating,
    trafficSegments,
    showTrafficLayer,
    showTrafficLights,
    trafficLights,
    mapMode,
    darkMapBase,
  };

  // Sync dynamic overlay layers beneath road/place labels so names stay readable
  const syncOverlays = (force = false) => {
    const map = mapRef.current;
    if (!map || !styleLoadedRef.current) return;
    const {
      routes: rts,
      selectedRouteId: activeId,
      routeProgressIdx: progIdx,
      isNavigating: navActive,
      trafficSegments: tSegs,
      showTrafficLayer: showTraffic,
      showTrafficLights: showLights,
      trafficLights: lights,
      mapMode: mode,
      darkMapBase: darkBase,
    } = latestDataRef.current;

    const beforeId = findFirstLabelLayerId(map);

    // Only touch terrain & 3D buildings when mode/base actually changed (prevents flicker!)
    const terrainKey = `${mode}:${darkBase}`;
    if (force || lastTerrainKeyRef.current !== terrainKey) {
      lastTerrainKeyRef.current = terrainKey;
      if (mode === '3d' || mode === 'terrain') {
        try {
          if (!map.getSource('imran-terrain-dem')) {
            map.addSource('imran-terrain-dem', TERRARIUM_DEM_SOURCE);
          }
          map.setTerrain({source: 'imran-terrain-dem', exaggeration: mode === '3d' ? 1.15 : 1.35});
        } catch {
          // terrain unsupported in fallback/low-WebGL contexts
        }
      } else {
        try {
          map.setTerrain(null as unknown as TerrainSpecification);
        } catch {
          // ignore
        }
      }

      if (mode === '3d' && map.getSource('openmaptiles') && !map.getLayer('imran-3d-buildings')) {
        try {
          map.addLayer(
            {
              id: 'imran-3d-buildings',
              source: 'openmaptiles',
              'source-layer': 'building',
              type: 'fill-extrusion',
              minzoom: 13.5,
              paint: {
                'fill-extrusion-color': darkBase ? '#2E2547' : '#CBD5E1',
                'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 12],
                'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
                'fill-extrusion-opacity': 0.82,
              },
            },
            beforeId,
          );
        } catch {
          // ignore if source layer schema differs
        }
      } else if (mode !== '3d' && map.getLayer('imran-3d-buildings')) {
        map.removeLayer('imran-3d-buildings');
      }
    }

    // Ensure route & traffic sources exist
    const emptyFC = {type: 'FeatureCollection' as const, features: []};

    if (!map.getSource(SOURCE_IDS.altRoutes)) {
      map.addSource(SOURCE_IDS.altRoutes, {type: 'geojson', data: emptyFC});
    }
    if (!map.getSource(SOURCE_IDS.passedRoute)) {
      map.addSource(SOURCE_IDS.passedRoute, {type: 'geojson', data: emptyFC});
    }
    if (!map.getSource(SOURCE_IDS.activeRoute)) {
      map.addSource(SOURCE_IDS.activeRoute, {type: 'geojson', data: emptyFC});
    }
    if (!map.getSource(SOURCE_IDS.trafficOverlay)) {
      map.addSource(SOURCE_IDS.trafficOverlay, {type: 'geojson', data: emptyFC});
    }
    if (!map.getSource(SOURCE_IDS.trafficLights)) {
      map.addSource(SOURCE_IDS.trafficLights, {type: 'geojson', data: emptyFC});
    }

    // Dimmed trail behind the user during navigation
    if (!map.getLayer('imran-passed-line')) {
      map.addLayer(
        {
          id: 'imran-passed-line',
          type: 'line',
          source: SOURCE_IDS.passedRoute,
          layout: {'line-join': 'round', 'line-cap': 'round'},
          paint: {
            'line-color': '#475569',
            'line-width': ['interpolate', ['linear'], ['zoom'], 8, 4, 16, 7],
            'line-opacity': 0.45,
          },
        },
        beforeId,
      );
    }

    // Alternative routes layer (underneath active route and labels)
    if (!map.getLayer('imran-alt-casing')) {
      map.addLayer(
        {
          id: 'imran-alt-casing',
          type: 'line',
          source: SOURCE_IDS.altRoutes,
          layout: {'line-join': 'round', 'line-cap': 'round'},
          paint: {
            'line-color': '#09090D',
            'line-width': ['interpolate', ['linear'], ['zoom'], 8, 5, 16, 10],
            'line-opacity': 0.5,
          },
        },
        beforeId,
      );
    }
    if (!map.getLayer('imran-alt-line')) {
      map.addLayer(
        {
          id: 'imran-alt-line',
          type: 'line',
          source: SOURCE_IDS.altRoutes,
          layout: {'line-join': 'round', 'line-cap': 'round'},
          paint: {
            'line-color': ['get', 'color'],
            'line-width': ['interpolate', ['linear'], ['zoom'], 8, 3, 16, 6.5],
            'line-opacity': 0.78,
            'line-dasharray': [2, 1.2],
          },
        },
        beforeId,
      );
    }

    // Active route casing & core line (underneath labels so street names stay legible!)
    if (!map.getLayer('imran-active-casing')) {
      map.addLayer(
        {
          id: 'imran-active-casing',
          type: 'line',
          source: SOURCE_IDS.activeRoute,
          layout: {'line-join': 'round', 'line-cap': 'round'},
          paint: {
            'line-color': '#1E1B4B',
            'line-width': ['interpolate', ['linear'], ['zoom'], 8, 8, 16, 16],
            'line-opacity': 0.85,
          },
        },
        beforeId,
      );
    }
    if (!map.getLayer('imran-active-line')) {
      map.addLayer(
        {
          id: 'imran-active-line',
          type: 'line',
          source: SOURCE_IDS.activeRoute,
          layout: {'line-join': 'round', 'line-cap': 'round'},
          paint: {
            'line-color': ['get', 'color'],
            'line-width': ['interpolate', ['linear'], ['zoom'], 8, 4.5, 16, 10],
            'line-opacity': 0.94,
          },
        },
        beforeId,
      );
    }

    // Traffic flow overlay casing (crisp light casing on black standstill jams so they pop clearly on dark maps)
    if (!map.getLayer('imran-traffic-casing')) {
      map.addLayer(
        {
          id: 'imran-traffic-casing',
          type: 'line',
          source: SOURCE_IDS.trafficOverlay,
          layout: {'line-join': 'round', 'line-cap': 'round'},
          paint: {
            'line-color': ['case', ['==', ['get', 'level'], 'black'], '#E2E8F0', 'rgba(9, 9, 13, 0.72)'],
            'line-width': [
              'interpolate',
              ['linear'],
              ['zoom'],
              8,
              ['case', ['==', ['get', 'level'], 'black'], 8, 6.5],
              16,
              ['case', ['==', ['get', 'level'], 'black'], 15, 13],
            ],
            'line-opacity': ['case', ['==', ['get', 'level'], 'black'], 0.92, 0.6],
          },
        },
        beforeId,
      );
    }
    if (!map.getLayer('imran-traffic-line')) {
      map.addLayer(
        {
          id: 'imran-traffic-line',
          type: 'line',
          source: SOURCE_IDS.trafficOverlay,
          layout: {'line-join': 'round', 'line-cap': 'round'},
          paint: {
            'line-color': ['get', 'color'],
            'line-width': ['interpolate', ['linear'], ['zoom'], 8, 4.8, 16, 10],
            'line-opacity': 0.98,
          },
        },
        beforeId,
      );
    }

    // Real OpenStreetMap traffic signal icons
    registerTrafficLightIcon(map);
    if (!map.getLayer('imran-traffic-lights-layer')) {
      map.addLayer({
        id: 'imran-traffic-lights-layer',
        type: 'symbol',
        source: SOURCE_IDS.trafficLights,
        minzoom: 12,
        layout: {
          'icon-image': 'traffic-light-icon',
          'icon-size': ['interpolate', ['linear'], ['zoom'], 12, 0.58, 16, 0.9],
          'icon-allow-overlap': false,
          'icon-ignore-placement': false,
        },
      });
    }

    // Skip redundant GeoJSON setData calls to prevent flicker
    const sig = `${rts.map((r) => r.id).join(',')}|${activeId}|${navActive ? progIdx : -1}|${showTraffic}|${tSegs.length}|${showLights}|${lights.length}`;
    if (!force && lastOverlaySigRef.current === sig) return;
    lastOverlaySigRef.current = sig;

    // Push live GeoJSON features — lighting ONLY the forward route & traffic toward destination!
    const altPalette = ['#64748B', '#14B8A6', '#D97706', '#6366F1'];
    const altFeatures: Array<{type: 'Feature'; properties: Record<string, unknown>; geometry: {type: 'LineString'; coordinates: Array<[number, number]>}}> = [];
    const passedFeatures: Array<{type: 'Feature'; properties: Record<string, unknown>; geometry: {type: 'LineString'; coordinates: Array<[number, number]>}}> = [];
    const activeFeatures: Array<{type: 'Feature'; properties: Record<string, unknown>; geometry: {type: 'LineString'; coordinates: Array<[number, number]>}}> = [];
    const trafficFeatures: Array<{type: 'Feature'; properties: Record<string, unknown>; geometry: {type: 'LineString'; coordinates: Array<[number, number]>}}> = [];

    let activeRouteCoords: Array<[number, number]> = [];
    rts.forEach((rt, idx) => {
      const isActive = rt.id === activeId || (!activeId && idx === 0);
      if (isActive) {
        const coords = rt.geometry.coordinates;
        activeRouteCoords = coords;
        const cutIdx = navActive && progIdx > 0 && progIdx < coords.length - 1 ? progIdx : 0;
        if (cutIdx > 0) {
          passedFeatures.push({
            type: 'Feature',
            properties: {id: `${rt.id}-passed`},
            geometry: {type: 'LineString', coordinates: coords.slice(0, cutIdx + 1)},
          });
        }
        const forwardCoords = cutIdx > 0 ? coords.slice(cutIdx) : coords;
        if (forwardCoords.length >= 2) {
          activeFeatures.push({
            type: 'Feature',
            properties: {id: rt.id, color: '#8B5CF6'},
            geometry: {type: 'LineString', coordinates: forwardCoords},
          });
        }
        if (showTraffic && rt.trafficSegments?.length > 0) {
          // Only light up traffic/flow segments ahead of the user toward destination
          rt.trafficSegments.forEach((seg) => {
            if (seg.coordinates.length < 2) return;
            if (cutIdx > 0 && typeof seg.endIndex === 'number' && typeof seg.startIndex === 'number') {
              if (seg.endIndex <= cutIdx) return;
              const sliceOffset = seg.startIndex < cutIdx ? cutIdx - seg.startIndex : 0;
              const forwardSegCoords = sliceOffset > 0 ? seg.coordinates.slice(sliceOffset) : seg.coordinates;
              if (forwardSegCoords.length >= 2) {
                trafficFeatures.push({
                  type: 'Feature',
                  properties: {color: seg.color, level: seg.level},
                  geometry: {type: 'LineString', coordinates: forwardSegCoords},
                });
              }
            } else {
              trafficFeatures.push({
                type: 'Feature',
                properties: {color: seg.color, level: seg.level},
                geometry: {type: 'LineString', coordinates: seg.coordinates},
              });
            }
          });
        }
      } else if (!navActive) {
        // Hide distracting alternative routes once actively navigating
        altFeatures.push({
          type: 'Feature',
          properties: {id: rt.id, color: altPalette[idx % altPalette.length]},
          geometry: rt.geometry,
        });
      }
    });

    // Helper to keep sampled traffic segments strictly near the forward route corridor
    if (showTraffic && tSegs.length > 0 && activeRouteCoords.length >= 2) {
      const startIdx = navActive && progIdx > 0 ? Math.min(progIdx, activeRouteCoords.length - 1) : 0;
      const forwardSlice = activeRouteCoords.slice(startIdx);
      const isNearForwardRoute = (pt: [number, number]) => {
        const step = Math.max(1, Math.floor(forwardSlice.length / 80));
        for (let i = 0; i < forwardSlice.length; i += step) {
          const dLat = Math.abs(forwardSlice[i][1] - pt[1]);
          const dLon = Math.abs(forwardSlice[i][0] - pt[0]);
          if (dLat < 0.0012 && dLon < 0.0012) return true;
        }
        return false;
      };
      tSegs.forEach((seg) => {
        if (seg.coordinates.length >= 2 && seg.coordinates.some((c) => isNearForwardRoute(c))) {
          trafficFeatures.push({
            type: 'Feature',
            properties: {color: seg.color, level: seg.level},
            geometry: {type: 'LineString', coordinates: seg.coordinates},
          });
        }
      });
    }

    (map.getSource(SOURCE_IDS.altRoutes) as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: altFeatures,
    });
    (map.getSource(SOURCE_IDS.passedRoute) as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: passedFeatures,
    });
    (map.getSource(SOURCE_IDS.activeRoute) as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: activeFeatures,
    });
    (map.getSource(SOURCE_IDS.trafficOverlay) as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: trafficFeatures,
    });

    const lightFeatures = showLights
      ? lights.map((l) => ({
          type: 'Feature' as const,
          properties: {id: l.id, name: l.name || ''},
          geometry: {type: 'Point' as const, coordinates: [l.lon, l.lat]},
        }))
      : [];
    (map.getSource(SOURCE_IDS.trafficLights) as GeoJSONSource | undefined)?.setData({
      type: 'FeatureCollection',
      features: lightFeatures,
    });
  };

  // Initialize MapLibre once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    ensureMaplibreWorkerUrl();
    const styleKey = `${mapMode}:${darkMapBase}`;
    currentStyleKeyRef.current = styleKey;

    const map = new MapLibreMap({
      container: containerRef.current,
      style: getMapStyle(mapMode, darkMapBase),
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      pitch: mapMode === '3d' ? 56 : 0,
      attributionControl: false,
      dragRotate: true,
      touchZoomRotate: true,
      maxPitch: 75,
    });

    map.addControl(new AttributionControl({compact: true}), 'bottom-right');
    map.addControl(new ScaleControl({unit: 'metric', maxWidth: 96}), 'bottom-left');

    map.on('style.load', () => {
      styleLoadedRef.current = true;
      lastTerrainKeyRef.current = '';
      lastOverlaySigRef.current = '';
      enhanceWaterLayers(map, latestDataRef.current.darkMapBase);
      syncOverlays(true);
    });

    map.on('error', () => {
      if (!fallbackUsedRef.current && !styleLoadedRef.current) {
        fallbackUsedRef.current = true;
        map.setStyle(getOsmFallbackStyle());
      }
    });

    map.on('click', (e: MapMouseEvent) => {
      // Clicking an inactive alternative route switches to it
      if (map.getLayer('imran-alt-line')) {
        const hit = map.queryRenderedFeatures(e.point, {layers: ['imran-alt-line']});
        if (hit.length > 0 && hit[0].properties?.id) {
          onSelectRouteRef.current(String(hit[0].properties.id));
          return;
        }
      }
      onMapTapRef.current(e.lngLat.lat, e.lngLat.lng);
    });

    map.on('dragstart', () => onUserPanRef.current());
    map.on('rotate', () => onBearingChangeRef.current(map.getBearing()));
    map.on('moveend', () => onBearingChangeRef.current(map.getBearing()));

    mapRef.current = map;

    return () => {
      if (gpsAnimRef.current.rafId != null) {
        cancelAnimationFrame(gpsAnimRef.current.rafId);
        gpsAnimRef.current.rafId = null;
      }
      destMarkerRef.current?.remove();
      gpsMarkerRef.current?.remove();
      manualOriginMarkerRef.current?.remove();
      map.remove();
      mapRef.current = null;
      styleLoadedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Switch map display style & 3D pitch cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const styleKey = `${mapMode}:${darkMapBase}`;
    if (currentStyleKeyRef.current !== styleKey) {
      currentStyleKeyRef.current = styleKey;
      styleLoadedRef.current = false;
      fallbackUsedRef.current = false;
      map.setStyle(getMapStyle(mapMode, darkMapBase));
    }
    const targetPitch = mapMode === '3d' ? 56 : isNavigating ? 46 : 0;
    map.easeTo({pitch: targetPitch, duration: 500});
  }, [mapMode, darkMapBase, isNavigating]);

  // Re-sync overlays whenever routes, progress, traffic, or signals update
  useEffect(() => {
    syncOverlays(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routes, selectedRouteId, routeProgressIdx, isNavigating, trafficSegments, showTrafficLayer, showTrafficLights, trafficLights, mapMode, darkMapBase]);

  // Destination RED PIN marker
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!destination) {
      destMarkerRef.current?.remove();
      destMarkerRef.current = null;
      return;
    }
    if (!destMarkerRef.current) {
      destMarkerRef.current = new Marker({
        element: createDestinationPinElement(),
        anchor: 'bottom',
      })
        .setLngLat([destination.lon, destination.lat])
        .addTo(map);
    } else {
      destMarkerRef.current.setLngLat([destination.lon, destination.lat]);
    }
  }, [destination]);

  // Live GPS marker — glides smoothly at 60fps across coordinates and shortest-angle heading
  useEffect(() => {
    const map = mapRef.current;
    const anim = gpsAnimRef.current;
    if (!map || gps.lat == null || gps.lon == null) {
      if (anim.rafId != null) {
        cancelAnimationFrame(anim.rafId);
        anim.rafId = null;
      }
      gpsMarkerRef.current?.remove();
      gpsMarkerRef.current = null;
      return;
    }

    // Determine reliable forward travel heading:
    // 1) GPS sensor heading when actively moving
    // 2) Computed movement bearing from previous GPS fix (handles Android/WebView null heading & U-turns!)
    // 3) Forward route bearing when starting navigation while stationary
    let targetHeading: number | null = null;
    const prevFix = lastReliablePosRef.current;
    const movedM = prevFix ? haversineMeters(prevFix.lat, prevFix.lon, gps.lat, gps.lon) : 0;

    const isMovingFast = gps.speedKmh != null && Number.isFinite(gps.speedKmh) && gps.speedKmh >= 4;
    if (isMovingFast && gps.heading != null && Number.isFinite(gps.heading)) {
      targetHeading = ((gps.heading % 360) + 360) % 360;
      derivedHeadingRef.current = targetHeading;
      if (!prevFix || movedM >= 3) {
        lastReliablePosRef.current = {lat: gps.lat, lon: gps.lon};
      }
    } else if (!isMovingFast && gps.heading != null && Number.isFinite(gps.heading)) {
      // Stationary / walking: follow live phone magnetometer (Utara/Timur/Selatan/Barat) immediately
      targetHeading = ((gps.heading % 360) + 360) % 360;
      derivedHeadingRef.current = targetHeading;
      if (!prevFix || movedM >= 3) {
        lastReliablePosRef.current = {lat: gps.lat, lon: gps.lon};
      }
    } else if (prevFix && movedM >= 3 && movedM < 2500) {
      // Derive true forward heading from displacement so turning around (patah balik) always rotates forward!
      targetHeading = calculateBearing(prevFix.lat, prevFix.lon, gps.lat, gps.lon);
      derivedHeadingRef.current = targetHeading;
      lastReliablePosRef.current = {lat: gps.lat, lon: gps.lon};
    } else if (!prevFix || movedM >= 2500) {
      lastReliablePosRef.current = {lat: gps.lat, lon: gps.lon};
    }

    if (targetHeading == null) {
      if (isNavigating) {
        targetHeading =
          derivedHeadingRef.current ??
          getForwardRouteBearing(routes, selectedRouteId, routeProgressIdx) ??
          anim.curHeading;
      } else {
        targetHeading = derivedHeadingRef.current ?? anim.curHeading;
      }
    }

    if (!gpsMarkerRef.current) {
      gpsMarkerRef.current = new Marker({
        element: createGpsMarkerElement(),
        anchor: 'center',
        rotationAlignment: 'map',
        pitchAlignment: 'map',
      })
        .setLngLat([gps.lon, gps.lat])
        .addTo(map);
      applyGpsMarkerHeading(gpsMarkerRef.current, targetHeading);
      anim.curLon = gps.lon;
      anim.curLat = gps.lat;
      anim.curHeading = targetHeading;
      anim.fromLon = gps.lon;
      anim.fromLat = gps.lat;
      anim.fromHeading = targetHeading;
      anim.toLon = gps.lon;
      anim.toLat = gps.lat;
      anim.toHeading = targetHeading;
      anim.lastUpdateAt = performance.now();
      return;
    }

    const now = performance.now();
    const posChanged = Math.hypot(gps.lon - anim.toLon, gps.lat - anim.toLat) > 0.000001;
    const dt = posChanged && anim.lastUpdateAt > 0 ? now - anim.lastUpdateAt : 0;
    if (posChanged) anim.lastUpdateAt = now;

    // If jump is huge (> ~2km, e.g. upgrading from IP to real GPS), snap cleanly
    const jumpDeg = Math.hypot(gps.lon - anim.curLon, gps.lat - anim.curLat);
    if (jumpDeg > 0.02) {
      if (anim.rafId != null) {
        cancelAnimationFrame(anim.rafId);
        anim.rafId = null;
      }
      anim.curLon = gps.lon;
      anim.curLat = gps.lat;
      anim.curHeading = targetHeading;
      anim.toLon = gps.lon;
      anim.toLat = gps.lat;
      anim.toHeading = targetHeading;
      gpsMarkerRef.current.setLngLat([gps.lon, gps.lat]);
      applyGpsMarkerHeading(gpsMarkerRef.current, targetHeading);
      return;
    }

    // Start gliding seamlessly from wherever the marker currently is
    anim.fromLon = anim.curLon;
    anim.fromLat = anim.curLat;
    anim.fromHeading = anim.curHeading;
    anim.toLon = gps.lon;
    anim.toLat = gps.lat;
    anim.toHeading = targetHeading;
    anim.startTime = now;
    // Fast, crisp compass rotation when ONLY heading changed (no sluggish 350ms lag!); smooth glide for GPS movement
    anim.duration = posChanged
      ? Math.max(350, Math.min(1300, dt > 0 ? dt * 1.05 : 850))
      : 95;

    const angleDelta = shortestAngleDelta(anim.fromHeading, anim.toHeading);
    if (!posChanged && Math.abs(angleDelta) < 0.4) return;

    if (anim.rafId != null) cancelAnimationFrame(anim.rafId);

    const step = (ts: number) => {
      const marker = gpsMarkerRef.current;
      if (!marker) {
        anim.rafId = null;
        return;
      }
      const t = Math.min(1, Math.max(0, (ts - anim.startTime) / anim.duration));
      const lon = anim.fromLon + (anim.toLon - anim.fromLon) * t;
      const lat = anim.fromLat + (anim.toLat - anim.fromLat) * t;
      const hdg = anim.fromHeading + angleDelta * t;
      anim.curLon = lon;
      anim.curLat = lat;
      anim.curHeading = hdg;
      marker.setLngLat([lon, lat]);
      applyGpsMarkerHeading(marker, hdg);

      if (t < 1) {
        anim.rafId = requestAnimationFrame(step);
      } else {
        anim.rafId = null;
      }
    };

    anim.rafId = requestAnimationFrame(step);
  }, [gps.lat, gps.lon, gps.heading, gps.speedKmh, isNavigating, routes, selectedRouteId, routeProgressIdx]);

  // Manual start marker (shown only when manual origin is set & no active GPS override)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !manualOrigin) {
      manualOriginMarkerRef.current?.remove();
      manualOriginMarkerRef.current = null;
      return;
    }
    if (!manualOriginMarkerRef.current) {
      manualOriginMarkerRef.current = new Marker({
        element: createManualOriginElement(),
        anchor: 'center',
      })
        .setLngLat([manualOrigin.lon, manualOrigin.lat])
        .addTo(map);
    } else {
      manualOriginMarkerRef.current.setLngLat([manualOrigin.lon, manualOrigin.lat]);
    }
  }, [manualOrigin]);

  // Smoothly follow GPS keeping the road ahead ALWAYS UP (rotates smoothly when reversing / patah balik!)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !followGps || gps.lat == null || gps.lon == null) return;

    const isStationaryOrSlow = gps.speedKmh == null || !Number.isFinite(gps.speedKmh) || gps.speedKmh < 4;
    const sensorHeading =
      gps.heading != null && Number.isFinite(gps.heading) ? ((gps.heading % 360) + 360) % 360 : null;
    const liveTravelHeading = isStationaryOrSlow
      ? (sensorHeading ?? derivedHeadingRef.current ?? getForwardRouteBearing(routes, selectedRouteId, routeProgressIdx))
      : (derivedHeadingRef.current ?? sensorHeading ?? getForwardRouteBearing(routes, selectedRouteId, routeProgressIdx));

    const bearing =
      compassMode === 'north-up'
        ? 0
        : liveTravelHeading != null
          ? liveTravelHeading
          : map.getBearing();

    const prev = lastCamRef.current;
    if (prev) {
      const movedDeg = Math.hypot(gps.lat - prev.lat, gps.lon - prev.lon);
      const bearingDiff = Math.abs(shortestAngleDelta(prev.bearing, bearing));
      // Skip tiny GPS/compass jitter (< ~4m and < 2.5 deg) so the map stays rock steady
      if (movedDeg < 0.000038 && bearingDiff < 2.5) return;
    }
    lastCamRef.current = {lat: gps.lat, lon: gps.lon, bearing};

    const viewportH = containerRef.current?.clientHeight || 640;
    const forwardPadding = isNavigating
      ? {top: Math.min(260, Math.round(viewportH * 0.28)), bottom: 0, left: 0, right: 0}
      : {top: 0, bottom: 0, left: 0, right: 0};

    map.easeTo({
      center: [gps.lon, gps.lat],
      bearing,
      padding: forwardPadding,
      zoom: isNavigating ? Math.max(map.getZoom(), 16.2) : map.getZoom(),
      pitch: mapMode === '3d' ? 56 : isNavigating ? 48 : 0,
      duration: isStationaryOrSlow ? 240 : 650,
      easing: (t) => t,
    });
  }, [gps.lat, gps.lon, gps.heading, gps.speedKmh, followGps, isNavigating, compassMode, mapMode, routes, selectedRouteId, routeProgressIdx]);

  // Recenter trigger
  useEffect(() => {
    const map = mapRef.current;
    if (!map || recenterSignal === 0) return;
    const target =
      gps.lat != null && gps.lon != null
        ? ([gps.lon, gps.lat] as [number, number])
        : manualOrigin
          ? ([manualOrigin.lon, manualOrigin.lat] as [number, number])
          : destination
            ? ([destination.lon, destination.lat] as [number, number])
            : DEFAULT_CENTER;
    const forwardHeading =
      derivedHeadingRef.current ??
      (gps.heading != null && Number.isFinite(gps.heading) ? gps.heading : null) ??
      getForwardRouteBearing(routes, selectedRouteId, routeProgressIdx) ??
      0;
    const viewportH = containerRef.current?.clientHeight || 640;
    map.flyTo({
      center: target,
      zoom: isNavigating ? 16.5 : 14.5,
      bearing: compassMode === 'north-up' ? 0 : forwardHeading,
      padding: isNavigating
        ? {top: Math.min(260, Math.round(viewportH * 0.28)), bottom: 0, left: 0, right: 0}
        : {top: 0, bottom: 0, left: 0, right: 0},
      pitch: mapMode === '3d' ? 56 : isNavigating ? 48 : 0,
      duration: 700,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recenterSignal]);

  // Fit route bounds when route loaded
  useEffect(() => {
    const map = mapRef.current;
    if (!map || fitRouteSignal === 0) return;
    const active = routes.find((r) => r.id === selectedRouteId) || routes[0];
    if (!active) return;
    const bounds = computeRouteBounds(active.geometry.coordinates);
    if (!bounds) return;
    map.fitBounds(bounds, {
      padding: {top: 120, bottom: 240, left: 60, right: 60},
      duration: 750,
      pitch: mapMode === '3d' ? 42 : 0,
      maxZoom: 16,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitRouteSignal]);

  // Zoom controls (Android Box friendly)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !zoomSignal) return;
    map.easeTo({zoom: Math.max(2, Math.min(20, map.getZoom() + zoomSignal.delta)), duration: 220});
  }, [zoomSignal]);

  // Reset north
  useEffect(() => {
    const map = mapRef.current;
    if (!map || resetNorthSignal === 0) return;
    map.easeTo({bearing: 0, duration: 400});
  }, [resetNorthSignal]);

  return (
    <div
      ref={containerRef}
      className="h-full w-full bg-[#09090D]"
      aria-label="IMRAN MAPS Interactive Navigation Map"
    />
  );
};
