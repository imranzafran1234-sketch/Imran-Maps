import type {StyleSpecification} from 'maplibre-gl';
import type {MapDisplayMode} from '../types/navigation';

/**
 * Resolve MapLibre style URL or StyleSpecification for all 4 requested display modes:
 * 1. Standard  (OpenStreetMap / CARTO Dark Matter or OpenFreeMap Liberty)
 * 2. Satellite (Esri World Imagery + transparent OSM/CARTO reference labels)
 * 3. Terrain   (OpenTopoMap contour & landform tiles + AWS Terrarium DEM)
 * 4. 3D        (OpenFreeMap Liberty vector tiles with 3D building extrusions & terrain)
 */
export function getMapStyle(mode: MapDisplayMode, darkMapBase: boolean): string | StyleSpecification {
  if (mode === 'satellite') {
    return {
      version: 8,
      name: 'IMRAN Satellite',
      sources: {
        'esri-satellite': {
          type: 'raster',
          tiles: [
            'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
          ],
          tileSize: 256,
          maxzoom: 19,
          attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
        },
        'esri-labels': {
          type: 'raster',
          tiles: [
            'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
          ],
          tileSize: 256,
          maxzoom: 19,
        },
        'esri-roads': {
          type: 'raster',
          tiles: [
            'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}',
          ],
          tileSize: 256,
          maxzoom: 19,
        },
      },
      layers: [
        {id: 'satellite-base', type: 'raster', source: 'esri-satellite'},
        {id: 'satellite-roads', type: 'raster', source: 'esri-roads', paint: {'raster-opacity': 0.85}},
        {id: 'satellite-labels', type: 'raster', source: 'esri-labels', paint: {'raster-opacity': 0.95}},
      ],
    };
  }

  if (mode === 'terrain') {
    return {
      version: 8,
      name: 'IMRAN Terrain',
      sources: {
        opentopomap: {
          type: 'raster',
          tiles: ['https://tile.opentopomap.org/{z}/{x}/{y}.png'],
          tileSize: 256,
          maxzoom: 17,
          attribution: '© OpenStreetMap contributors, SRTM | OpenTopoMap (CC-BY-SA)',
        },
      },
      layers: [
        {
          id: 'terrain-base',
          type: 'raster',
          source: 'opentopomap',
          paint: {
            'raster-brightness-max': darkMapBase ? 0.9 : 1.0,
            'raster-contrast': darkMapBase ? 0.14 : 0.05,
            'raster-saturation': 0.22,
          },
        },
      ],
    };
  }

  if (mode === '3d') {
    return 'https://tiles.openfreemap.org/styles/liberty';
  }

  // Standard vector map: Dark Matter (black/slate aesthetic with crisp road/place labels)
  // or OpenFreeMap Liberty (rich daylight OSM features: forests, rivers, coast, peaks, buildings, borders)
  return darkMapBase
    ? 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
    : 'https://tiles.openfreemap.org/styles/liberty';
}

/** Pure OSM raster fallback if vector style JSON fails to load */
export function getOsmFallbackStyle(): StyleSpecification {
  return {
    version: 8,
    name: 'OSM Fallback',
    sources: {
      osm: {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        maxzoom: 19,
        attribution: '© OpenStreetMap contributors',
      },
    },
    layers: [{id: 'osm-tiles', type: 'raster', source: 'osm'}],
  };
}

export const TERRARIUM_DEM_SOURCE = {
  type: 'raster-dem' as const,
  tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
  tileSize: 256,
  encoding: 'terrarium' as const,
  maxzoom: 15,
};
