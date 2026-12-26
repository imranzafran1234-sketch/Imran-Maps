import {useEffect, useRef, useState} from 'react';

export interface WakeLockState {
  active: boolean;
  supported: boolean;
}

/**
 * Dual-layer stay-awake hook:
 * 1) Primary: Screen Wake Lock API (`navigator.wakeLock.request('screen')`) while map is open,
 *    auto-reacquired on visibilitychange, focus, pageshow, and user gestures.
 * 2) Fallback (when `keepAliveFallback` is true during active navigation): silent looping muted
 *    video fed from a tiny offscreen 2x2 canvas stream so older Android WebViews/iOS browsers
 *    do not auto-lock the screen while navigating.
 */
export function useWakeLock(enabled: boolean, keepAliveFallback = false): WakeLockState {
  const sentinelRef = useRef<WakeLockSentinel | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawTimerRef = useRef<number | null>(null);
  const [active, setActive] = useState(false);

  const supported =
    typeof navigator !== 'undefined' && 'wakeLock' in navigator;

  useEffect(() => {
    if (!enabled) {
      setActive(false);
      return;
    }

    let cancelled = false;

    const requestLock = async () => {
      if (cancelled || !supported) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (sentinelRef.current && !sentinelRef.current.released) return;

      try {
        const sentinel = await navigator.wakeLock.request('screen');
        if (cancelled) {
          sentinel.release().catch(() => {});
          return;
        }
        sentinelRef.current = sentinel;
        setActive(true);
        sentinel.addEventListener('release', () => {
          if (sentinelRef.current === sentinel) {
            sentinelRef.current = null;
            if (!cancelled && !keepAliveFallback) setActive(false);
          }
        });
      } catch {
        // Browser may reject until user gesture or battery saver policy; retry on next gesture/visibility
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void requestLock();
      }
    };

    const handleUserGesture = () => {
      void requestLock();
    };

    void requestLock();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleVisibilityChange);
    window.addEventListener('pageshow', handleVisibilityChange);
    window.addEventListener('pointerdown', handleUserGesture, {passive: true});
    window.addEventListener('touchstart', handleUserGesture, {passive: true});
    window.addEventListener('keydown', handleUserGesture, {passive: true});

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleVisibilityChange);
      window.removeEventListener('pageshow', handleVisibilityChange);
      window.removeEventListener('pointerdown', handleUserGesture);
      window.removeEventListener('touchstart', handleUserGesture);
      window.removeEventListener('keydown', handleUserGesture);
      const current = sentinelRef.current;
      sentinelRef.current = null;
      if (current && !current.released) {
        current.release().catch(() => {});
      }
    };
  }, [enabled, supported, keepAliveFallback]);

  // Layer 2: silent looping hidden video while actively navigating
  useEffect(() => {
    if (!enabled || !keepAliveFallback || typeof document === 'undefined') {
      if (!sentinelRef.current) setActive(false);
      return;
    }

    let cancelled = false;
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const ctx = canvas.getContext('2d');
    let toggle = false;
    const paint = () => {
      if (!ctx) return;
      toggle = !toggle;
      ctx.fillStyle = toggle ? '#09090D' : '#0A0A0F';
      ctx.fillRect(0, 0, 4, 4);
    };
    paint();
    canvasRef.current = canvas;

    let stream: MediaStream | null = null;
    try {
      if (typeof canvas.captureStream === 'function') {
        stream = canvas.captureStream(1);
      }
    } catch {
      stream = null;
    }

    if (!stream) return;

    const video = document.createElement('video');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.setAttribute('aria-hidden', 'true');
    video.style.position = 'fixed';
    video.style.width = '1px';
    video.style.height = '1px';
    video.style.opacity = '0.001';
    video.style.pointerEvents = 'none';
    video.style.bottom = '0';
    video.style.left = '0';
    video.srcObject = stream;
    document.body.appendChild(video);
    videoRef.current = video;

    drawTimerRef.current = window.setInterval(paint, 1000);

    const tryPlay = () => {
      if (cancelled) return;
      video
        .play()
        .then(() => {
          if (!cancelled) setActive(true);
        })
        .catch(() => {
          // Will retry on next user gesture
        });
    };
    tryPlay();
    window.addEventListener('pointerdown', tryPlay, {passive: true});
    window.addEventListener('touchstart', tryPlay, {passive: true});

    return () => {
      cancelled = true;
      window.removeEventListener('pointerdown', tryPlay);
      window.removeEventListener('touchstart', tryPlay);
      if (drawTimerRef.current != null) {
        window.clearInterval(drawTimerRef.current);
        drawTimerRef.current = null;
      }
      if (stream) {
        for (const t of stream.getTracks()) t.stop();
      }
      if (videoRef.current) {
        videoRef.current.pause();
        videoRef.current.srcObject = null;
        videoRef.current.remove();
        videoRef.current = null;
      }
      canvasRef.current = null;
    };
  }, [enabled, keepAliveFallback]);

  return {active, supported};
}
