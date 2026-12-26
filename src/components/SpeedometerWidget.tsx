import React from 'react';
import {Navigation2} from 'lucide-react';
import type {AppLanguage, LiveGpsState} from '../types/navigation';
import {getStrings} from '../utils/i18n';

interface SpeedometerWidgetProps {
  gps: LiveGpsState;
  language: AppLanguage;
  compact?: boolean;
}

export const SpeedometerWidget: React.FC<SpeedometerWidgetProps> = ({gps, language, compact = false}) => {
  const s = getStrings(language);
  const speedDisplay = gps.speedKmh != null && Number.isFinite(gps.speedKmh) ? Math.round(gps.speedKmh) : '--';
  const avgDisplay = gps.avgSpeedKmh != null && Number.isFinite(gps.avgSpeedKmh) ? Math.round(gps.avgSpeedKmh) : '--';
  const maxDisplay = gps.maxSpeedKmh != null && Number.isFinite(gps.maxSpeedKmh) ? Math.round(gps.maxSpeedKmh) : '--';

  const statusLabel =
    gps.status === 'active'
      ? s.gpsActive
      : gps.status === 'approximate'
        ? s.gpsApproximate
        : gps.status === 'denied'
          ? s.gpsDenied
          : gps.status === 'unavailable'
            ? s.gpsUnavailable
            : s.gpsSearching;

  const statusColor =
    gps.status === 'active'
      ? 'text-emerald-400'
      : gps.status === 'approximate'
        ? 'text-cyan-300'
        : gps.status === 'denied' || gps.status === 'unavailable'
          ? 'text-amber-400'
          : 'text-purple-300';

  if (compact) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl bg-[#12101A]/92 border border-[#2E2547] backdrop-blur-md px-3 py-2 min-w-[74px] shadow-lg shadow-black/45">
        <span className="font-mono tabular-nums text-2xl font-semibold text-white leading-none">
          {speedDisplay}
        </span>
        <span className="text-[10px] text-purple-300 mt-1 leading-none">{s.unitKmh}</span>
        <span className={`text-[9px] mt-1 leading-none truncate max-w-[72px] ${statusColor}`}>
          {gps.status === 'active' ? 'GPS' : gps.status === 'approximate' ? 'IP' : '--'}
        </span>
      </div>
    );
  }

  return (
    <div className="rounded-2xl bg-[#12101A]/92 border border-[#2E2547] backdrop-blur-md p-3 min-w-[146px] shadow-lg shadow-black/45">
      <div className="flex items-end justify-between gap-3">
        <div>
          <span className="font-mono tabular-nums text-3xl font-semibold text-white leading-none">
            {speedDisplay}
          </span>
          <span className="ml-1 text-xs text-purple-300">{s.unitKmh}</span>
        </div>
        <Navigation2
          className={`w-4 h-4 shrink-0 ${statusColor}`}
          aria-hidden="true"
        />
      </div>

      <div className="mt-2 pt-2 border-t border-[#2A233A] flex items-center justify-between gap-3 text-[11px] text-slate-400">
        <span>
          {s.avgSpeed}{' '}
          <strong className="font-mono tabular-nums text-slate-200 font-medium">{avgDisplay}</strong>
        </span>
        <span>
          {s.maxSpeed}{' '}
          <strong className="font-mono tabular-nums text-slate-200 font-medium">{maxDisplay}</strong>
        </span>
      </div>

      <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px]">
        <span className={statusColor}>{statusLabel}</span>
        {gps.accuracy != null && (
          <span className="font-mono tabular-nums text-slate-500">±{Math.round(gps.accuracy)}m</span>
        )}
      </div>
      {gps.lat != null && gps.lon != null && (
        <div className="mt-0.5 font-mono tabular-nums text-[10px] text-slate-500">
          {gps.lat.toFixed(4)}, {gps.lon.toFixed(4)}
        </div>
      )}
    </div>
  );
};
