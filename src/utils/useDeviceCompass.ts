import {useCallback, useEffect, useRef, useState} from 'react';

export interface DeviceCompassState {
  headingDeg: number | null; // True clockwise azimuth: 0=North, 90=East, 180=South, 270=West
  source: 'magnetometer' | 'none';
  needsPermission: boolean;
  requestPermission: () => Promise<boolean>;
}

interface OrientationEventWithWebkit extends DeviceOrientationEvent {
  webkitCompassHeading?: number;
  webkitCompassAccuracy?: number;
}

interface OrientationConstructorWithPermission {
  requestPermission?: () => Promise<'granted' | 'denied'>;
}

function getScreenOrientationAngle(): number {
  if (typeof window === 'undefined') return 0;
  const screenOri = window.screen?.orientation?.angle;
  if (typeof screenOri === 'number' && Number.isFinite(screenOri)) return screenOri;
  const legacyOri = (window as unknown as {orientation?: number}).orientation;
  return typeof legacyOri === 'number' && Number.isFinite(legacyOri) ? legacyOri : 0;
}

/**
 * Reads the real phone magnetometer compass (Utara=0°, Timur=90°, Selatan=180°, Barat=270°).
 * - iOS Safari: `webkitCompassHeading` (requires user gesture permission on iOS 13+).
 * - Android Chrome / WebView: prefers `deviceorientationabsolute`, falling back to `deviceorientation`.
 * - Applies screen orientation compensation and circular vector EMA smoothing to avoid 359°↔0° jitter.
 */
export function useDeviceCompass(enabled = true): DeviceCompassState {
  const [headingDeg, setHeadingDeg] = useState<number | null>(null);
  const [source, setSource] = useState<'magnetometer' | 'none'>('none');
  const [needsPermission, setNeedsPermission] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') return false;
    return typeof (DeviceOrientationEvent as unknown as OrientationConstructorWithPermission).requestPermission === 'function';
  });
  const [permissionGranted, setPermissionGranted] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') return false;
    return typeof (DeviceOrientationEvent as unknown as OrientationConstructorWithPermission).requestPermission !== 'function';
  });

  const gotAbsoluteRef = useRef(false);
  const smoothSinRef = useRef<number | null>(null);
  const smoothCosRef = useRef<number | null>(null);
  const lastEmitRef = useRef(0);

  const requestPermission = useCallback(async (): Promise<boolean> => {
    if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') return false;
    const ctor = DeviceOrientationEvent as unknown as OrientationConstructorWithPermission;
    if (typeof ctor.requestPermission !== 'function') {
      setPermissionGranted(true);
      setNeedsPermission(false);
      return true;
    }
    try {
      const res = await ctor.requestPermission();
      const ok = res === 'granted';
      setPermissionGranted(ok);
      setNeedsPermission(!ok);
      return ok;
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    if (!enabled || !permissionGranted || typeof window === 'undefined') return;
    if (typeof DeviceOrientationEvent === 'undefined') return;

    const pushHeading = (rawDeg: number) => {
      if (!Number.isFinite(rawDeg)) return;
      const normalized = ((rawDeg % 360) + 360) % 360;
      const rad = (normalized * Math.PI) / 180;
      const s = Math.sin(rad);
      const c = Math.cos(rad);
      const alpha = 0.35; // Smooth and immediately responsive to real phone rotation
      if (smoothSinRef.current == null || smoothCosRef.current == null) {
        smoothSinRef.current = s;
        smoothCosRef.current = c;
      } else {
        smoothSinRef.current = smoothSinRef.current * (1 - alpha) + s * alpha;
        smoothCosRef.current = smoothCosRef.current * (1 - alpha) + c * alpha;
      }
      const now = Date.now();
      if (now - lastEmitRef.current < 50) return; // Cap React updates at ~20 Hz
      lastEmitRef.current = now;
      const smoothed = ((Math.atan2(smoothSinRef.current, smoothCosRef.current) * 180) / Math.PI + 360) % 360;
      setHeadingDeg(smoothed);
      setSource('magnetometer');
    };

    const handleAbsolute = (ev: Event) => {
      const e = ev as OrientationEventWithWebkit;
      if (typeof e.webkitCompassHeading === 'number' && Number.isFinite(e.webkitCompassHeading)) {
        gotAbsoluteRef.current = true;
        pushHeading(e.webkitCompassHeading);
        return;
      }
      if (typeof e.alpha === 'number' && Number.isFinite(e.alpha)) {
        gotAbsoluteRef.current = true;
        // Android W3C spec: alpha increases counter-clockwise from North → convert to clockwise compass azimuth
        const screenAngle = getScreenOrientationAngle();
        const clockwise = (360 - e.alpha + screenAngle) % 360;
        pushHeading(clockwise);
      }
    };

    const handleStandard = (ev: Event) => {
      if (gotAbsoluteRef.current) return;
      const e = ev as OrientationEventWithWebkit;
      if (typeof e.webkitCompassHeading === 'number' && Number.isFinite(e.webkitCompassHeading)) {
        gotAbsoluteRef.current = true;
        pushHeading(e.webkitCompassHeading);
        return;
      }
      if (e.absolute && typeof e.alpha === 'number' && Number.isFinite(e.alpha)) {
        gotAbsoluteRef.current = true;
        const screenAngle = getScreenOrientationAngle();
        const clockwise = (360 - e.alpha + screenAngle) % 360;
        pushHeading(clockwise);
      }
    };

    window.addEventListener('deviceorientationabsolute', handleAbsolute, true);
    window.addEventListener('deviceorientation', handleStandard, true);

    return () => {
      window.removeEventListener('deviceorientationabsolute', handleAbsolute, true);
      window.removeEventListener('deviceorientation', handleStandard, true);
    };
  }, [enabled, permissionGranted]);

  return {
    headingDeg,
    source,
    needsPermission,
    requestPermission,
  };
}
