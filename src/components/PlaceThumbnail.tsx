import React, {useEffect, useState} from 'react';
import {
  BedDouble,
  Coffee,
  Cross,
  DoorOpen,
  Fuel,
  MapPin,
  Plane,
  ShoppingBag,
  Store,
  UtensilsCrossed,
} from 'lucide-react';
import type {AppLanguage, PlaceResult} from '../types/navigation';
import {fetchPlacePhoto} from '../utils/api';
import {
  classifyPlacePhotoCategory,
  getFallbackPlacePhoto,
  getPlaceCategoryLabel,
  type PlacePhotoCategory,
} from '../utils/placePhotos';

interface PlaceThumbnailProps {
  place: PlaceResult;
  language: AppLanguage;
  fetchLive?: boolean;
  className?: string;
  onAttribution?: (attribution: string | null) => void;
}

const CATEGORY_BADGE_META: Record<
  PlacePhotoCategory,
  {Icon: React.ComponentType<{className?: string}>; colorClass: string}
> = {
  restaurant: {Icon: UtensilsCrossed, colorClass: 'text-amber-300 border-amber-400/50'},
  mall: {Icon: ShoppingBag, colorClass: 'text-fuchsia-300 border-fuchsia-400/50'},
  shop: {Icon: Store, colorClass: 'text-purple-200 border-purple-400/50'},
  airport: {Icon: Plane, colorClass: 'text-sky-300 border-sky-400/50'},
  hotel: {Icon: BedDouble, colorClass: 'text-indigo-200 border-indigo-400/50'},
  fuel: {Icon: Fuel, colorClass: 'text-emerald-300 border-emerald-400/50'},
  hospital: {Icon: Cross, colorClass: 'text-rose-300 border-rose-400/50'},
  toilet: {Icon: DoorOpen, colorClass: 'text-cyan-300 border-cyan-400/50'},
  rest_area: {Icon: Coffee, colorClass: 'text-orange-300 border-orange-400/50'},
  landmark: {Icon: MapPin, colorClass: 'text-violet-300 border-violet-400/50'},
};

/**
 * Displays a crisp local category thumbnail immediately (zero broken frames or layout shift),
 * overlays a distinct category logo badge, and optionally upgrades to a real Wikimedia/Wikipedia photo.
 */
export const PlaceThumbnail: React.FC<PlaceThumbnailProps> = ({
  place,
  language,
  fetchLive = false,
  className = 'w-12 h-9 rounded-xl',
  onAttribution,
}) => {
  const category = classifyPlacePhotoCategory(place);
  const fallbackSrc = getFallbackPlacePhoto(place);
  const categoryLabel = getPlaceCategoryLabel(place, language);
  const badgeMeta = CATEGORY_BADGE_META[category];
  const BadgeIcon = badgeMeta.Icon;

  const [liveSrc, setLiveSrc] = useState<string | null>(null);
  const [liveLoaded, setLiveLoaded] = useState(false);

  useEffect(() => {
    setLiveSrc(null);
    setLiveLoaded(false);
    onAttribution?.(null);

    if (!fetchLive) return;
    let cancelled = false;

    fetchPlacePhoto({name: place.name, lat: place.lat, lon: place.lon}, language)
      .then((res) => {
        if (cancelled || !res.available || !res.url) return;
        const candidate = res.url;
        const img = new Image();
        img.referrerPolicy = 'no-referrer';
        img.onload = () => {
          if (cancelled) return;
          setLiveSrc(candidate);
          setLiveLoaded(true);
          onAttribution?.(res.attribution || null);
        };
        img.onerror = () => {
          if (!cancelled) onAttribution?.(null);
        };
        img.src = candidate;
      })
      .catch(() => {
        if (!cancelled) onAttribution?.(null);
      });

    return () => {
      cancelled = true;
    };
  }, [fetchLive, place.id, place.name, place.lat, place.lon, language, onAttribution]);

  return (
    <div
      className={`relative overflow-hidden shrink-0 bg-[#1C1829] border border-[#2E2547] ${className}`}
    >
      <img
        src={fallbackSrc}
        alt={`${place.name} — ${categoryLabel}`}
        loading="lazy"
        className="w-full h-full object-cover"
      />
      {liveSrc && liveLoaded && (
        <img
          src={liveSrc}
          alt={place.name}
          referrerPolicy="no-referrer"
          onError={() => {
            setLiveSrc(null);
            setLiveLoaded(false);
            onAttribution?.(null);
          }}
          className="absolute inset-0 w-full h-full object-cover transition-opacity duration-300 opacity-100"
        />
      )}
      <div
        title={categoryLabel}
        aria-hidden="true"
        className={`absolute bottom-1 left-1 flex items-center justify-center w-5 h-5 rounded-md bg-[#09090D]/88 border backdrop-blur-sm shadow-sm shadow-black/70 ${badgeMeta.colorClass}`}
      >
        <BadgeIcon className="w-3 h-3 stroke-[2.25]" />
      </div>
    </div>
  );
};
