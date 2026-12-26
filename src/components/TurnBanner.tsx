import React, {useMemo} from 'react';
import {
  AlertTriangle,
  ArrowUp,
  ArrowUpLeft,
  ArrowUpRight,
  CornerUpLeft,
  CornerUpRight,
  Eye,
  Flag,
  GitBranch,
  PictureInPicture2,
  RotateCcw,
  Search,
  TrafficCone,
  Undo2,
  X,
} from 'lucide-react';
import type {AppLanguage, RouteLaneInfo, RouteStep} from '../types/navigation';
import {
  buildMiniRoutePreviewSvgData,
  cardinalDirectionFull,
  formatDistance,
  getStepOutgoingBearing,
  resolveTrueStepModifier,
} from '../utils/geo';
import {getStrings} from '../utils/i18n';
import {buildStepInstruction, describeRecommendedLane} from '../utils/voiceEngine';

interface TurnBannerProps {
  step: RouteStep | null;
  nextStep: RouteStep | null;
  stepVertexIdx?: number;
  nextStepVertexIdx?: number;
  routeCoords?: Array<[number, number]>;
  distanceToTurn: number | null;
  approachingSignalDistance: number | null;
  language: AppLanguage;
  onStop: () => void;
  onOpenAlongRouteSearch?: () => void;
  onTogglePip?: () => void;
  pipActive?: boolean;
  pipSupported?: boolean;
  onOpenStreetView?: () => void;
}

function FallbackManeuverIcon({
  step,
  routeCoords,
  stepVertexIdx,
}: {
  step: RouteStep;
  routeCoords?: Array<[number, number]>;
  stepVertexIdx?: number;
}) {
  const type = (step.type || '').toLowerCase();
  const mod = resolveTrueStepModifier(step, routeCoords, stepVertexIdx);
  const cls = 'w-8 h-8 text-white';

  if (type === 'arrive') return <Flag className={cls} />;
  if (mod.includes('uturn') || type === 'uturn') return <Undo2 className={cls} />;
  if (type === 'roundabout' || type === 'rotary') return <RotateCcw className={cls} />;
  if (type === 'fork' || type === 'off ramp') return <GitBranch className={cls} />;
  if (mod === 'slight left') return <ArrowUpLeft className={cls} />;
  if (mod === 'slight right') return <ArrowUpRight className={cls} />;
  if (mod.includes('left')) return <CornerUpLeft className={cls} />;
  if (mod.includes('right')) return <CornerUpRight className={cls} />;
  return <ArrowUp className={cls} />;
}

/**
 * Renders the REAL local route geometry rotated heading-up around the maneuver point,
 * matching the actual bend, turn, U-turn, or destination pin shown on the map.
 */
function RealRouteMiniGraphic({
  step,
  routeCoords,
  stepVertexIdx,
}: {
  step: RouteStep;
  routeCoords?: Array<[number, number]>;
  stepVertexIdx?: number;
}) {
  const type = (step.type || '').toLowerCase();
  const isArrive = type === 'arrive';

  const preview = useMemo(
    () => buildMiniRoutePreviewSvgData(routeCoords, step.location, isArrive, stepVertexIdx),
    [routeCoords, step.location, isArrive, stepVertexIdx],
  );

  if (!preview || (!preview.incomingPath && !preview.outgoingPath)) {
    return <FallbackManeuverIcon step={step} routeCoords={routeCoords} stepVertexIdx={stepVertexIdx} />;
  }

  return (
    <svg
      viewBox="0 0 56 56"
      className="w-12 h-12"
      aria-hidden="true"
      focusable="false"
    >
      {/* Subtle incoming approach road */}
      {preview.incomingPath && (
        <path
          d={preview.incomingPath}
          fill="none"
          stroke="rgba(226,232,240,0.48)"
          strokeWidth={4.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {/* Bright real outgoing road curve / turn */}
      {preview.outgoingPath && (
        <path
          d={preview.outgoingPath}
          fill="none"
          stroke="#FFFFFF"
          strokeWidth={5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {/* Pivot junction marker */}
      <circle cx={preview.pivotX} cy={preview.pivotY} r={2.4} fill="#E9D5FF" opacity={0.9} />
      {/* Real destination pin OR directional arrow head matching outgoing road tangent */}
      {preview.isArrive ? (
        <g transform={`translate(${preview.endX}, ${preview.endY})`}>
          <circle r={6} fill="#F43F5E" stroke="#FFFFFF" strokeWidth={2} />
          <circle r={2} fill="#FFFFFF" />
        </g>
      ) : (
        <polygon points={preview.arrowPoints} fill="#FFFFFF" />
      )}
    </svg>
  );
}

function LaneDirectionIcon({lane}: {lane: RouteLaneInfo}) {
  const inds = lane.indications.length > 0 ? lane.indications : ['straight'];
  const cls = 'w-4 h-4';
  const primary = inds[0];
  if (primary.includes('uturn')) return <Undo2 className={cls} />;
  if (primary === 'sharp left' || primary === 'left') return <CornerUpLeft className={cls} />;
  if (primary === 'sharp right' || primary === 'right') return <CornerUpRight className={cls} />;
  if (primary === 'slight left') return <ArrowUpLeft className={cls} />;
  if (primary === 'slight right') return <ArrowUpRight className={cls} />;
  return <ArrowUp className={cls} />;
}

export const TurnBanner: React.FC<TurnBannerProps> = ({
  step,
  nextStep,
  stepVertexIdx,
  nextStepVertexIdx,
  routeCoords,
  distanceToTurn,
  approachingSignalDistance,
  language,
  onStop,
  onOpenAlongRouteSearch,
  onTogglePip,
  pipActive = false,
  pipSupported = false,
  onOpenStreetView,
}) => {
  const s = getStrings(language);
  if (!step) return null;

  const instruction = buildStepInstruction(step, language, routeCoords, stepVertexIdx);
  const nextInstruction = nextStep ? buildStepInstruction(nextStep, language, routeCoords, nextStepVertexIdx) : null;
  const mod = resolveTrueStepModifier(step, routeCoords, stepVertexIdx);
  const outgoingBearing = step.type === 'arrive' ? null : getStepOutgoingBearing(step, routeCoords, stepVertexIdx);
  const outgoingDirLabel =
    outgoingBearing != null ? cardinalDirectionFull(outgoingBearing, language) : null;
  const isSharpTurn = mod.includes('sharp');
  const showWarning = isSharpTurn || step.type === 'end of road';
  const hasQuickActions = Boolean(onOpenAlongRouteSearch || (onTogglePip && pipSupported) || onOpenStreetView);
  const isEn = language === 'en';
  const laneHint = describeRecommendedLane(step, language);
  const showLanes = Array.isArray(step.lanes) && step.lanes.length >= 2 && Boolean(laneHint);

  return (
    <div className="w-full max-w-2xl mx-auto rounded-2xl bg-[#12101A]/95 border border-purple-500/45 backdrop-blur-xl shadow-2xl shadow-black/60 overflow-hidden">
      <div className="flex items-center gap-3 px-3.5 py-2.5">
        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-purple-600 shadow-inner shadow-purple-300/30">
          <RealRouteMiniGraphic step={step} routeCoords={routeCoords} stepVertexIdx={stepVertexIdx} />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="font-mono tabular-nums text-2xl font-semibold text-white leading-none">
              {formatDistance(distanceToTurn ?? step.distance, language)}
            </span>
            {outgoingDirLabel && outgoingBearing != null && (
              <span className="text-[11px] font-semibold text-amber-200 uppercase whitespace-nowrap">
                → {outgoingDirLabel} ({Math.round(outgoingBearing)}°)
              </span>
            )}
            {step.ref && (
              <span className="text-xs font-mono text-purple-300 truncate">{step.ref}</span>
            )}
          </div>
          <p className="mt-1 text-sm sm:text-base font-medium text-slate-100 leading-snug line-clamp-2">
            {instruction}
          </p>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onOpenAlongRouteSearch && (
            <button
              type="button"
              onClick={onOpenAlongRouteSearch}
              aria-label={isEn ? 'Search along route' : 'Cari sepanjang laluan'}
              title={isEn ? 'Search along route' : 'Cari sepanjang laluan'}
              className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl bg-[#1C1829] hover:bg-purple-600/35 border border-purple-500/40 text-purple-200 transition-colors"
            >
              <Search className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onStop}
            aria-label={s.stopNavigation}
            className="min-h-[42px] min-w-[42px] flex items-center justify-center rounded-xl bg-red-600/20 hover:bg-red-600/35 border border-red-500/40 text-red-200 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {showLanes && step.lanes && laneHint && (
        <div className="flex items-center gap-2.5 px-3.5 py-2 bg-[#161224]/95 border-t border-purple-500/25">
          <div className="flex items-center gap-1 shrink-0" aria-label={laneHint}>
            {step.lanes.map((lane, idx) => (
              <div
                key={idx}
                className={`flex h-7 w-7 items-center justify-center rounded-md border ${
                  lane.valid
                    ? 'bg-purple-600/40 border-purple-300/80 text-white shadow-sm shadow-purple-500/30'
                    : 'bg-white/[0.03] border-white/10 text-slate-500 opacity-60'
                }`}
              >
                <LaneDirectionIcon lane={lane} />
              </div>
            ))}
          </div>
          <span className="text-xs font-medium text-purple-100 leading-tight">
            {laneHint.charAt(0).toUpperCase() + laneHint.slice(1)}
          </span>
        </div>
      )}

      {(nextInstruction || approachingSignalDistance != null || showWarning || hasQuickActions) && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3.5 py-2 bg-[#09090D]/75 border-t border-[#2A233A] text-xs">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-w-0 flex-1">
            {approachingSignalDistance != null && (
              <span className="flex items-center gap-1.5 text-amber-300 font-medium">
                <TrafficCone className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {s.approachingSignal} · {formatDistance(approachingSignalDistance, language)}
                </span>
              </span>
            )}
            {showWarning && (
              <span className="flex items-center gap-1.5 text-purple-300 font-medium">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{s.slowDownSafety}</span>
              </span>
            )}
            {nextInstruction && (
              <span className="text-slate-400 truncate max-w-full">
                {s.thenLabel}: <span className="text-slate-200">{nextInstruction}</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onOpenStreetView && (
              <button
                type="button"
                onClick={onOpenStreetView}
                aria-label="360° Street View"
                title="360° Street View"
                className="min-h-[30px] px-2 rounded-lg bg-[#1C1829] hover:bg-purple-600/30 border border-[#2E2547] text-[11px] font-medium text-purple-200 flex items-center gap-1"
              >
                <Eye className="w-3 h-3" />
                <span>360°</span>
              </button>
            )}
            {onTogglePip && pipSupported && (
              <button
                type="button"
                onClick={() => void onTogglePip()}
                aria-label={isEn ? 'Floating mini window' : 'Tetingkap terapung kecil'}
                title={isEn ? 'Floating mini window' : 'Tetingkap terapung kecil'}
                className={`min-h-[30px] px-2 rounded-lg border text-[11px] font-medium flex items-center gap-1 transition-colors ${
                  pipActive
                    ? 'bg-purple-600 border-purple-400 text-white'
                    : 'bg-[#1C1829] hover:bg-purple-600/30 border-[#2E2547] text-purple-200'
                }`}
              >
                <PictureInPicture2 className="w-3 h-3" />
                <span>{isEn ? 'Mini' : 'Terapung'}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
