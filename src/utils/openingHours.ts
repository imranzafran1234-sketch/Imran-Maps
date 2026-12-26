import type {AppLanguage, OpeningHoursInfo} from '../types/navigation';
import {formatTime12Hour} from './geo';

const DAY_MAP: Record<string, number> = {
  su: 0,
  mo: 1,
  tu: 2,
  we: 3,
  th: 4,
  fr: 5,
  sa: 6,
};

function expandDays(spec: string): number[] {
  const s = spec.trim().toLowerCase();
  if (!s) return [0, 1, 2, 3, 4, 5, 6];
  const out = new Set<number>();
  for (const part of s.split(',')) {
    const p = part.trim();
    const range = p.match(/^([a-z]{2})\s*-\s*([a-z]{2})$/);
    if (range && range[1] in DAY_MAP && range[2] in DAY_MAP) {
      let cur = DAY_MAP[range[1]];
      const end = DAY_MAP[range[2]];
      for (let guard = 0; guard < 7; guard++) {
        out.add(cur);
        if (cur === end) break;
        cur = (cur + 1) % 7;
      }
    } else if (p in DAY_MAP) {
      out.add(DAY_MAP[p]);
    }
  }
  return Array.from(out);
}

function parseHm(token: string): number | null {
  const m = token.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h === 24 && min === 0) return 24 * 60;
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function minsTo12h(totalMins: number, lang: AppLanguage): string {
  const norm = ((Math.round(totalMins) % 1440) + 1440) % 1440;
  return formatTime12Hour(Math.floor(norm / 60), norm % 60, lang);
}

/**
 * Evaluates a real OpenStreetMap `opening_hours` expression for the current local date/time.
 * Returns null status only when the string is missing or unparseable (never fakes hours).
 */
export function parseOsmOpeningHours(
  raw: string | null | undefined,
  lang: AppLanguage = 'ms',
  now: Date = new Date(),
): OpeningHoursInfo | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^24\/7$/i.test(trimmed) || /open\s*24\s*hours/i.test(trimmed)) {
    return {
      isOpen: true,
      is24Hours: true,
      opensAt: null,
      closesAt: null,
      todayHours: lang === 'en' ? 'Open 24 hours' : 'Buka 24 jam',
      raw: trimmed,
      source: 'osm',
    };
  }

  const rules = trimmed.split(';').map((r) => r.trim()).filter(Boolean);
  const todayDow = now.getDay();
  const prevDow = (todayDow + 6) % 7;
  const curMin = now.getHours() * 60 + now.getMinutes();

  interface Slot {
    days: number[];
    startMin: number;
    endMin: number;
    closed: boolean;
  }

  const slots: Slot[] = [];
  for (const rule of rules) {
    const clean = rule.replace(/PH\s*/gi, '').trim();
    if (!clean) continue;

    // Match optional day prefix + time ranges or "off"/"closed"
    const m = clean.match(/^(?:([A-Za-z,\-\s]+?)\s+)?(off|closed|[\d:,\-\s]+)$/i);
    if (!m) continue;
    const days = m[1] ? expandDays(m[1]) : [0, 1, 2, 3, 4, 5, 6];
    const rhs = m[2].trim().toLowerCase();

    if (rhs === 'off' || rhs === 'closed') {
      slots.push({days, startMin: 0, endMin: 1440, closed: true});
      continue;
    }

    for (const seg of rhs.split(',')) {
      const pair = seg.trim().match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/);
      if (!pair) continue;
      const startMin = parseHm(pair[1]);
      const endMin = parseHm(pair[2]);
      if (startMin == null || endMin == null) continue;
      slots.push({days, startMin, endMin, closed: false});
    }
  }

  if (slots.length === 0) {
    return {
      isOpen: null,
      todayHours: trimmed,
      raw: trimmed,
      source: 'osm',
    };
  }

  const todayOpenSlots = slots.filter((sl) => !sl.closed && sl.days.includes(todayDow));
  const explicitlyClosedToday = slots.some((sl) => sl.closed && sl.days.includes(todayDow));

  // Check if currently open (including overnight slots that started yesterday)
  for (const sl of slots) {
    if (sl.closed) continue;
    if (sl.endMin > sl.startMin) {
      if (sl.days.includes(todayDow) && curMin >= sl.startMin && curMin < sl.endMin) {
        return {
          isOpen: true,
          is24Hours: sl.startMin === 0 && sl.endMin === 1440,
          opensAt: minsTo12h(sl.startMin, lang),
          closesAt: minsTo12h(sl.endMin, lang),
          todayHours: `${minsTo12h(sl.startMin, lang)} – ${minsTo12h(sl.endMin, lang)}`,
          raw: trimmed,
          source: 'osm',
        };
      }
    } else if (sl.endMin < sl.startMin) {
      // Overnight (e.g. 18:00-02:00)
      if (
        (sl.days.includes(todayDow) && curMin >= sl.startMin) ||
        (sl.days.includes(prevDow) && curMin < sl.endMin)
      ) {
        return {
          isOpen: true,
          opensAt: minsTo12h(sl.startMin, lang),
          closesAt: minsTo12h(sl.endMin, lang),
          todayHours: `${minsTo12h(sl.startMin, lang)} – ${minsTo12h(sl.endMin, lang)}`,
          raw: trimmed,
          source: 'osm',
        };
      }
    }
  }

  // Currently closed — find next opening today or upcoming day
  const laterToday = todayOpenSlots
    .filter((sl) => sl.startMin > curMin)
    .sort((a, b) => a.startMin - b.startMin)[0];
  if (laterToday) {
    return {
      isOpen: false,
      opensAt: minsTo12h(laterToday.startMin, lang),
      closesAt: minsTo12h(laterToday.endMin, lang),
      todayHours: `${minsTo12h(laterToday.startMin, lang)} – ${minsTo12h(laterToday.endMin, lang)}`,
      raw: trimmed,
      source: 'osm',
    };
  }

  for (let offset = 1; offset <= 7; offset++) {
    const checkDow = (todayDow + offset) % 7;
    const nextSlot = slots
      .filter((sl) => !sl.closed && sl.days.includes(checkDow))
      .sort((a, b) => a.startMin - b.startMin)[0];
    if (nextSlot) {
      const firstToday = todayOpenSlots.sort((a, b) => a.startMin - b.startMin)[0];
      return {
        isOpen: false,
        opensAt: minsTo12h(nextSlot.startMin, lang),
        closesAt: firstToday ? minsTo12h(firstToday.endMin, lang) : minsTo12h(nextSlot.endMin, lang),
        todayHours: firstToday
          ? `${minsTo12h(firstToday.startMin, lang)} – ${minsTo12h(firstToday.endMin, lang)}`
          : explicitlyClosedToday
            ? lang === 'en'
              ? 'Closed today'
              : 'Tutup hari ini'
            : null,
        raw: trimmed,
        source: 'osm',
      };
    }
  }

  return {
    isOpen: false,
    todayHours: explicitlyClosedToday ? (lang === 'en' ? 'Closed today' : 'Tutup hari ini') : trimmed,
    raw: trimmed,
    source: 'osm',
  };
}

/**
 * Converts a Google Places API (New) `currentOpeningHours` or `regularOpeningHours` object
 * into our unified OpeningHoursInfo structure with 12-hour Pagi/Petang labels.
 */
export function parseGoogleOpeningHours(
  hoursObj: {
    openNow?: boolean;
    periods?: Array<{
      open?: {day?: number; hour?: number; minute?: number};
      close?: {day?: number; hour?: number; minute?: number};
    }>;
  } | null | undefined,
  lang: AppLanguage = 'ms',
  now: Date = new Date(),
): OpeningHoursInfo | null {
  if (!hoursObj) return null;
  const periods = Array.isArray(hoursObj.periods) ? hoursObj.periods : [];
  const todayDow = now.getDay();

  // Single 24/7 period (open at day 0 00:00 with no close)
  if (periods.length === 1 && periods[0].open && !periods[0].close) {
    return {
      isOpen: true,
      is24Hours: true,
      todayHours: lang === 'en' ? 'Open 24 hours' : 'Buka 24 jam',
      source: 'google',
    };
  }

  const todayPeriod = periods.find((p) => p.open?.day === todayDow);
  const openNow = typeof hoursObj.openNow === 'boolean' ? hoursObj.openNow : null;

  let opensAt: string | null = null;
  let closesAt: string | null = null;
  let todayHours: string | null = null;

  if (todayPeriod?.open && typeof todayPeriod.open.hour === 'number') {
    opensAt = formatTime12Hour(todayPeriod.open.hour, todayPeriod.open.minute || 0, lang);
  }
  if (todayPeriod?.close && typeof todayPeriod.close.hour === 'number') {
    closesAt = formatTime12Hour(todayPeriod.close.hour, todayPeriod.close.minute || 0, lang);
  }
  if (opensAt && closesAt) {
    todayHours = `${opensAt} – ${closesAt}`;
  }

  // If currently closed and no future opening today, look at next day's open time
  if (openNow === false && periods.length > 0) {
    const curMin = now.getHours() * 60 + now.getMinutes();
    const todayOpenMin =
      todayPeriod?.open && typeof todayPeriod.open.hour === 'number'
        ? todayPeriod.open.hour * 60 + (todayPeriod.open.minute || 0)
        : null;
    if (todayOpenMin == null || todayOpenMin <= curMin) {
      for (let offset = 1; offset <= 7; offset++) {
        const nextP = periods.find((p) => p.open?.day === (todayDow + offset) % 7);
        if (nextP?.open && typeof nextP.open.hour === 'number') {
          opensAt = formatTime12Hour(nextP.open.hour, nextP.open.minute || 0, lang);
          break;
        }
      }
    }
  }

  return {
    isOpen: openNow,
    opensAt,
    closesAt,
    todayHours,
    source: 'google',
  };
}

export function formatOpeningHoursBadge(
  info: OpeningHoursInfo | null | undefined,
  lang: AppLanguage = 'ms',
): {statusText: string; detailText: string; tone: 'open' | 'closed' | 'unknown'} | null {
  if (!info) return null;
  if (info.is24Hours) {
    return {
      statusText: lang === 'en' ? 'Open 24 Hours' : 'Buka 24 Jam',
      detailText: '',
      tone: 'open',
    };
  }
  if (info.isOpen === true) {
    return {
      statusText: lang === 'en' ? 'Open Now' : 'Sedang Buka',
      detailText: info.closesAt
        ? lang === 'en'
          ? `Closes ${info.closesAt}`
          : `Tutup ${info.closesAt}`
        : info.opensAt && info.todayHours
          ? info.todayHours
          : '',
      tone: 'open',
    };
  }
  if (info.isOpen === false) {
    return {
      statusText: lang === 'en' ? 'Closed' : 'Sudah Tutup',
      detailText: info.opensAt
        ? lang === 'en'
          ? `Opens ${info.opensAt}`
          : `Buka ${info.opensAt}`
        : '',
      tone: 'closed',
    };
  }
  if (info.todayHours) {
    return {
      statusText: lang === 'en' ? 'Hours' : 'Waktu Operasi',
      detailText: info.todayHours,
      tone: 'unknown',
    };
  }
  return null;
}
