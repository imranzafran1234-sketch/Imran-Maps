import {useCallback, useEffect, useRef, useState} from 'react';
import type {AppLanguage} from '../types/navigation';

export interface FloatingPipParams {
  isNavigating: boolean;
  turnText: string;
  distanceToTurnText: string;
  etaClockText: string;
  remainingDistText: string;
  remainingDurText: string;
  speedKmh: number | null;
  modifier: string;
  language: AppLanguage;
}

export interface FloatingPipState {
  supported: boolean;
  active: boolean;
  armed: boolean;
  togglePip: () => Promise<void>;
  exitPip: () => Promise<void>;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawManeuverArrow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  modifier: string,
) {
  const mod = (modifier || '').toLowerCase();
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = '#FFFFFF';
  ctx.fillStyle = '#FFFFFF';
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (mod.includes('arrive')) {
    ctx.beginPath();
    ctx.arc(0, 0, 12, 0, Math.PI * 2);
    ctx.fillStyle = '#F43F5E';
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (mod.includes('uturn')) {
    ctx.beginPath();
    ctx.moveTo(9, 18);
    ctx.lineTo(9, -6);
    ctx.arc(0, -6, 9, 0, Math.PI, true);
    ctx.lineTo(-9, 10);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-17, 6);
    ctx.lineTo(-9, 18);
    ctx.lineTo(-1, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return;
  }

  if (mod.includes('left')) {
    ctx.beginPath();
    ctx.moveTo(10, 18);
    ctx.lineTo(10, -2);
    ctx.lineTo(-10, -2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-19, -2);
    ctx.lineTo(-6, -12);
    ctx.lineTo(-6, 8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return;
  }

  if (mod.includes('right')) {
    ctx.beginPath();
    ctx.moveTo(-10, 18);
    ctx.lineTo(-10, -2);
    ctx.lineTo(10, -2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(19, -2);
    ctx.lineTo(6, -12);
    ctx.lineTo(6, 8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return;
  }

  // Straight ahead arrow
  ctx.beginPath();
  ctx.moveTo(0, 18);
  ctx.lineTo(0, -10);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(0, -20);
  ctx.lineTo(-11, -5);
  ctx.lineTo(11, -5);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let cur = words[0];

  for (let i = 1; i < words.length; i++) {
    const candidate = `${cur} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      cur = candidate;
    } else {
      lines.push(cur);
      cur = words[i];
      if (lines.length === maxLines - 1) {
        const rest = words.slice(i).join(' ');
        let clipped = rest;
        while (clipped.length > 3 && ctx.measureText(`${clipped}…`).width > maxWidth) {
          clipped = clipped.slice(0, -1);
        }
        lines.push(rest === clipped ? rest : `${clipped}…`);
        return lines;
      }
    }
  }
  lines.push(cur);
  return lines.slice(0, maxLines);
}

/**
 * Floating Picture-in-Picture mini navigation HUD backed by an offscreen `<canvas>` stream.
 * Works on Chrome/Edge/Android WebViews supporting `requestPictureInPicture()`.
 * Also attempts automatic PiP when `visibilitychange === 'hidden'` during active navigation
 * once the video stream is primed/armed by user interaction.
 */
export function useFloatingPip(params: FloatingPipParams): FloatingPipState {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const paramsRef = useRef<FloatingPipParams>(params);
  paramsRef.current = params;

  const [active, setActive] = useState(false);
  const [armed, setArmed] = useState(false);

  const supported =
    typeof document !== 'undefined' &&
    typeof HTMLVideoElement !== 'undefined' &&
    'pictureInPictureEnabled' in document &&
    Boolean((document as Document & {pictureInPictureEnabled?: boolean}).pictureInPictureEnabled) &&
    typeof HTMLVideoElement.prototype.requestPictureInPicture === 'function';

  const drawFrame = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const p = paramsRef.current;
    const w = canvas.width;
    const h = canvas.height;

    // Background gradient
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#09090D');
    grad.addColorStop(1, '#18112B');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Subtle border
    ctx.strokeStyle = 'rgba(139, 92, 246, 0.65)';
    ctx.lineWidth = 3;
    drawRoundedRect(ctx, 2, 2, w - 4, h - 4, 16);
    ctx.stroke();

    // Header strip
    ctx.fillStyle = '#C4B5FD';
    ctx.font = '700 13px system-ui, -apple-system, sans-serif';
    ctx.fillText('IMRAN MAPS', 16, 24);

    // Live speed badge top-right
    const speedLabel =
      p.speedKmh != null && Number.isFinite(p.speedKmh)
        ? `${Math.max(0, Math.round(p.speedKmh))} ${p.language === 'en' ? 'km/h' : 'km/j'}`
        : `-- ${p.language === 'en' ? 'km/h' : 'km/j'}`;
    ctx.textAlign = 'right';
    ctx.fillStyle = '#E2E8F0';
    ctx.font = '600 13px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText(speedLabel, w - 16, 24);
    ctx.textAlign = 'left';

    // Maneuver icon box
    drawRoundedRect(ctx, 16, 40, 74, 74, 14);
    ctx.fillStyle = '#7C3AED';
    ctx.fill();
    drawManeuverArrow(ctx, 53, 77, p.modifier);

    // Distance to turn
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '800 32px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText(p.distanceToTurnText || '--', 106, 70);

    // Action label
    ctx.fillStyle = '#E2E8F0';
    ctx.font = '600 15px system-ui, -apple-system, sans-serif';
    const lines = wrapLines(ctx, p.turnText || (p.language === 'en' ? 'Follow route' : 'Ikut laluan'), w - 122, 2);
    lines.forEach((line, idx) => {
      ctx.fillText(line, 106, 94 + idx * 19);
    });

    // Bottom metrics divider
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(16, 134);
    ctx.lineTo(w - 16, 134);
    ctx.stroke();

    // 3 metrics: Duration | Remaining Distance | 12-hour ETA
    const colW = (w - 32) / 3;
    const cols = [
      {label: p.language === 'en' ? 'TIME' : 'MASA', value: p.remainingDurText || '--', color: '#FFFFFF'},
      {label: p.language === 'en' ? 'LEFT' : 'BAKI', value: p.remainingDistText || '--', color: '#C4B5FD'},
      {label: p.language === 'en' ? 'ETA' : 'TIBA', value: p.etaClockText || '--', color: '#FDE68A'},
    ];

    cols.forEach((col, i) => {
      const x = 16 + i * colW;
      ctx.fillStyle = '#94A3B8';
      ctx.font = '600 11px system-ui, -apple-system, sans-serif';
      ctx.fillText(col.label, x, 156);
      ctx.fillStyle = col.color;
      ctx.font = '700 17px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText(col.value, x, 180, colW - 8);
    });
  }, []);

  const ensureElements = useCallback((): HTMLVideoElement | null => {
    if (!supported || typeof document === 'undefined') return null;
    if (!canvasRef.current) {
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 204;
      canvasRef.current = canvas;
    }
    if (!videoRef.current) {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      video.setAttribute('playsinline', '');
      video.setAttribute('aria-hidden', 'true');
      video.style.position = 'fixed';
      video.style.width = '1px';
      video.style.height = '1px';
      video.style.opacity = '0.001';
      video.style.pointerEvents = 'none';
      video.style.bottom = '0';
      video.style.right = '0';

      video.addEventListener('enterpictureinpicture', () => setActive(true));
      video.addEventListener('leavepictureinpicture', () => setActive(false));

      try {
        if (typeof canvasRef.current.captureStream === 'function') {
          const stream = canvasRef.current.captureStream(2);
          streamRef.current = stream;
          video.srcObject = stream;
        }
      } catch {
        return null;
      }

      document.body.appendChild(video);
      videoRef.current = video;
    }
    drawFrame();
    return videoRef.current;
  }, [supported, drawFrame]);

  const exitPip = useCallback(async () => {
    if (typeof document !== 'undefined' && document.pictureInPictureElement) {
      try {
        await document.exitPictureInPicture();
      } catch {
        // Ignore if already exited
      }
    }
    setActive(false);
  }, []);

  const togglePip = useCallback(async () => {
    if (!supported) return;
    if (document.pictureInPictureElement) {
      await exitPip();
      return;
    }
    const video = ensureElements();
    if (!video) return;
    try {
      drawFrame();
      await video.play();
      await video.requestPictureInPicture();
      setArmed(true);
      setActive(true);
    } catch {
      // Browser declined PiP (gesture policy or unsupported WebView)
    }
  }, [supported, ensureElements, drawFrame, exitPip]);

  // Redraw PiP canvas whenever navigation metrics update
  useEffect(() => {
    if (canvasRef.current && (active || armed || params.isNavigating)) {
      drawFrame();
    }
  }, [
    params.isNavigating,
    params.turnText,
    params.distanceToTurnText,
    params.etaClockText,
    params.remainingDistText,
    params.remainingDurText,
    params.speedKmh,
    params.modifier,
    params.language,
    active,
    armed,
    drawFrame,
  ]);

  // Prime video stream automatically while navigating and try auto-PiP when user leaves the app
  useEffect(() => {
    if (!supported || !params.isNavigating) return;
    const video = ensureElements();
    if (video) {
      video.play().catch(() => {});
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && paramsRef.current.isNavigating) {
        if (!document.pictureInPictureElement && videoRef.current) {
          drawFrame();
          videoRef.current.requestPictureInPicture().catch(() => {
            // Browsers without auto-PiP support require tapping the PiP button once
          });
        }
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [supported, params.isNavigating, ensureElements, drawFrame]);

  // Clean up PiP when navigation ends
  useEffect(() => {
    if (!params.isNavigating) {
      setArmed(false);
      void exitPip();
    }
  }, [params.isNavigating, exitPip]);

  // Cleanup DOM elements on unmount
  useEffect(() => {
    return () => {
      if (streamRef.current) {
        for (const t of streamRef.current.getTracks()) t.stop();
        streamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.pause();
        videoRef.current.srcObject = null;
        videoRef.current.remove();
        videoRef.current = null;
      }
      canvasRef.current = null;
    };
  }, []);

  return {
    supported,
    active,
    armed,
    togglePip,
    exitPip,
  };
}
