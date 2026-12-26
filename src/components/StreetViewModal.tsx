import React, {useEffect, useMemo, useRef, useState} from 'react';
import {APIProvider, useMapsLibrary} from '@vis.gl/react-google-maps';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Compass,
  ExternalLink,
  Loader2,
  MapPin,
  Minus,
  Plus,
  RotateCcw,
  RotateCw,
  X,
} from 'lucide-react';
import type {AppLanguage, StreetViewPhoto} from '../types/navigation';
import {fetchFreeStreetView} from '../utils/api';
import {cardinalDirectionFull} from '../utils/geo';

interface StreetViewModalProps {
  open: boolean;
  lat: number;
  lon: number;
  title: string;
  subtitle?: string;
  language: AppLanguage;
  phoneHeadingDeg?: number | null;
  onClose: () => void;
}

type ViewerTab = 'free' | 'google';

interface GoogleHistoricalPano {
  pano: string;
  label: string;
  sortMs: number;
  isLatest: boolean;
}

function formatPhotoDate(iso: string | null, lang: AppLanguage): string {
  if (!iso) return lang === 'en' ? 'Latest' : 'Terkini';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10);
  return dt.toLocaleDateString(lang === 'en' ? 'en-MY' : 'ms-MY', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function formatGoogleCaptureDate(
  rawDate: Date | string | null | undefined,
  lang: AppLanguage,
): {label: string; sortMs: number} {
  if (!rawDate) {
    return {label: lang === 'en' ? 'Latest' : 'Terkini', sortMs: Date.now()};
  }
  let dt: Date | null = null;
  if (rawDate instanceof Date && !Number.isNaN(rawDate.getTime())) {
    dt = rawDate;
  } else if (typeof rawDate === 'string') {
    const normalized = /^\d{4}-\d{2}$/.test(rawDate.trim()) ? `${rawDate.trim()}-01T00:00:00Z` : rawDate.trim();
    const parsed = new Date(normalized);
    if (!Number.isNaN(parsed.getTime())) dt = parsed;
  }
  if (!dt) return {label: String(rawDate), sortMs: 0};
  const label = dt.toLocaleDateString(lang === 'en' ? 'en-MY' : 'ms-MY', {
    month: 'short',
    year: 'numeric',
  });
  return {label, sortMs: dt.getTime()};
}

function extractGoogleHistoricalPanos(
  data: google.maps.StreetViewPanoramaData,
  lang: AppLanguage,
): GoogleHistoricalPano[] {
  const map = new Map<string, GoogleHistoricalPano>();
  const primaryPano = data.location?.pano;
  const primaryDate = formatGoogleCaptureDate(data.imageDate, lang);

  if (primaryPano) {
    map.set(primaryPano, {
      pano: primaryPano,
      label: primaryDate.label,
      sortMs: primaryDate.sortMs,
      isLatest: false,
    });
  }

  const rawTime = (data as unknown as {time?: Array<Record<string, unknown>>}).time;
  if (Array.isArray(rawTime)) {
    for (const entry of rawTime) {
      if (!entry || typeof entry !== 'object') continue;
      const panoId = typeof entry.pano === 'string' ? entry.pano : '';
      if (!panoId) continue;
      let dateVal: Date | null = null;
      for (const val of Object.values(entry)) {
        if (val instanceof Date && !Number.isNaN(val.getTime())) {
          dateVal = val;
          break;
        }
      }
      if (!dateVal && typeof entry.imageDate === 'string') {
        const d = formatGoogleCaptureDate(entry.imageDate, lang);
        map.set(panoId, {pano: panoId, label: d.label, sortMs: d.sortMs, isLatest: false});
        continue;
      }
      const d = formatGoogleCaptureDate(dateVal, lang);
      map.set(panoId, {pano: panoId, label: d.label, sortMs: d.sortMs, isLatest: false});
    }
  }

  const list = Array.from(map.values()).sort((a, b) => b.sortMs - a.sortMs);
  if (list.length > 0) list[0] = {...list[0], isLatest: true};
  return list;
}

function getSourceBadge(source: StreetViewPhoto['source']): {label: string; cls: string} {
  switch (source) {
    case 'panoramax':
      return {label: 'Panoramax', cls: 'bg-emerald-600/30 border-emerald-400/50 text-emerald-200'};
    case 'kartaview':
      return {label: 'KartaView', cls: 'bg-sky-600/30 border-sky-400/50 text-sky-200'};
    default:
      return {label: 'Wikimedia', cls: 'bg-purple-600/30 border-purple-400/50 text-purple-200'};
  }
}

/**
 * Interactive equirectangular 360° panorama viewer on HTML5 Canvas (100% free & true color).
 */
const EquirectangularCanvasViewer: React.FC<{
  proxiedUrl: string;
  alt: string;
  zoom: number;
  onZoomChange: (z: number) => void;
}> = ({proxiedUrl, alt, zoom, onZoomChange}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const yawRef = useRef(0);
  const pitchRef = useRef(0);
  const dragRef = useRef<{active: boolean; x: number; y: number; yaw: number; pitch: number}>({
    active: false,
    x: 0,
    y: 0,
    yaw: 0,
    pitch: 0,
  });
  const [imgLoaded, setImgLoaded] = useState(false);

  const renderSlice = () => {
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img || !img.complete || img.naturalWidth === 0) return;

    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.max(1, Math.round(rect.width * dpr));
    const ch = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.filter = 'none';
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, cw, ch);

    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const fovX = Math.max(0.2, Math.min(0.6, 0.36 / zoom));
    const sw = iw * fovX;
    const viewAspect = cw / ch;
    const sh = Math.min(ih, sw / viewAspect);
    const normYaw = ((yawRef.current % 1) + 1) % 1;
    const sx = normYaw * iw;
    const maxSy = Math.max(0, ih - sh);
    const sy = Math.max(0, Math.min(maxSy, (ih - sh) * (0.5 + pitchRef.current)));

    if (sx + sw <= iw) {
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch);
    } else {
      const part1W = iw - sx;
      const part2W = sw - part1W;
      const dest1W = (part1W / sw) * cw;
      ctx.drawImage(img, sx, sy, part1W, sh, 0, 0, dest1W, ch);
      ctx.drawImage(img, 0, sy, part2W, sh, dest1W, 0, cw - dest1W, ch);
    }
  };

  useEffect(() => {
    setImgLoaded(false);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imgRef.current = img;
      setImgLoaded(true);
      renderSlice();
    };
    img.src = proxiedUrl;
    return () => {
      img.onload = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proxiedUrl]);

  useEffect(() => {
    renderSlice();
    const onResize = () => renderSlice();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, imgLoaded]);

  return (
    <div
      className="relative w-full h-full bg-black touch-none select-none cursor-grab active:cursor-grabbing filter-none opacity-100"
      aria-label={alt}
      onPointerDown={(e) => {
        dragRef.current = {active: true, x: e.clientX, y: e.clientY, yaw: yawRef.current, pitch: pitchRef.current};
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!dragRef.current.active) return;
        const dx = e.clientX - dragRef.current.x;
        const dy = e.clientY - dragRef.current.y;
        yawRef.current = dragRef.current.yaw - dx / Math.max(320, window.innerWidth * 1.1 * zoom);
        pitchRef.current = Math.max(-0.48, Math.min(0.48, dragRef.current.pitch - dy / 500));
        renderSlice();
      }}
      onPointerUp={() => {
        dragRef.current.active = false;
      }}
      onPointerCancel={() => {
        dragRef.current.active = false;
      }}
      onWheel={(e) => {
        e.preventDefault();
        onZoomChange(Math.max(0.8, Math.min(2.6, zoom + (e.deltaY < 0 ? 0.15 : -0.15))));
      }}
    >
      <canvas ref={canvasRef} className="w-full h-full block filter-none opacity-100 mix-blend-normal" />
      {!imgLoaded && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/70">
          <Loader2 className="w-7 h-7 text-purple-300 animate-spin" />
        </div>
      )}
    </div>
  );
};

/**
 * Embedded Google Maps 360° Street View viewer (keeps rendering even if Billing isn't enabled yet;
 * never hides the interactive 360° panorama behind a blocking wall).
 */
const GoogleStreetViewInner: React.FC<{
  lat: number;
  lon: number;
  language: AppLanguage;
  externalGoogleUrl: string;
  onHasFreeSwitch?: () => void;
}> = ({lat, lon, language, externalGoogleUrl, onHasFreeSwitch}) => {
  const streetViewLib = useMapsLibrary('streetView');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const panoramaRef = useRef<google.maps.StreetViewPanorama | null>(null);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [billingNote, setBillingNote] = useState<boolean>(
    () => Boolean((window as unknown as {__gmpBillingRequired?: boolean}).__gmpBillingRequired),
  );
  const [dates, setDates] = useState<GoogleHistoricalPano[]>([]);
  const [selectedPano, setSelectedPano] = useState<string | null>(null);
  const [snappedDistM, setSnappedDistM] = useState<number | null>(null);

  const isEn = language === 'en';

  useEffect(() => {
    const onBilling = () => setBillingNote(true);
    window.addEventListener('gmp-billing-required', onBilling);
    return () => window.removeEventListener('gmp-billing-required', onBilling);
  }, []);

  useEffect(() => {
    if (!streetViewLib || !containerRef.current) return;
    let cancelled = false;
    const svService = new streetViewLib.StreetViewService();

    setLoading(true);
    setErrorMsg(null);
    setDates([]);
    setSelectedPano(null);
    setSnappedDistM(null);

    const mountDirectPanorama = () => {
      if (!containerRef.current || cancelled) return;
      const pano = new streetViewLib.StreetViewPanorama(containerRef.current, {
        position: {lat, lng: lon},
        pov: {heading: 0, pitch: 0},
        zoom: 1,
        addressControl: false,
        fullscreenControl: false,
        linksControl: true,
        panControl: true,
        zoomControl: true,
        enableCloseButton: false,
        showRoadLabels: true,
      });
      panoramaRef.current = pano;
      setLoading(false);
    };

    const radii = [80, 300, 1000, 3000];
    const lookupNearest = async () => {
      for (const radius of radii) {
        try {
          const res = await svService.getPanorama({
            location: {lat, lng: lon},
            radius,
            preference: streetViewLib.StreetViewPreference.NEAREST,
            sources: [streetViewLib.StreetViewSource.DEFAULT],
          });
          if (cancelled) return null;
          if (res?.data?.location?.pano) {
            return res.data;
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes('OVER_QUERY_LIMIT')) {
            window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
            return 'FALLBACK_DIRECT' as const;
          }
          if (msg.includes('Billing') || msg.includes('REQUEST_DENIED') || msg.includes('ApiProjectMapError')) {
            setBillingNote(true);
            return 'FALLBACK_DIRECT' as const;
          }
        }
      }
      return null;
    };

    lookupNearest()
      .then((found) => {
        if (cancelled) return;
        if (found === 'FALLBACK_DIRECT') {
          mountDirectPanorama();
          return;
        }
        if (!found) {
          setLoading(false);
          setErrorMsg(
            isEn
              ? 'No Google 360° Street View found within 3 km of this remote point.'
              : 'Tiada Google 360° Street View ditemui dalam radius 3 km daripada titik ini.',
          );
          return;
        }

        const hist = extractGoogleHistoricalPanos(found, language);
        const targetPano = hist[0]?.pano || found.location?.pano || '';
        setDates(hist);
        setSelectedPano(targetPano);

        if (found.location?.latLng) {
          const pLat = found.location.latLng.lat();
          const pLon = found.location.latLng.lng();
          const dLat = (pLat - lat) * 111320;
          const dLon = (pLon - lon) * 111320 * Math.cos((lat * Math.PI) / 180);
          setSnappedDistM(Math.round(Math.hypot(dLat, dLon)));
        }

        if (containerRef.current) {
          const pano = new streetViewLib.StreetViewPanorama(containerRef.current, {
            pano: targetPano,
            pov: {heading: 0, pitch: 0},
            zoom: 1,
            addressControl: false,
            fullscreenControl: false,
            linksControl: true,
            panControl: true,
            zoomControl: true,
            enableCloseButton: false,
            showRoadLabels: true,
          });
          panoramaRef.current = pano;
          pano.addListener('pano_changed', () => {
            const id = pano.getPano();
            if (id) setSelectedPano(id);
          });
        }
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) mountDirectPanorama();
      });

    return () => {
      cancelled = true;
      if (panoramaRef.current) {
        panoramaRef.current.setVisible(false);
        panoramaRef.current = null;
      }
    };
  }, [streetViewLib, lat, lon, language, isEn]);

  const handleSelectDate = (item: GoogleHistoricalPano) => {
    const pano = panoramaRef.current;
    if (!pano) return;
    const prevPov = pano.getPov();
    pano.setPano(item.pano);
    if (prevPov) pano.setPov({heading: prevPov.heading, pitch: prevPov.pitch});
    setSelectedPano(item.pano);
  };

  return (
    <div className="relative flex-1 flex flex-col w-full min-h-[240px] bg-black filter-none opacity-100">
      {/* Subtle non-blocking billing tip if Google shows dimmed/watermarked view */}
      {billingNote && !errorMsg && (
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-amber-950/90 border-b border-amber-500/40 text-[11px] text-amber-100">
          <span>
            {isEn
              ? 'Google Street View may appear dimmed until Cloud Billing is enabled.'
              : 'Google Street View mungkin kelihatan gelap/bertanda air tanpa Cloud Billing.'}
          </span>
          <div className="flex items-center gap-2">
            {onHasFreeSwitch && (
              <button
                type="button"
                onClick={onHasFreeSwitch}
                className="underline font-semibold text-emerald-300 hover:text-emerald-200 whitespace-nowrap"
              >
                {isEn ? 'Free Color View' : 'Tukar ke Warna Percuma'}
              </button>
            )}
            <a
              href={externalGoogleUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-white hover:text-amber-200 whitespace-nowrap"
            >
              {isEn ? 'Open Full Color' : 'Buka Warna Penuh'}
            </a>
          </div>
        </div>
      )}

      <div className="relative flex-1 w-full min-h-[200px] bg-black filter-none opacity-100">
        <div ref={containerRef} className="w-full h-full filter-none opacity-100 mix-blend-normal" />

        {loading && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#09090D]/90 z-10">
            <Loader2 className="w-8 h-8 text-purple-400 animate-spin" />
            <p className="text-sm text-slate-200">
              {isEn ? 'Loading Google 360° Street View...' : 'Memuatkan Google 360° Street View...'}
            </p>
          </div>
        )}

        {!loading && errorMsg && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-6 text-center bg-[#09090D]/95 z-10">
            <MapPin className="w-10 h-10 text-purple-400" />
            <p className="text-sm text-slate-200 max-w-md">{errorMsg}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {onHasFreeSwitch && (
                <button
                  type="button"
                  onClick={onHasFreeSwitch}
                  className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white"
                >
                  {isEn ? 'View Free Photos' : 'Lihat Gambar Percuma'}
                </button>
              )}
              <a
                href={externalGoogleUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[44px] px-4 rounded-xl bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white flex items-center gap-2"
              >
                <ExternalLink className="w-4 h-4" />
                <span>Google Maps 360°</span>
              </a>
            </div>
          </div>
        )}
      </div>

      {/* Google Historical Capture Date Switcher */}
      {!loading && !errorMsg && dates.length > 0 && (
        <div className="shrink-0 bg-[#12101A]/98 border-t border-[#2E2547] px-3 sm:px-4 py-2 pb-safe">
          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
            <div className="shrink-0 flex items-center gap-1.5 text-[11px] font-medium text-slate-400 pr-1">
              <RotateCw className="w-3.5 h-3.5 text-purple-400" />
              <span>{isEn ? 'Date:' : 'Tarikh:'}</span>
            </div>
            {snappedDistM != null && snappedDistM > 30 && (
              <span className="shrink-0 text-[11px] text-amber-300 pr-1">{snappedDistM} m</span>
            )}
            {dates.map((item) => {
              const active = selectedPano === item.pano;
              return (
                <button
                  key={item.pano}
                  type="button"
                  onClick={() => handleSelectDate(item)}
                  className={`shrink-0 min-h-[36px] px-3 rounded-xl border text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-purple-600 border-purple-400 text-white'
                      : 'bg-[#09090D]/80 border-[#2A233A] text-slate-300 hover:border-purple-400'
                  }`}
                >
                  {item.label}
                  {item.isLatest ? (isEn ? ' · Latest' : ' · Terkini') : ''}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export const StreetViewModal: React.FC<StreetViewModalProps> = ({
  open,
  lat,
  lon,
  title,
  subtitle,
  language,
  phoneHeadingDeg = null,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<ViewerTab>('free');
  const [loadingFree, setLoadingFree] = useState(true);
  const [photos, setPhotos] = useState<StreetViewPhoto[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({x: 0, y: 0});
  const [imgLoading, setImgLoading] = useState(false);
  const [brokenIds, setBrokenIds] = useState<Set<string>>(new Set());
  const dragPanRef = useRef<{active: boolean; x: number; y: number; px: number; py: number}>({
    active: false,
    x: 0,
    y: 0,
    px: 0,
    py: 0,
  });

  const apiKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
  const hasGoogleKey = Boolean(apiKey);
  const externalGoogleUrl = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${encodeURIComponent(`${lat},${lon}`)}`;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setActiveTab('free');
    setLoadingFree(true);
    setPhotos([]);
    setSelectedIdx(0);
    setBrokenIds(new Set());
    setZoom(1);
    setPan({x: 0, y: 0});

    fetchFreeStreetView(lat, lon, language)
      .then((res) => {
        if (cancelled) return;
        const list = res.photos || [];
        setPhotos(list);
        setSelectedIdx(0);
        // Auto-switch to embedded Google 360° ONLY when no free true-color imagery is available here
        if (list.length === 0 && hasGoogleKey) {
          setActiveTab('google');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingFree(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, lat, lon, language, hasGoogleKey]);

  const usablePhotos = useMemo(
    () => photos.filter((p) => !brokenIds.has(p.id)),
    [photos, brokenIds],
  );
  const activePhoto = usablePhotos[Math.min(selectedIdx, Math.max(0, usablePhotos.length - 1))] || null;

  useEffect(() => {
    setZoom(1);
    setPan({x: 0, y: 0});
    if (activePhoto) setImgLoading(true);
  }, [activePhoto?.id]);

  if (!open) return null;

  const isEn = language === 'en';
  const proxiedActiveUrl = activePhoto
    ? `/api/street-view-image?url=${encodeURIComponent(activePhoto.url)}`
    : '';
  const sourceBadge = activePhoto ? getSourceBadge(activePhoto.source) : null;
  const phoneDir =
    phoneHeadingDeg != null && Number.isFinite(phoneHeadingDeg)
      ? cardinalDirectionFull(phoneHeadingDeg, language)
      : null;

  const goPrev = () => {
    if (usablePhotos.length <= 1) return;
    setSelectedIdx((i) => (i - 1 + usablePhotos.length) % usablePhotos.length);
  };
  const goNext = () => {
    if (usablePhotos.length <= 1) return;
    setSelectedIdx((i) => (i + 1) % usablePhotos.length);
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      {/* Top Viewer Header + Mode Switcher (Free True Color vs Google 360°) */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 bg-[#12101A]/95 border-b border-[#2E2547] pt-safe">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="text-sm font-semibold text-white truncate">{title}</h2>
            {activeTab === 'free' && sourceBadge && (
              <span className={`hidden sm:inline-flex text-[10px] font-medium px-1.5 py-0.5 rounded border shrink-0 ${sourceBadge.cls}`}>
                {sourceBadge.label}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-300 mt-0.5">
            {activeTab === 'free' && activePhoto && (
              <>
                <span className="inline-flex items-center gap-1 text-emerald-300 font-medium shrink-0">
                  <Calendar className="w-3 h-3" />
                  {formatPhotoDate(activePhoto.capturedAt, language)}
                  {selectedIdx === 0 ? (isEn ? ' · Latest' : ' · Terkini') : ''}
                </span>
                <span className="text-amber-200 shrink-0">{activePhoto.distanceM} m</span>
              </>
            )}
            {phoneDir && (
              <span className="inline-flex items-center gap-1 text-purple-200 shrink-0">
                <Compass className="w-3 h-3" />
                {phoneDir.toUpperCase()} {Math.round(phoneHeadingDeg!)}°
              </span>
            )}
            {activeTab === 'free' && !activePhoto && subtitle && (
              <span className="truncate text-slate-400">{subtitle}</span>
            )}
          </div>
        </div>

        {/* Mode Switcher Tabs + Google Maps External Link + Close */}
        <div className="flex items-center gap-1.5 shrink-0">
          <div className="flex items-center rounded-xl bg-[#09090D] border border-[#2E2547] p-0.5">
            <button
              type="button"
              onClick={() => setActiveTab('free')}
              className={`min-h-[34px] px-2.5 rounded-lg text-[11px] font-semibold whitespace-nowrap transition-colors ${
                activeTab === 'free'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              {isEn ? `Free (${usablePhotos.length})` : `Percuma (${usablePhotos.length})`}
            </button>
            {hasGoogleKey && (
              <button
                type="button"
                onClick={() => setActiveTab('google')}
                className={`min-h-[34px] px-2.5 rounded-lg text-[11px] font-semibold whitespace-nowrap transition-colors ${
                  activeTab === 'google'
                    ? 'bg-purple-600 text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Google 360°
              </button>
            )}
          </div>

          <a
            href={externalGoogleUrl}
            target="_blank"
            rel="noopener noreferrer"
            title={isEn ? 'Open full true-color Google Maps 360°' : 'Buka Google Maps 360° warna penuh'}
            className="min-h-[38px] px-2.5 rounded-xl bg-[#1C1829] border border-[#2E2547] hover:border-purple-400 text-[11px] font-medium text-purple-200 flex items-center gap-1"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Google Maps</span>
          </a>

          <button
            type="button"
            onClick={onClose}
            aria-label={isEn ? 'Close' : 'Tutup'}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-white/10 hover:bg-white/20 text-white"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* TAB 1: Free True-Color Street View (Panoramax / KartaView / Wikimedia) */}
      {activeTab === 'free' && (
        <>
          <div className="relative flex-1 w-full min-h-[240px] overflow-hidden bg-black filter-none opacity-100">
            {loadingFree && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#09090D] z-20">
                <Loader2 className="w-8 h-8 text-emerald-400 animate-spin" />
                <p className="text-sm text-slate-200 text-center px-4">
                  {isEn
                    ? 'Checking free true-color imagery (Panoramax / KartaView)...'
                    : 'Mencari gambar warna sebenar percuma (Panoramax / KartaView)...'}
                </p>
              </div>
            )}

            {!loadingFree && !activePhoto && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-6 text-center bg-[#09090D] z-20">
                <MapPin className="w-10 h-10 text-purple-400" />
                <p className="text-sm text-slate-200 max-w-md">
                  {isEn
                    ? 'No free open street photo found at this spot.'
                    : 'Tiada gambar jalan terbuka percuma ditemui di lokasi ini.'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {hasGoogleKey && (
                    <button
                      type="button"
                      onClick={() => setActiveTab('google')}
                      className="min-h-[44px] px-4 rounded-xl bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white"
                    >
                      {isEn ? 'Open Google 360°' : 'Buka Google 360°'}
                    </button>
                  )}
                  <a
                    href={externalGoogleUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[44px] px-4 rounded-xl bg-[#1C1829] border border-[#2E2547] hover:border-purple-400 text-xs font-medium text-purple-200 flex items-center gap-2"
                  >
                    <ExternalLink className="w-4 h-4" />
                    <span>Google Maps 360°</span>
                  </a>
                </div>
              </div>
            )}

            {!loadingFree && activePhoto && activePhoto.is360 && (
              <EquirectangularCanvasViewer
                proxiedUrl={proxiedActiveUrl}
                alt={activePhoto.title || title}
                zoom={zoom}
                onZoomChange={setZoom}
              />
            )}

            {!loadingFree && activePhoto && !activePhoto.is360 && (
              <div
                className="relative w-full h-full flex items-center justify-center overflow-hidden bg-black touch-none select-none cursor-grab active:cursor-grabbing filter-none opacity-100"
                onPointerDown={(e) => {
                  dragPanRef.current = {active: true, x: e.clientX, y: e.clientY, px: pan.x, py: pan.y};
                  (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                }}
                onPointerMove={(e) => {
                  if (!dragPanRef.current.active || zoom <= 1.01) return;
                  setPan({
                    x: dragPanRef.current.px + (e.clientX - dragPanRef.current.x),
                    y: dragPanRef.current.py + (e.clientY - dragPanRef.current.y),
                  });
                }}
                onPointerUp={() => {
                  dragPanRef.current.active = false;
                }}
                onPointerCancel={() => {
                  dragPanRef.current.active = false;
                }}
              >
                <img
                  key={activePhoto.id}
                  src={proxiedActiveUrl}
                  alt={activePhoto.title || title}
                  onLoad={() => setImgLoading(false)}
                  onError={() => {
                    setImgLoading(false);
                    setBrokenIds((prev) => {
                      const next = new Set(prev);
                      next.add(activePhoto.id);
                      return next;
                    });
                  }}
                  draggable={false}
                  className="max-w-full max-h-full w-full h-full object-contain filter-none opacity-100 mix-blend-normal transition-transform duration-100"
                  style={{transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`}}
                />
                {imgLoading && (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35">
                    <Loader2 className="w-7 h-7 text-purple-300 animate-spin" />
                  </div>
                )}
              </div>
            )}

            {!loadingFree && activePhoto && usablePhotos.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={goPrev}
                  aria-label={isEn ? 'Previous view' : 'Pandangan sebelumnya'}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 z-10 min-h-[46px] min-w-[46px] flex items-center justify-center rounded-full bg-[#09090D]/80 border border-white/25 text-white hover:bg-purple-600/80"
                >
                  <ChevronLeft className="w-6 h-6" />
                </button>
                <button
                  type="button"
                  onClick={goNext}
                  aria-label={isEn ? 'Next view' : 'Pandangan seterusnya'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 z-10 min-h-[46px] min-w-[46px] flex items-center justify-center rounded-full bg-[#09090D]/80 border border-white/25 text-white hover:bg-purple-600/80"
                >
                  <ChevronRight className="w-6 h-6" />
                </button>
              </>
            )}

            {!loadingFree && activePhoto && (
              <div className="absolute right-3 bottom-3 z-10 flex items-center gap-1 rounded-xl bg-[#09090D]/80 border border-white/20 p-1 backdrop-blur-md">
                <button
                  type="button"
                  onClick={() => {
                    const next = Math.max(1, Number((zoom - 0.35).toFixed(2)));
                    setZoom(next);
                    if (next <= 1) setPan({x: 0, y: 0});
                  }}
                  aria-label="Zoom out"
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-white hover:bg-white/15"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setZoom(1);
                    setPan({x: 0, y: 0});
                  }}
                  aria-label={isEn ? 'Reset zoom' : 'Set semula zoom'}
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-200 hover:bg-white/15"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(3, Number((z + 0.35).toFixed(2))))}
                  aria-label="Zoom in"
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-white hover:bg-white/15"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
            )}

            {!loadingFree && activePhoto && (
              <div className="absolute left-3 bottom-3 z-10 max-w-[60vw] rounded-lg bg-[#09090D]/75 px-2 py-1 text-[10px] text-slate-200 truncate border border-white/15">
                {activePhoto.source === 'panoramax'
                  ? 'Panoramax'
                  : activePhoto.source === 'kartaview'
                    ? 'KartaView'
                    : 'Wikimedia Commons'}{' '}
                · {activePhoto.author} · {activePhoto.license}
              </div>
            )}
          </div>

          {!loadingFree && usablePhotos.length > 0 && (
            <div className="shrink-0 bg-[#12101A]/98 border-t border-[#2E2547] px-3 sm:px-4 py-2 pb-safe">
              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
                {usablePhotos.map((item, idx) => {
                  const active = activePhoto?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedIdx(idx)}
                      className={`shrink-0 flex items-center gap-2 rounded-xl p-1.5 pr-2.5 border transition-colors ${
                        active
                          ? 'bg-emerald-600/30 border-emerald-400 text-white'
                          : 'bg-[#09090D]/90 border-[#2A233A] text-slate-300 hover:border-purple-400/70'
                      }`}
                    >
                      <img
                        src={`/api/street-view-image?url=${encodeURIComponent(item.thumbUrl)}`}
                        alt=""
                        loading="lazy"
                        className="w-11 h-8 rounded-lg object-cover shrink-0 bg-[#1C1829] filter-none opacity-100"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.visibility = 'hidden';
                        }}
                      />
                      <div className="text-left leading-tight">
                        <div className="text-[11px] font-semibold whitespace-nowrap">
                          {formatPhotoDate(item.capturedAt, language)}
                          {idx === 0 ? (isEn ? ' · Latest' : ' · Terkini') : ''}
                        </div>
                        <div className="text-[10px] text-slate-400 whitespace-nowrap">
                          {item.is360 ? '360° · ' : ''}
                          {item.distanceM} m · {item.source === 'panoramax' ? 'Panoramax' : item.source === 'kartaview' ? 'KartaView' : 'Wiki'}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}

      {/* TAB 2: Embedded Google Maps 360° Street View (connects directly; auto-used when free photos aren't available) */}
      {activeTab === 'google' && hasGoogleKey && (
        <APIProvider
          apiKey={apiKey}
          language={isEn ? 'en' : 'ms'}
          region="MY"
          libraries={['streetView']}
        >
          <GoogleStreetViewInner
            lat={lat}
            lon={lon}
            language={language}
            externalGoogleUrl={externalGoogleUrl}
            onHasFreeSwitch={usablePhotos.length > 0 ? () => setActiveTab('free') : undefined}
          />
        </APIProvider>
      )}
    </div>
  );
};
