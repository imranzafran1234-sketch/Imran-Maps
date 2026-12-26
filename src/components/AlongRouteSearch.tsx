import React, {useCallback, useEffect, useState} from 'react';
import {
  Clock,
  Coffee,
  Cross,
  DoorOpen,
  Fuel,
  BedDouble,
  Loader2,
  Navigation,
  Plane,
  Search,
  ShoppingBag,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type {AlongRoutePlace, AppLanguage} from '../types/navigation';
import {searchAlongRoute, type AlongRouteCategory} from '../utils/api';
import {formatDistance} from '../utils/geo';
import {formatOpeningHoursBadge} from '../utils/openingHours';
import {PlaceThumbnail} from './PlaceThumbnail';

interface AlongRouteSearchProps {
  open: boolean;
  upcomingCoords: Array<[number, number]>;
  language: AppLanguage;
  onSelectPlace: (place: AlongRoutePlace) => void;
  onClose: () => void;
}

const CATEGORIES: Array<{
  id: Exclude<AlongRouteCategory, 'text'>;
  ms: string;
  en: string;
  Icon: React.ComponentType<{className?: string}>;
}> = [
  {id: 'toilet', ms: 'Tandas', en: 'Toilet', Icon: DoorOpen},
  {id: 'rest_area', ms: 'R&R / Berhenti', en: 'Rest Area', Icon: Coffee},
  {id: 'fuel', ms: 'Stesen Minyak', en: 'Petrol', Icon: Fuel},
  {id: 'restaurant', ms: 'Kedai Makan', en: 'Food', Icon: UtensilsCrossed},
  {id: 'hotel', ms: 'Hotel', en: 'Hotel', Icon: BedDouble},
  {id: 'hospital', ms: 'Hospital', en: 'Hospital', Icon: Cross},
  {id: 'mall', ms: 'Mall / Kedai', en: 'Mall / Shop', Icon: ShoppingBag},
  {id: 'airport', ms: 'Airport', en: 'Airport', Icon: Plane},
];

export const AlongRouteSearch: React.FC<AlongRouteSearchProps> = ({
  open,
  upcomingCoords,
  language,
  onSelectPlace,
  onClose,
}) => {
  const [selectedCat, setSelectedCat] = useState<AlongRouteCategory | null>(null);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<AlongRoutePlace[]>([]);
  const [hasSearched, setHasSearched] = useState(false);

  const runSearch = useCallback(
    async (category: AlongRouteCategory, textQuery = '') => {
      if (upcomingCoords.length < 2) {
        setResults([]);
        setHasSearched(true);
        return;
      }
      setSelectedCat(category);
      setLoading(true);
      setHasSearched(true);
      try {
        const items = await searchAlongRoute(category, upcomingCoords, language, textQuery);
        setResults(items);
      } finally {
        setLoading(false);
      }
    },
    [upcomingCoords, language],
  );

  useEffect(() => {
    if (!open) {
      setResults([]);
      setHasSearched(false);
      setSelectedCat(null);
      setQuery('');
    }
  }, [open]);

  if (!open) return null;

  const isEn = language === 'en';

  return (
    <div
      className="fixed inset-x-0 top-[96px] sm:top-[108px] z-40 px-3 sm:px-4 pointer-events-none"
      role="dialog"
      aria-label={isEn ? 'Search along route' : 'Cari di sepanjang laluan'}
    >
      <div className="pointer-events-auto max-w-2xl mx-auto rounded-2xl bg-[#12101A]/98 border border-purple-500/50 backdrop-blur-xl shadow-2xl shadow-black/80 overflow-hidden">
        {/* Header + Free-text search bar */}
        <div className="p-3 border-b border-[#2A233A] flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-purple-300 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && query.trim().length >= 2) {
                  e.preventDefault();
                  void runSearch('text', query.trim());
                }
              }}
              placeholder={
                isEn
                  ? 'Search along route: toilet, R&R, petrol, hotel...'
                  : 'Cari sepanjang laluan: tandas, R&R, minyak, hotel...'
              }
              className="w-full min-h-[42px] rounded-xl bg-[#09090D] border border-[#2E2547] focus:border-purple-400 pl-9 pr-3 text-sm text-white placeholder:text-slate-400 outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              if (query.trim().length >= 2) {
                void runSearch('text', query.trim());
              }
            }}
            className="min-h-[42px] px-3 rounded-xl bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white shrink-0"
          >
            {isEn ? 'Find' : 'Cari'}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={isEn ? 'Close' : 'Tutup'}
            className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl bg-white/5 hover:bg-white/10 text-slate-300 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Category Buttons */}
        <div className="flex items-center gap-1.5 overflow-x-auto px-3 py-2.5 bg-[#09090D]/60 border-b border-[#2A233A] no-scrollbar">
          {CATEGORIES.map(({id, ms, en, Icon}) => {
            const active = selectedCat === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => void runSearch(id, '')}
                className={`shrink-0 min-h-[38px] px-3 rounded-xl border text-xs font-medium flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-purple-600 border-purple-400 text-white'
                    : 'bg-[#1C1829] border-[#2E2547] text-slate-200 hover:border-purple-400'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{isEn ? en : ms}</span>
              </button>
            );
          })}
        </div>

        {/* Results */}
        <div className="max-h-[46dvh] overflow-y-auto divide-y divide-[#2A233A]">
          {loading && (
            <div className="flex items-center justify-center gap-2 py-6 text-xs text-purple-300">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{isEn ? 'Searching ahead on your route...' : 'Mencari di sepanjang laluan...'}</span>
            </div>
          )}

          {!loading && hasSearched && results.length === 0 && (
            <div className="px-4 py-6 text-center text-xs text-slate-400">
              {isEn
                ? 'No matching places found along your upcoming route.'
                : 'Tiada lokasi ditemui di sepanjang laluan hadapan anda.'}
            </div>
          )}

          {!loading && !hasSearched && (
            <div className="px-4 py-4 text-center text-xs text-slate-400">
              {isEn
                ? 'Pick a category above or type what you need ahead.'
                : 'Pilih kategori di atas atau taip tempat yang anda mahu cari di hadapan.'}
            </div>
          )}

          {!loading &&
            results.map((item) => {
              const badge = formatOpeningHoursBadge(item.openingHours, language);
              return (
                <div
                  key={item.id}
                  className="px-3 py-2.5 flex items-center gap-3 hover:bg-purple-600/12 transition-colors"
                >
                  <PlaceThumbnail
                    place={item}
                    language={language}
                    fetchLive={false}
                    className="w-14 h-11 rounded-lg"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-white truncate">{item.name}</div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-300 mt-0.5">
                      <span className="font-mono text-purple-300">
                        {formatDistance(item.distanceAheadM, language)}{' '}
                        {isEn ? 'ahead' : 'di hadapan'}
                      </span>
                      {item.detourM > 80 && (
                        <span className="text-slate-400">
                          +{formatDistance(item.detourM, language)} {isEn ? 'off route' : 'simpang'}
                        </span>
                      )}
                    </div>
                    {badge && (
                      <div className="mt-1 flex items-center gap-1.5 text-[11px]">
                        <Clock className="w-3 h-3 shrink-0 text-slate-400" />
                        <span
                          className={`font-semibold ${
                            badge.tone === 'open'
                              ? 'text-emerald-300'
                              : badge.tone === 'closed'
                                ? 'text-rose-300'
                                : 'text-slate-300'
                          }`}
                        >
                          {badge.statusText}
                        </span>
                        {badge.detailText && (
                          <span className="text-slate-400">· {badge.detailText}</span>
                        )}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectPlace(item)}
                    className="min-h-[42px] px-3 rounded-xl bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white flex items-center gap-1.5 shrink-0"
                  >
                    <Navigation className="w-3.5 h-3.5 fill-current" />
                    <span>{isEn ? 'Go' : 'Singgah'}</span>
                  </button>
                </div>
              );
            })}
        </div>
      </div>
    </div>
  );
};
