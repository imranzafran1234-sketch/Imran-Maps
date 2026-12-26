import React from 'react';
import type {AppLanguage, CompassMode} from '../types/navigation';
import {cardinalDirection, cardinalDirectionFull} from '../utils/geo';
import {getStrings} from '../utils/i18n';

interface CompassControlProps {
  bearing: number;
  gpsHeading: number | null;
  compassMode: CompassMode;
  language: AppLanguage;
  onToggleMode: () => void;
  needsPermission?: boolean;
  onRequestPermission?: () => void;
}

export const CompassControl: React.FC<CompassControlProps> = ({
  bearing,
  gpsHeading,
  compassMode,
  language,
  onToggleMode,
  needsPermission = false,
  onRequestPermission,
}) => {
  const s = getStrings(language);
  // True clockwise azimuth: Utara=0°, Timur=90°, Selatan=180°, Barat=270°
  const normalizedMapBearing = ((bearing % 360) + 360) % 360;
  const displayAngle =
    gpsHeading != null && Number.isFinite(gpsHeading)
      ? ((gpsHeading % 360) + 360) % 360
      : normalizedMapBearing;
  // Dial needle: red U/N tip MUST always point toward real North relative to phone/map heading
  const dialRotation =
    compassMode === 'heading-up' ? -displayAngle : -normalizedMapBearing;
  const dirs = s.compassDirs;
  const cardinal = cardinalDirection(displayAngle, language);
  const fullCardinal = cardinalDirectionFull(displayAngle, language);

  return (
    <button
      type="button"
      onClick={() => {
        if (needsPermission && onRequestPermission) {
          onRequestPermission();
        }
        onToggleMode();
      }}
      title={`${compassMode === 'heading-up' ? s.headingUp : s.northUp} · ${fullCardinal.toUpperCase()} (${Math.round(displayAngle)}°)`}
      aria-label={`${compassMode === 'heading-up' ? s.headingUp : s.northUp} — ${Math.round(displayAngle)}° ${fullCardinal}`}
      className="group flex flex-col items-center justify-center rounded-2xl bg-[#12101A]/90 border border-[#2E2547] backdrop-blur-md p-1.5 min-h-[58px] min-w-[54px] shadow-lg shadow-black/40 hover:border-purple-500/70 active:scale-95 transition-all"
    >
      <div className="relative w-10 h-10 flex items-center justify-center">
        <svg
          viewBox="0 0 44 44"
          className="w-10 h-10 transition-transform duration-150"
          style={{transform: `rotate(${dialRotation}deg)`}}
        >
          <circle cx="22" cy="22" r="20" fill="#09090D" stroke="#3B315A" strokeWidth="1.2" />
          <text x="22" y="9" textAnchor="middle" fill="#EF4444" fontSize="7" fontWeight="700">
            {dirs.n}
          </text>
          <text x="22" y="40" textAnchor="middle" fill="#94A3B8" fontSize="6.5" fontWeight="600">
            {dirs.s}
          </text>
          <text x="38" y="24.5" textAnchor="middle" fill="#94A3B8" fontSize="6.5" fontWeight="600">
            {dirs.e}
          </text>
          <text x="6" y="24.5" textAnchor="middle" fill="#94A3B8" fontSize="6.5" fontWeight="600">
            {dirs.w}
          </text>
          <path d="M22 12L25.5 22H18.5L22 12Z" fill="#EF4444" />
          <path d="M22 32L25.5 22H18.5L22 32Z" fill="#C4B5FD" />
          <circle cx="22" cy="22" r="2" fill="#09090D" />
        </svg>
      </div>
      <div className="flex items-center gap-1 mt-0.5 text-[10px] font-mono tabular-nums text-purple-200/90 leading-none">
        <span>{Math.round(displayAngle)}°</span>
        <span className="text-purple-400 font-semibold">{cardinal}</span>
      </div>
      <span className="text-[9px] text-slate-400 leading-none mt-1 whitespace-nowrap">
        {compassMode === 'heading-up' ? 'HDG' : 'N-UP'}
      </span>
    </button>
  );
};
