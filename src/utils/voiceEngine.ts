import type {AiVoicePresetId, AppLanguage, RouteStep, VoiceGender, VoiceSettings, VoiceTone} from '../types/navigation';
import {getAiVoicePreset} from './aiVoices';
import type {DestinationSide} from './geo';
import {cardinalDirectionFull, getStepOutgoingBearing, resolveTrueStepModifier, shortestAngleDelta} from './geo';
import {
  clearVoiceClips,
  countVoiceClips,
  findSavedVoiceClipForText,
  getAnySavedClipForVoice,
  getCachedVoiceClip,
  getSavedCountsByVoice,
  saveVoiceClip,
} from './voiceCache';

export type SpeechCueKey =
  | 'left'
  | 'right'
  | 'uturn'
  | 'straight'
  | 'curve'
  | 'light_ahead'
  | 'light_passed'
  | 'arrive_right'
  | 'arrive_left'
  | 'arrive_ahead'
  | 'reroute';

// Deterministic phrasing only: voice wording stays fixed and consistent with the real route.

function resolvePitchAndRate(settings: VoiceSettings): {pitch: number; rate: number} {
  const preset = getAiVoicePreset(settings.aiVoiceId);
  const basePitch =
    settings.engineMode === 'ai'
      ? preset.fallbackPitch
      : settings.gender === 'male'
        ? 0.88
        : 1.04;
  const tone: VoiceTone = settings.tone || 'standard';
  let pitchDelta = 0;
  let rateMul = 1;
  switch (tone) {
    case 'gentle':
      pitchDelta = 0.04;
      rateMul = 0.93;
      break;
    case 'firm':
      pitchDelta = -0.09;
      rateMul = 1.02;
      break;
    case 'bright':
      pitchDelta = 0.1;
      rateMul = 1.05;
      break;
    default:
      break;
  }
  return {
    pitch: Math.max(0.55, Math.min(1.3, basePitch + pitchDelta)),
    rate: Math.max(0.7, Math.min(1.4, settings.rate * rateMul)),
  };
}

export function buildWrongTurnPrompt(lang: AppLanguage): string {
  if (lang === 'en') {
    return 'You turned onto another road. Adjusting the route to match your current road.';
  }
  return 'Anda masuk jalan lain. Laluan sedang dilaraskan mengikut jalan anda sekarang.';
}

export function roundSpeechMeters(distanceM: number): number {
  if (!Number.isFinite(distanceM) || distanceM <= 0) return 50;
  if (distanceM >= 100) return Math.round(distanceM / 50) * 50;
  return Math.max(20, Math.round(distanceM / 20) * 20);
}

export function buildTrafficLightAheadPrompt(distanceM: number, lang: AppLanguage): string {
  const rounded = roundSpeechMeters(distanceM);
  if (lang === 'en') {
    return `In ${rounded} meters, there is a traffic light ahead.`;
  }
  return `Dalam ${rounded} meter ada lampu isyarat di hadapan.`;
}

export function buildTrafficLightPassedPrompt(lang: AppLanguage): string {
  if (lang === 'en') {
    return 'You have passed the traffic light.';
  }
  return 'Anda telah melepasi lampu isyarat.';
}

export function buildArrivalAnnouncement(side: DestinationSide, lang: AppLanguage): string {
  if (lang === 'en') {
    if (side === 'right') {
      return 'You have arrived at your destination. Your destination is on your right.';
    }
    if (side === 'left') {
      return 'You have arrived at your destination. Your destination is on your left.';
    }
    return 'You have arrived at your destination. Your destination is straight ahead.';
  }
  if (side === 'right') {
    return 'Anda telah sampai ke destinasi. Destinasi anda berada di kanan.';
  }
  if (side === 'left') {
    return 'Anda telah sampai ke destinasi. Destinasi anda berada di kiri.';
  }
  return 'Anda telah sampai ke destinasi. Destinasi anda berada di depan.';
}

export function buildCurveAheadPrompt(
  direction: 'left' | 'right',
  sharp: boolean,
  distanceM: number,
  lang: AppLanguage,
): string {
  const rounded = roundSpeechMeters(distanceM);
  if (lang === 'en') {
    if (sharp) {
      return `In ${rounded} meters, there is a sharp curve to the ${direction}. Slow down.`;
    }
    return `In ${rounded} meters, the road curves to the ${direction}.`;
  }
  const dirMs = direction === 'right' ? 'kanan' : 'kiri';
  if (sharp) {
    return `Dalam ${rounded} meter ada selekoh tajam ke ${dirMs}. Perlahankan kenderaan.`;
  }
  return `Dalam ${rounded} meter ada selekoh ke ${dirMs}.`;
}

export interface VoiceMatchResult {
  voice: SpeechSynthesisVoice | null;
  usedFallback: boolean;
  reason: 'exact' | 'lang_only' | 'default_fallback' | 'unsupported';
}

const FEMALE_HINTS = /female|woman|girl|yasmin|aisyah|siti|farah|amina|samantha|victoria|karen|moira|tessa|fiona|zira|aria|jenny|sonia|libby|natasha|susan|hazel|sara|emma|olivia|ava|maya|melayu.*1|ms-my-x-.*f/i;
const MALE_HINTS = /male|man|boy|osman|amir|hakim|rizal|ali|daniel|david|mark|alex|fred|george|ryan|guy|thomas|james|arthur|oliver|william|liam|ms-my-x-.*m/i;

export function getAvailableVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
  return window.speechSynthesis.getVoices() || [];
}

export function isVoiceSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

export function matchBestVoice(
  voices: SpeechSynthesisVoice[],
  language: AppLanguage,
  gender: VoiceGender,
  explicitURI?: string,
): VoiceMatchResult {
  if (!isVoiceSupported() || voices.length === 0) {
    return {voice: null, usedFallback: true, reason: 'unsupported'};
  }

  if (explicitURI) {
    const found = voices.find((v) => v.voiceURI === explicitURI);
    if (found) return {voice: found, usedFallback: false, reason: 'exact'};
  }

  const targetLangPrefix = language === 'ms' ? ['ms', 'id'] : ['en'];
  const preferredExactLang = language === 'ms' ? 'ms-my' : 'en-us';

  const langVoices = voices.filter((v) =>
    targetLangPrefix.some((prefix) => v.lang.toLowerCase().startsWith(prefix)),
  );

  const scoreGender = (v: SpeechSynthesisVoice): number => {
    const hay = `${v.name} ${v.voiceURI}`.toLowerCase();
    const looksFemale = FEMALE_HINTS.test(hay);
    const looksMale = MALE_HINTS.test(hay) && !looksFemale;
    if (gender === 'female') return looksFemale ? 2 : looksMale ? -1 : 0;
    return looksMale ? 2 : looksFemale ? -1 : 0;
  };

  if (langVoices.length > 0) {
    const exactLangMatches = langVoices.filter((v) => v.lang.toLowerCase().startsWith(language === 'ms' ? 'ms' : 'en'));
    const pool = exactLangMatches.length > 0 ? exactLangMatches : langVoices;
    const sorted = [...pool].sort((a, b) => {
      const gDiff = scoreGender(b) - scoreGender(a);
      if (gDiff !== 0) return gDiff;
      const aExact = a.lang.toLowerCase() === preferredExactLang ? 1 : 0;
      const bExact = b.lang.toLowerCase() === preferredExactLang ? 1 : 0;
      return bExact - aExact;
    });
    const chosen = sorted[0];
    const hasExactLang = chosen.lang.toLowerCase().startsWith(language === 'ms' ? 'ms' : 'en');
    const genderMatched = scoreGender(chosen) > 0;
    return {
      voice: chosen,
      usedFallback: !hasExactLang || !genderMatched,
      reason: hasExactLang && genderMatched ? 'exact' : 'lang_only',
    };
  }

  // Fallback to any installed device voice
  const fallbackSorted = [...voices].sort((a, b) => scoreGender(b) - scoreGender(a));
  return {
    voice: fallbackSorted[0] || voices[0],
    usedFallback: true,
    reason: 'default_fallback',
  };
}

/**
 * Describes which real lane(s) to use based on OpenStreetMap/OSRM lane metadata.
 * Returns null unless the road has >= 2 lanes AND an actionable valid/invalid split.
 */
export function describeRecommendedLane(step: RouteStep, lang: AppLanguage): string | null {
  const lanes = step.lanes;
  if (!Array.isArray(lanes) || lanes.length < 2) return null;

  const validIndices: number[] = [];
  for (let i = 0; i < lanes.length; i++) {
    if (lanes[i]?.valid) validIndices.push(i);
  }
  const total = lanes.length;
  if (validIndices.length === 0 || validIndices.length === total) return null;

  const isContiguous = validIndices.every((idx, pos) => pos === 0 || idx === validIndices[pos - 1] + 1);
  const first = validIndices[0];
  const last = validIndices[validIndices.length - 1];
  const count = validIndices.length;

  if (lang === 'en') {
    if (total === 2) {
      return first === 0
        ? 'use the left lane of 2 lanes'
        : 'use the right lane of 2 lanes';
    }
    if (count === 1) {
      if (first === 0) return `use the leftmost lane of ${total} lanes`;
      if (first === total - 1) return `use the rightmost lane of ${total} lanes`;
      if (total === 3 && first === 1) return 'use the middle lane of 3 lanes';
      return `use lane ${first + 1} from the left of ${total} lanes`;
    }
    if (isContiguous) {
      if (first === 0) return `use the left ${count} lanes of ${total} lanes`;
      if (last === total - 1) return `use the right ${count} lanes of ${total} lanes`;
      return `use the middle lanes of ${total} lanes`;
    }
    const labels = validIndices.map((idx) => (idx === 0 ? 'left' : idx === total - 1 ? 'right' : `lane ${idx + 1}`));
    return `use ${labels.join(' or ')} of ${total} lanes`;
  }

  if (total === 2) {
    return first === 0
      ? 'guna lorong kiri daripada 2 lorong'
      : 'guna lorong kanan daripada 2 lorong';
  }
  if (count === 1) {
    if (first === 0) return `guna lorong paling kiri daripada ${total} lorong`;
    if (first === total - 1) return `guna lorong paling kanan daripada ${total} lorong`;
    if (total === 3 && first === 1) return 'guna lorong tengah daripada 3 lorong';
    return `guna lorong ke-${first + 1} dari kiri daripada ${total} lorong`;
  }
  if (isContiguous) {
    if (first === 0) return `guna ${count} lorong kiri daripada ${total} lorong`;
    if (last === total - 1) return `guna ${count} lorong kanan daripada ${total} lorong`;
    return `guna lorong tengah daripada ${total} lorong`;
  }
  const labels = validIndices.map((idx) =>
    idx === 0 ? 'lorong kiri' : idx === total - 1 ? 'lorong kanan' : `lorong ke-${idx + 1}`,
  );
  return `guna ${labels.join(' atau ')} daripada ${total} lorong`;
}

/** Determines the exact semantic voice clip key strictly from verified maneuver geometry. */
export function getStepCueKey(
  step: RouteStep,
  coords?: Array<[number, number]>,
  stepVertexIdx?: number,
): SpeechCueKey {
  const type = (step.type || '').toLowerCase();
  if (type === 'arrive') return 'arrive_ahead';
  const mod = resolveTrueStepModifier(step, coords, stepVertexIdx);
  if (mod.includes('uturn') || type === 'uturn') return 'uturn';
  if (mod === 'sharp left' || mod === 'sharp right') return 'curve';
  if (mod.includes('left')) return 'left';
  if (mod.includes('right')) return 'right';
  return 'straight';
}

/** Generate human-readable turn instruction strictly matching actual road geometry */
export function buildStepInstruction(
  step: RouteStep,
  lang: AppLanguage,
  coords?: Array<[number, number]>,
  stepVertexIdx?: number,
): string {
  const name = step.name ? step.name.trim() : '';
  const ref = step.ref ? step.ref.trim() : '';
  const roadLabel = name || ref;
  const mod = resolveTrueStepModifier(step, coords, stepVertexIdx);
  const type = (step.type || '').toLowerCase();
  const onRoadMs = roadLabel ? ` ke ${roadLabel}` : '';
  const onRoadEn = roadLabel ? ` onto ${roadLabel}` : '';

  if (type === 'arrive') {
    return lang === 'en' ? 'You have arrived at your destination.' : 'Anda telah sampai ke destinasi.';
  }
  if (step.isTunnel) {
    return lang === 'en'
      ? `Use the tunnel${roadLabel ? ` on ${roadLabel}` : ''}.`
      : `Gunakan terowong${roadLabel ? ` di ${roadLabel}` : ''}.`;
  }
  if (step.isBridge) {
    const isLower = /underpass|bawah/.test(roadLabel.toLowerCase());
    if (isLower) {
      return lang === 'en'
        ? `Take the lower road / underpass${onRoadEn}.`
        : `Turun ke laluan bawah${onRoadMs}.`;
    }
    return lang === 'en'
      ? `Use the flyover${onRoadEn}.`
      : `Gunakan jejambat${onRoadMs}.`;
  }

  if (type === 'roundabout' || type === 'rotary') {
    if (step.exit) {
      return lang === 'en'
        ? `At the roundabout, take exit ${step.exit}${onRoadEn}.`
        : `Di bulatan, ambil susur keluar ke-${step.exit}${onRoadMs}.`;
    }
    return lang === 'en'
      ? `Caution at the roundabout${onRoadEn}.`
      : `Hati-hati di bulatan${onRoadMs}.`;
  }

  if (mod.includes('uturn') || type === 'uturn') {
    return lang === 'en' ? 'Make a U-turn when safe.' : 'Pusing balik apabila selamat.';
  }

  if (type === 'on ramp') {
    return lang === 'en' ? `Enter the main road${onRoadEn}.` : `Masuk ke jalan utama${onRoadMs}.`;
  }

  if (type === 'off ramp') {
    return lang === 'en' ? `Take the exit${onRoadEn}.` : `Ambil susur keluar${onRoadMs}.`;
  }

  if (type === 'merge') {
    return lang === 'en' ? `Merge onto main road${onRoadEn}.` : `Masuk ke jalan utama${onRoadMs}.`;
  }

  if (type === 'depart') {
    return lang === 'en'
      ? `Continue straight${roadLabel ? ` on ${roadLabel}` : ''}.`
      : `Teruskan perjalanan lurus${roadLabel ? ` di ${roadLabel}` : ''}.`;
  }

  if (type === 'end of road' || type === 'fork' || type === 'turn' || type === 'new name' || type === 'continue') {
    if (mod === 'sharp left') {
      return lang === 'en' ? `Slow down, sharp curve left${onRoadEn}.` : `Perlahankan kenderaan, selekoh tajam ke kiri${onRoadMs}.`;
    }
    if (mod === 'sharp right') {
      return lang === 'en' ? `Slow down, sharp curve right${onRoadEn}.` : `Perlahankan kenderaan, selekoh tajam ke kanan${onRoadMs}.`;
    }
    if (mod === 'slight left' && type !== 'fork') {
      return lang === 'en' ? `Curve slightly left${onRoadEn}.` : `Ikut selekoh ke kiri${onRoadMs}.`;
    }
    if (mod === 'slight right' && type !== 'fork') {
      return lang === 'en' ? `Curve slightly right${onRoadEn}.` : `Ikut selekoh ke kanan${onRoadMs}.`;
    }
    if (mod.includes('left')) {
      return lang === 'en' ? `Turn left${onRoadEn}.` : `Belok kiri${onRoadMs}.`;
    }
    if (mod.includes('right')) {
      return lang === 'en' ? `Turn right${onRoadEn}.` : `Belok kanan${onRoadMs}.`;
    }
    if (type === 'end of road') {
      return lang === 'en' ? 'Caution at the junction and prepare to stop.' : 'Hati-hati di persimpangan dan bersedia untuk berhenti.';
    }
    // Check minor road wording heuristic strictly from road label
    if (/lorong|jalan kampung|kg\.|kampung|taman|lane|alley/i.test(roadLabel) && type === 'new name') {
      return lang === 'en' ? `Enter minor road${onRoadEn}.` : `Masuk ke jalan kecil${onRoadMs}.`;
    }
    return lang === 'en'
      ? `Continue straight${roadLabel ? ` along ${roadLabel}` : ''}.`
      : `Teruskan perjalanan lurus${roadLabel ? ` di ${roadLabel}` : ''}.`;
  }

  return lang === 'en'
    ? `Continue straight${roadLabel ? ` on ${roadLabel}` : ''}.`
    : `Teruskan perjalanan lurus${roadLabel ? ` di ${roadLabel}` : ''}.`;
}

export function buildStraightDistancePrompt(
  distanceM: number,
  nextStep: RouteStep | null,
  lang: AppLanguage,
  coords?: Array<[number, number]>,
  headingDeg?: number | null,
  stepVertexIdx?: number,
): string {
  const distText =
    distanceM >= 1000
      ? lang === 'en'
        ? `${(distanceM / 1000).toFixed(1)} kilometers`
        : `${(distanceM / 1000).toFixed(1)} kilometer`
      : lang === 'en'
        ? `${Math.max(50, Math.round(distanceM / 50) * 50)} meters`
        : `${Math.max(50, Math.round(distanceM / 50) * 50)} meter`;

  const resolvedHeading =
    headingDeg != null && Number.isFinite(headingDeg)
      ? headingDeg
      : nextStep
        ? getStepOutgoingBearing(nextStep, coords, stepVertexIdx)
        : null;
  const dir = resolvedHeading != null ? cardinalDirectionFull(resolvedHeading, lang) : '';
  const dirMs = dir ? ` ke arah ${dir}` : '';
  const dirEn = dir ? ` heading ${dir}` : '';

  if (lang === 'en') {
    return `Continue straight${dirEn} for ${distText}.`;
  }
  return `Teruskan perjalanan lurus${dirMs} sejauh ${distText}.`;
}

/** Spoken summary at the moment navigation starts: compass direction, distance, and verified first turn */
export function buildStartNavigationAnnouncement(
  bearingDeg: number | null,
  firstLegDistM: number,
  firstStep: RouteStep | null,
  lang: AppLanguage,
  coords?: Array<[number, number]>,
  phoneHeadingDeg?: number | null,
  stepVertexIdx?: number,
): string {
  const dir = cardinalDirectionFull(bearingDeg, lang);
  const safeDist = Math.max(20, firstLegDistM || 0);
  const distText =
    safeDist >= 1000
      ? lang === 'en'
        ? `${(safeDist / 1000).toFixed(1)} kilometers`
        : `${(safeDist / 1000).toFixed(1)} kilometer`
      : lang === 'en'
        ? `${roundSpeechMeters(safeDist)} meters`
        : `${roundSpeechMeters(safeDist)} meter`;

  // Compare live phone compass direction with initial route direction
  let alignPrefix = '';
  if (
    bearingDeg != null &&
    Number.isFinite(bearingDeg) &&
    phoneHeadingDeg != null &&
    Number.isFinite(phoneHeadingDeg)
  ) {
    const diff = shortestAngleDelta(phoneHeadingDeg, bearingDeg);
    if (Math.abs(diff) >= 35) {
      const phoneDir = cardinalDirectionFull(phoneHeadingDeg, lang);
      alignPrefix =
        lang === 'en'
          ? `Your phone is facing ${phoneDir}. Turn to face ${dir}, then `
          : `Arah telefon anda kini ke ${phoneDir}. Pusing ke arah ${dir}, kemudian `;
    } else {
      alignPrefix =
        lang === 'en'
          ? `Your phone is aligned ${dir}. `
          : `Arah telefon anda tepat ke ${dir}. `;
    }
  }

  if (firstStep && firstStep.type !== 'arrive' && firstStep.type !== 'depart') {
    const stepType = (firstStep.type || '').toLowerCase();
    const mod = resolveTrueStepModifier(firstStep, coords, stepVertexIdx);
    const outBearing = getStepOutgoingBearing(firstStep, coords, stepVertexIdx);
    const outDir = outBearing != null ? cardinalDirectionFull(outBearing, lang) : '';
    const towardDirMs = outDir ? ` ke arah ${outDir}` : '';
    const towardDirEn = outDir ? ` heading ${outDir}` : '';
    const roadLabel = (firstStep.name || firstStep.ref || '').trim();
    const onRoadMs = roadLabel ? ` ke ${roadLabel}` : '';
    const onRoadEn = roadLabel ? ` onto ${roadLabel}` : '';
    let turnMs = `${buildStepInstruction(firstStep, 'ms', coords, stepVertexIdx).replace(/\.$/, '').toLowerCase()}${towardDirMs}`;
    let turnEn = `${buildStepInstruction(firstStep, 'en', coords, stepVertexIdx).replace(/\.$/, '').toLowerCase()}${towardDirEn}`;

    const laneHint = describeRecommendedLane(firstStep, lang);
    const laneSuffix = laneHint ? `, ${laneHint}` : '';

    if (stepType !== 'roundabout' && stepType !== 'rotary' && stepType !== 'off ramp' && stepType !== 'on ramp') {
      if (mod.includes('uturn') || stepType === 'uturn') {
        turnMs = `buat pusingan U${onRoadMs}${towardDirMs}`;
        turnEn = `make a U-turn${onRoadEn}${towardDirEn}`;
      } else if (mod === 'sharp left') {
        turnMs = `ikut selekoh tajam ke kiri${onRoadMs}${towardDirMs}`;
        turnEn = `take the sharp left curve${onRoadEn}${towardDirEn}`;
      } else if (mod === 'sharp right') {
        turnMs = `ikut selekoh tajam ke kanan${onRoadMs}${towardDirMs}`;
        turnEn = `take the sharp right curve${onRoadEn}${towardDirEn}`;
      } else if (mod === 'slight left' && stepType !== 'fork') {
        turnMs = `ikut selekoh ke kiri${onRoadMs}${towardDirMs}`;
        turnEn = `curve slightly left${onRoadEn}${towardDirEn}`;
      } else if (mod === 'slight right' && stepType !== 'fork') {
        turnMs = `ikut selekoh ke kanan${onRoadMs}${towardDirMs}`;
        turnEn = `curve slightly right${onRoadEn}${towardDirEn}`;
      } else if (mod.includes('left')) {
        turnMs = `belok kiri${onRoadMs}${towardDirMs}`;
        turnEn = `turn left${onRoadEn}${towardDirEn}`;
      } else if (mod.includes('right')) {
        turnMs = `belok kanan${onRoadMs}${towardDirMs}`;
        turnEn = `turn right${onRoadEn}${towardDirEn}`;
      }
    }
    return lang === 'en'
      ? `${alignPrefix}head ${dir} for ${distText}, then ${turnEn}${laneSuffix}.`.replace(/^h/, 'H')
      : `${alignPrefix}menuju ke ${dir} sejauh ${distText}, kemudian ${turnMs}${laneSuffix}.`.replace(/^m/, 'M');
  }
  return lang === 'en'
    ? `${alignPrefix}head ${dir} for ${distText} to your destination.`.replace(/^h/, 'H')
    : `${alignPrefix}menuju ke ${dir} sejauh ${distText} ke destinasi anda.`.replace(/^m/, 'M');
}

/** Distance-based turn announcement text strictly matching real route geometry */
export function buildDistanceAnnouncement(
  step: RouteStep,
  tier: 'far' | 'prepare' | 'near' | 'now',
  distanceM: number,
  lang: AppLanguage,
  coords?: Array<[number, number]>,
  stepVertexIdx?: number,
): string {
  const baseAction = buildStepInstruction(step, lang, coords, stepVertexIdx).replace(/\.$/, '');
  const roundedDist = roundSpeechMeters(distanceM);
  const mod = resolveTrueStepModifier(step, coords, stepVertexIdx);
  const type = (step.type || '').toLowerCase();
  const roadLabel = (step.name || step.ref || '').trim();
  const roadMs = roadLabel ? ` ke ${roadLabel}` : '';
  const roadEn = roadLabel ? ` onto ${roadLabel}` : '';
  const outBearing = type === 'arrive' ? null : getStepOutgoingBearing(step, coords, stepVertexIdx);
  const outDir = outBearing != null ? cardinalDirectionFull(outBearing, lang) : '';
  const dirMs = outDir ? ` ke arah ${outDir}` : '';
  const dirEn = outDir ? ` heading ${outDir}` : '';
  const laneHint = type === 'arrive' ? null : describeRecommendedLane(step, lang);
  const laneSuffix = laneHint ? `, ${laneHint}` : '';

  if (type === 'arrive') {
    if (tier === 'now' || distanceM <= 35) {
      return buildArrivalAnnouncement('ahead', lang);
    }
    return lang === 'en'
      ? `In ${roundedDist} meters, your destination.`
      : `Dalam ${roundedDist} meter destinasi anda.`;
  }

  if (tier === 'now') {
    if (mod.includes('uturn') || type === 'uturn') {
      return lang === 'en'
        ? `Make a U-turn now${dirEn} when safe${laneSuffix}.`
        : `Buat pusingan U sekarang${dirMs} apabila selamat${laneSuffix}.`;
    }
    if (mod === 'sharp left') {
      return lang === 'en'
        ? `Sharp curve left now${dirEn}${laneSuffix}.`
        : `Selekoh tajam ke kiri sekarang${dirMs}${laneSuffix}.`;
    }
    if (mod === 'sharp right') {
      return lang === 'en'
        ? `Sharp curve right now${dirEn}${laneSuffix}.`
        : `Selekoh tajam ke kanan sekarang${dirMs}${laneSuffix}.`;
    }
    if (mod === 'slight left' && type !== 'fork') {
      return lang === 'en'
        ? `Curve slightly left now${dirEn}${laneSuffix}.`
        : `Ikut selekoh ke kiri sekarang${dirMs}${laneSuffix}.`;
    }
    if (mod === 'slight right' && type !== 'fork') {
      return lang === 'en'
        ? `Curve slightly right now${dirEn}${laneSuffix}.`
        : `Ikut selekoh ke kanan sekarang${dirMs}${laneSuffix}.`;
    }
    if (mod.includes('left')) {
      return lang === 'en'
        ? `Turn left now${dirEn}${laneSuffix}.`
        : `Belok kiri sekarang${dirMs}${laneSuffix}.`;
    }
    if (mod.includes('right')) {
      return lang === 'en'
        ? `Turn right now${dirEn}${laneSuffix}.`
        : `Belok kanan sekarang${dirMs}${laneSuffix}.`;
    }
    return `${baseAction}${lang === 'en' ? dirEn : dirMs}${laneSuffix}.`;
  }

  // Highlight notable road features explicitly in X meters (toll, tunnel, flyover/underpass, roundabout, U-turn, turn)
  if (step.hasToll) {
    return lang === 'en'
      ? `In ${roundedDist} meters, there is a toll plaza ahead${laneSuffix}.`
      : `Dalam ${roundedDist} meter ada plaza tol di hadapan${laneSuffix}.`;
  }
  if (step.isTunnel) {
    return lang === 'en'
      ? `In ${roundedDist} meters, there is a tunnel ahead${roadLabel ? ` on ${roadLabel}` : ''}${laneSuffix}.`
      : `Dalam ${roundedDist} meter ada terowong di hadapan${roadLabel ? ` di ${roadLabel}` : ''}${laneSuffix}.`;
  }
  if (step.isBridge) {
    const isLower = /underpass|bawah/.test(roadLabel.toLowerCase());
    if (isLower) {
      return lang === 'en'
        ? `In ${roundedDist} meters, there is an underpass ahead${roadEn}${laneSuffix}.`
        : `Dalam ${roundedDist} meter ada laluan bawah${roadMs}${laneSuffix}.`;
    }
    return lang === 'en'
      ? `In ${roundedDist} meters, there is a flyover ahead${roadEn}${laneSuffix}.`
      : `Dalam ${roundedDist} meter ada jejambat di hadapan${roadMs}${laneSuffix}.`;
  }
  if (type === 'roundabout' || type === 'rotary') {
    if (step.exit) {
      return lang === 'en'
        ? `In ${roundedDist} meters, there is a roundabout. Take exit ${step.exit}${roadEn}${dirEn}${laneSuffix}.`
        : `Dalam ${roundedDist} meter ada bulatan, ambil susur keluar ke-${step.exit}${roadMs}${dirMs}${laneSuffix}.`;
    }
    return lang === 'en'
      ? `In ${roundedDist} meters, there is a roundabout ahead${dirEn}${laneSuffix}.`
      : `Dalam ${roundedDist} meter ada bulatan di hadapan${dirMs}${laneSuffix}.`;
  }
  if (type === 'off ramp') {
    return lang === 'en'
      ? `In ${roundedDist} meters, take the exit${roadEn}${dirEn}${laneSuffix}.`
      : `Dalam ${roundedDist} meter, ambil susur keluar${roadMs}${dirMs}${laneSuffix}.`;
  }

  if (tier === 'prepare') {
    if (mod.includes('uturn') || type === 'uturn') {
      return lang === 'en'
        ? `In ${roundedDist} meters, make a U-turn${dirEn}${laneSuffix}.`
        : `Dalam ${roundedDist} meter, buat pusingan U${dirMs}${laneSuffix}.`;
    }
    if (mod === 'sharp left' || mod === 'sharp right') {
      const dirMsSide = mod === 'sharp right' ? 'kanan' : 'kiri';
      const dirEnSide = mod === 'sharp right' ? 'right' : 'left';
      return lang === 'en'
        ? `In ${roundedDist} meters, sharp curve to the ${dirEnSide}${dirEn}${laneSuffix}. Slow down.`
        : `Dalam ${roundedDist} meter, selekoh tajam ke ${dirMsSide}${dirMs}${laneSuffix}. Perlahankan kenderaan.`;
    }
    if ((mod === 'slight left' || mod === 'slight right') && type !== 'fork') {
      const dirMsSide = mod === 'slight right' ? 'kanan' : 'kiri';
      const dirEnSide = mod === 'slight right' ? 'right' : 'left';
      return lang === 'en'
        ? `In ${roundedDist} meters, curve slightly ${dirEnSide}${roadEn}${dirEn}${laneSuffix}.`
        : `Dalam ${roundedDist} meter, ikut selekoh ke ${dirMsSide}${roadMs}${dirMs}${laneSuffix}.`;
    }
    if (mod.includes('left')) {
      return lang === 'en'
        ? `In ${roundedDist} meters, turn left${roadEn}${dirEn}${laneSuffix}.`
        : `Dalam ${roundedDist} meter, belok kiri${roadMs}${dirMs}${laneSuffix}.`;
    }
    if (mod.includes('right')) {
      return lang === 'en'
        ? `In ${roundedDist} meters, turn right${roadEn}${dirEn}${laneSuffix}.`
        : `Dalam ${roundedDist} meter, belok kanan${roadMs}${dirMs}${laneSuffix}.`;
    }
    return lang === 'en'
      ? `In ${roundedDist} meters, ${baseAction.toLowerCase()}${dirEn}${laneSuffix}.`
      : `Dalam ${roundedDist} meter, ${baseAction.toLowerCase()}${dirMs}${laneSuffix}.`;
  }

  // 'far' or 'near' explicit meter cue (always fixed wording)
  return lang === 'en'
    ? `In ${roundedDist} meters, ${baseAction.toLowerCase()}${dirEn}${laneSuffix}.`
    : `Dalam ${roundedDist} meter, ${baseAction.toLowerCase()}${dirMs}${laneSuffix}.`;
}

/** Compute speed-adaptive announcement thresholds (meters) */
export function getAdaptiveThresholds(speedKmh: number | null, adaptive: boolean): {
  far: number;
  prepare: number;
  near: number;
  now: number;
} {
  if (!adaptive || speedKmh == null || !Number.isFinite(speedKmh)) {
    return {far: 500, prepare: 200, near: 100, now: 50};
  }
  if (speedKmh >= 80) {
    return {far: 800, prepare: 350, near: 150, now: 65};
  }
  if (speedKmh >= 55) {
    return {far: 550, prepare: 220, near: 120, now: 55};
  }
  if (speedKmh <= 25) {
    return {far: 350, prepare: 160, near: 80, now: 35};
  }
  return {far: 500, prepare: 200, near: 100, now: 50};
}

interface QueuedSpeech {
  text: string;
  priority: number; // higher speaks sooner and interrupts lower if urgent
  queuedAt: number;
  cueKey?: SpeechCueKey;
  allowCanonicalFallback?: boolean;
}

export interface VoiceTestResult {
  usedFallback: boolean;
  reason: 'ai' | 'ai_cached' | 'ai_unavailable' | 'exact' | 'lang_only' | 'default_fallback' | 'unsupported';
  voiceName?: string;
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], {type: mimeType || 'audio/wav'});
}

function buildCoreVoicePackPhrases(lang: AppLanguage): string[] {
  if (lang === 'en') {
    return [
      'Turn left now.',
      'Turn right now.',
      'Make a U-turn now when safe.',
      'Continue straight.',
      'In 200 meters, there is a traffic light ahead.',
      'You have passed the traffic light.',
      'In 200 meters, there is a sharp curve ahead. Slow down.',
      'You have arrived at your destination. Your destination is on your right.',
      'You have arrived at your destination. Your destination is on your left.',
      'You have arrived at your destination. Your destination is straight ahead.',
      'You turned onto another road. Adjusting the route to match your current road.',
    ];
  }
  return [
    'Belok kiri sekarang.',
    'Belok kanan sekarang.',
    'Buat pusingan U sekarang apabila selamat.',
    'Teruskan perjalanan lurus.',
    'Dalam 200 meter ada lampu isyarat di hadapan.',
    'Anda telah melepasi lampu isyarat.',
    'Dalam 200 meter ada selekoh tajam. Perlahankan kenderaan.',
    'Anda telah sampai ke destinasi. Destinasi anda berada di kanan.',
    'Anda telah sampai ke destinasi. Destinasi anda berada di kiri.',
    'Anda telah sampai ke destinasi. Destinasi anda berada di depan.',
    'Anda masuk jalan lain. Laluan sedang dilaraskan mengikut jalan anda sekarang.',
  ];
}

export function getCoreVoicePackTotal(lang: AppLanguage): number {
  return buildCoreVoicePackPhrases(lang).length;
}

/**
 * Maps any dynamic live navigation sentence (even with variable meter counts or street names)
 * back to its matching saved core clip phrase so a saved AI voice NEVER has to switch to a
 * different voice when offline or during temporary TTS rate limits.
 */
function resolveCanonicalPhrase(text: string, lang: AppLanguage, cueKey?: SpeechCueKey): string | null {
  if (cueKey) {
    if (lang === 'en') {
      switch (cueKey) {
        case 'arrive_right': return 'You have arrived at your destination. Your destination is on your right.';
        case 'arrive_left': return 'You have arrived at your destination. Your destination is on your left.';
        case 'arrive_ahead': return 'You have arrived at your destination. Your destination is straight ahead.';
        case 'light_passed': return 'You have passed the traffic light.';
        case 'light_ahead': return 'In 200 meters, there is a traffic light ahead.';
        case 'curve': return 'In 200 meters, there is a sharp curve ahead. Slow down.';
        case 'uturn': return 'Make a U-turn now when safe.';
        case 'reroute': return 'You turned onto another road. Adjusting the route to match your current road.';
        case 'left': return 'Turn left now.';
        case 'right': return 'Turn right now.';
        case 'straight': return 'Continue straight.';
      }
    }
    switch (cueKey) {
      case 'arrive_right': return 'Anda telah sampai ke destinasi. Destinasi anda berada di kanan.';
      case 'arrive_left': return 'Anda telah sampai ke destinasi. Destinasi anda berada di kiri.';
      case 'arrive_ahead': return 'Anda telah sampai ke destinasi. Destinasi anda berada di depan.';
      case 'light_passed': return 'Anda telah melepasi lampu isyarat.';
      case 'light_ahead': return 'Dalam 200 meter ada lampu isyarat di hadapan.';
      case 'curve': return 'Dalam 200 meter ada selekoh tajam. Perlahankan kenderaan.';
      case 'uturn': return 'Buat pusingan U sekarang apabila selamat.';
      case 'reroute': return 'Anda masuk jalan lain. Laluan sedang dilaraskan mengikut jalan anda sekarang.';
      case 'left': return 'Belok kiri sekarang.';
      case 'right': return 'Belok kanan sekarang.';
      case 'straight': return 'Teruskan perjalanan lurus.';
    }
  }

  const t = text.toLowerCase();
  if (lang === 'en') {
    if (/arrived/.test(t)) {
      if (/on your right/.test(t)) return 'You have arrived at your destination. Your destination is on your right.';
      if (/on your left/.test(t)) return 'You have arrived at your destination. Your destination is on your left.';
      return 'You have arrived at your destination. Your destination is straight ahead.';
    }
    if (/passed.*traffic light/.test(t)) return 'You have passed the traffic light.';
    if (/traffic light/.test(t)) return 'In 200 meters, there is a traffic light ahead.';
    if (/curve|bend/.test(t)) return 'In 200 meters, there is a sharp curve ahead. Slow down.';
    if (/u-turn|turn around/.test(t)) return 'Make a U-turn now when safe.';
    if (/another road|recalculating|route updated/.test(t)) {
      return 'You turned onto another road. Adjusting the route to match your current road.';
    }
    if (/continue straight/.test(t)) return 'Continue straight.';
    if (/turn left/.test(t)) return 'Turn left now.';
    if (/turn right/.test(t)) return 'Turn right now.';
    return 'Continue straight.';
  }

  if (/sampai ke destinasi|tiba di destinasi|sudah sampai/.test(t)) {
    if (/kanan/.test(t)) return 'Anda telah sampai ke destinasi. Destinasi anda berada di kanan.';
    if (/kiri/.test(t)) return 'Anda telah sampai ke destinasi. Destinasi anda berada di kiri.';
    return 'Anda telah sampai ke destinasi. Destinasi anda berada di depan.';
  }
  if (/melepasi lampu isyarat/.test(t)) return 'Anda telah melepasi lampu isyarat.';
  if (/lampu isyarat/.test(t)) return 'Dalam 200 meter ada lampu isyarat di hadapan.';
  if (/selekoh/.test(t)) return 'Dalam 200 meter ada selekoh tajam. Perlahankan kenderaan.';
  if (/pusingan u|pusing balik/.test(t)) return 'Buat pusingan U sekarang apabila selamat.';
  if (/jalan lain|arah baharu|laluan diubah|berpusing semula/.test(t)) {
    return 'Anda masuk jalan lain. Laluan sedang dilaraskan mengikut jalan anda sekarang.';
  }
  if (/^(teruskan|jalan terus|ikut lurus)/.test(t)) return 'Teruskan perjalanan lurus.';
  if (/(belok kiri|simpang kiri)/.test(t)) return 'Belok kiri sekarang.';
  if (/(belok kanan|simpang kanan)/.test(t)) return 'Belok kanan sekarang.';
  return 'Teruskan perjalanan lurus.';
}

class SmartVoiceEngine {
  private queue: QueuedSpeech[] = [];
  private speaking = false;
  private lastSpokenAt = 0;
  private lastSpokenText = '';
  private minGapMs = 1800;
  private activeAudio: HTMLAudioElement | null = null;
  private persistentAudio: HTMLAudioElement | null = null;
  private audioContext: AudioContext | null = null;
  private activeSourceNode: AudioBufferSourceNode | null = null;
  private unlocked = false;
  private aiCooldownUntil = 0;
  private playbackToken = 0;
  private audioUrlCache = new Map<string, string>();

  /**
   * Unlocks audio playback on mobile browsers (Android Chrome, iOS Safari, WebViews)
   * so asynchronous navigation voice announcements always play aloud instead of getting
   * silently blocked by autoplay policies. Call synchronously inside a user tap handler.
   */
  public unlock(): void {
    if (typeof window === 'undefined') return;
    try {
      if (!this.persistentAudio) {
        const audio = new Audio();
        audio.setAttribute('playsinline', 'true');
        audio.preload = 'auto';
        this.persistentAudio = audio;
      }
      if (!this.unlocked) {
        // Tiny valid silent PCM WAV data URI to bless the persistent <audio> element
        const silentWav =
          'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
        this.persistentAudio.src = silentWav;
        this.persistentAudio.volume = 0.01;
        this.persistentAudio
          .play()
          .then(() => {
            this.unlocked = true;
            this.persistentAudio?.pause();
          })
          .catch(() => {});
      }
    } catch {
      // ignore
    }
    try {
      const Ctx = window.AudioContext || (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
      if (Ctx) {
        if (!this.audioContext) this.audioContext = new Ctx();
        if (this.audioContext.state === 'suspended') {
          this.audioContext.resume().catch(() => {});
        }
      }
    } catch {
      // ignore
    }
    if (isVoiceSupported()) {
      try {
        window.speechSynthesis.resume();
      } catch {
        // ignore
      }
    }
  }

  private makeCacheKey(text: string, voiceId: AiVoicePresetId, language: AppLanguage, tone: VoiceTone): string {
    return `${voiceId}|${language}|${tone}|${text}`;
  }

  private rememberBlobUrl(cacheKey: string, blob: Blob): string {
    const existing = this.audioUrlCache.get(cacheKey);
    if (existing) return existing;
    const url = URL.createObjectURL(blob);
    if (this.audioUrlCache.size >= 60) {
      const oldestKey = this.audioUrlCache.keys().next().value;
      if (oldestKey) {
        const oldUrl = this.audioUrlCache.get(oldestKey);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
        this.audioUrlCache.delete(oldestKey);
      }
    }
    this.audioUrlCache.set(cacheKey, url);
    return url;
  }

  private async fetchAiAudioUrl(
    text: string,
    voiceId: AiVoicePresetId,
    language: AppLanguage,
    tone: VoiceTone,
    isLiveNav = false,
  ): Promise<{url: string; voiceName?: string; cached: boolean} | null> {
    const cacheKey = this.makeCacheKey(text, voiceId, language, tone);

    // 1. Instant in-memory cache
    const existing = this.audioUrlCache.get(cacheKey);
    if (existing) {
      return {url: existing, cached: true};
    }

    // 2. Persistent IndexedDB cache (survives reload & offline driving!)
    const persisted = await getCachedVoiceClip(cacheKey);
    if (persisted?.blob) {
      const url = this.rememberBlobUrl(cacheKey, persisted.blob);
      return {url, voiceName: persisted.voiceName, cached: true};
    }

    // 2b. Same-voice + same-language clip regardless of tone so changing tone never breaks saved clips
    const sameVoicePersisted = await findSavedVoiceClipForText(voiceId, language, text);
    if (sameVoicePersisted?.blob) {
      const url = this.rememberBlobUrl(sameVoicePersisted.key, sameVoicePersisted.blob);
      return {url, voiceName: sameVoicePersisted.voiceName, cached: true};
    }

    // 3. Server AI TTS (skip network call during active 429 quota cooldown so navigation never stalls)
    if (Date.now() < this.aiCooldownUntil) {
      return null;
    }

    const timeoutMs = isLiveNav ? 7500 : 18000;
    const maxAttempts = isLiveNav ? 1 : 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({text, voiceId, language, tone}),
          signal: controller.signal,
        });
        if (res.status === 429) {
          const body = await res.json().catch(() => ({}));
          const retrySec = Number(body?.retryAfterSec);
          this.aiCooldownUntil = Date.now() + Math.min(120, Math.max(15, Number.isFinite(retrySec) ? retrySec : 45)) * 1000;
          return null;
        }
        if (res.status === 400 || res.status === 403) {
          return null;
        }
        if (!res.ok) {
          if (attempt + 1 < maxAttempts) {
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          return null;
        }
        const payload = await res.json();
        if (!payload?.available || !payload?.data) return null;
        const blob = base64ToBlob(payload.data, payload.mimeType || 'audio/wav');
        const voiceName = payload.voiceName || getAiVoicePreset(voiceId).name;
        void saveVoiceClip(cacheKey, blob, voiceId, voiceName);
        const url = this.rememberBlobUrl(cacheKey, blob);
        return {url, voiceName, cached: false};
      } catch {
        if (attempt + 1 < maxAttempts) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        return null;
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  }

  private async findSavedCanonicalAudio(
    text: string,
    voiceId: AiVoicePresetId,
    language: AppLanguage,
    cueKey?: SpeechCueKey,
  ): Promise<{url: string; voiceName?: string; cached: boolean} | null> {
    const canonical = resolveCanonicalPhrase(text, language, cueKey);
    if (!canonical) return null;
    const saved = await findSavedVoiceClipForText(voiceId, language, canonical);
    if (saved?.blob) {
      const url = this.rememberBlobUrl(saved.key, saved.blob);
      return {url, voiceName: saved.voiceName, cached: true};
    }
    return null;
  }

  public async saveCoreVoicePack(
    settings: VoiceSettings,
    onProgress?: (done: number, total: number) => void,
  ): Promise<{savedCount: number; newlySaved: number; total: number; rateLimited: boolean; retryAfterSec: number}> {
    const voiceId = settings.aiVoiceId || 'charon_deep';
    const preset = getAiVoicePreset(voiceId);
    const lang = preset.forcedLanguage || settings.language;
    const tone = settings.tone || 'standard';
    const phrases = buildCoreVoicePackPhrases(lang);
    let savedCount = 0;
    let newlySaved = 0;
    let rateLimited = false;

    for (let i = 0; i < phrases.length; i++) {
      const phrase = phrases[i];
      // Check if this exact voice+language clip is already saved (resume seamlessly without wasting quota!)
      const existing = await findSavedVoiceClipForText(voiceId, lang, phrase);
      if (existing?.blob) {
        savedCount += 1;
        this.rememberBlobUrl(existing.key, existing.blob);
        onProgress?.(i + 1, phrases.length);
        continue;
      }

      if (Date.now() < this.aiCooldownUntil) {
        rateLimited = true;
        break;
      }

      // Gentle spacing between live TTS calls so saving avoids triggering upstream 429 rate limits
      if (newlySaved > 0) {
        await new Promise((r) => setTimeout(r, 900));
      }

      const result = await this.fetchAiAudioUrl(phrase, voiceId, lang, tone, false);
      if (result?.url) {
        savedCount += 1;
        newlySaved += 1;
      } else if (Date.now() < this.aiCooldownUntil) {
        rateLimited = true;
        onProgress?.(i + 1, phrases.length);
        break;
      }
      onProgress?.(i + 1, phrases.length);
    }

    const retryAfterSec = rateLimited
      ? Math.max(5, Math.ceil((this.aiCooldownUntil - Date.now()) / 1000))
      : 0;
    return {savedCount, newlySaved, total: phrases.length, rateLimited, retryAfterSec};
  }

  public async getSavedVoiceCount(voiceId?: AiVoicePresetId): Promise<number> {
    return countVoiceClips(voiceId);
  }

  public async getSavedCountsByVoice(): Promise<Record<string, number>> {
    return getSavedCountsByVoice();
  }

  public async clearSavedVoices(): Promise<void> {
    for (const url of this.audioUrlCache.values()) {
      URL.revokeObjectURL(url);
    }
    this.audioUrlCache.clear();
    await clearVoiceClips();
  }

  private playAudioUrl(
    url: string,
    settings: VoiceSettings,
    token: number,
    onDone: () => void,
    fallbackText?: string,
  ): void {
    const audio = this.persistentAudio || new Audio();
    audio.setAttribute('playsinline', 'true');
    this.activeAudio = audio;

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      audio.onended = null;
      audio.onerror = null;
      if (this.activeAudio === audio) this.activeAudio = null;
      if (token === this.playbackToken) onDone();
    };

    const tryWebAudioFallback = async () => {
      if (finished || token !== this.playbackToken) return;
      try {
        const Ctx = window.AudioContext || (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
        if (Ctx) {
          if (!this.audioContext) this.audioContext = new Ctx();
          if (this.audioContext.state === 'suspended') await this.audioContext.resume();
          const resp = await fetch(url);
          const buf = await resp.arrayBuffer();
          const decoded = await this.audioContext.decodeAudioData(buf);
          if (token !== this.playbackToken || finished) return;
          const src = this.audioContext.createBufferSource();
          const gain = this.audioContext.createGain();
          gain.gain.value = Math.max(0, Math.min(1, settings.volume));
          src.buffer = decoded;
          src.playbackRate.value = Math.max(0.75, Math.min(1.35, settings.rate || 1));
          src.connect(gain);
          gain.connect(this.audioContext.destination);
          this.activeSourceNode = src;
          src.onended = () => {
            if (this.activeSourceNode === src) this.activeSourceNode = null;
            finish();
          };
          src.start(0);
          return;
        }
      } catch {
        // fall through to speech synthesis rescue only if audio playback itself was blocked
      }
      if (fallbackText && !finished && token === this.playbackToken) {
        this.speakDeviceFallback(fallbackText, settings, finish);
      } else {
        finish();
      }
    };

    try {
      audio.pause();
      audio.src = url;
      audio.currentTime = 0;
    } catch {
      // ignore reset errors
    }
    audio.volume = Math.max(0, Math.min(1, settings.volume));
    audio.playbackRate = Math.max(0.75, Math.min(1.35, settings.rate || 1));
    audio.onended = finish;
    audio.onerror = () => {
      void tryWebAudioFallback();
    };
    audio.play().catch(() => {
      void tryWebAudioFallback();
    });
  }

  private speakDeviceFallback(text: string, settings: VoiceSettings, onDone: () => void): VoiceMatchResult {
    const match = matchBestVoice(getAvailableVoices(), settings.language, settings.gender, settings.voiceURI);
    if (!isVoiceSupported()) {
      onDone();
      return match;
    }
    const utter = new SpeechSynthesisUtterance(text);
    if (match.voice) {
      utter.voice = match.voice;
      utter.lang = match.voice.lang;
    } else {
      utter.lang = settings.language === 'en' ? 'en-US' : 'ms-MY';
    }
    const {pitch, rate} = resolvePitchAndRate(settings);
    utter.volume = Math.max(0, Math.min(1, settings.volume));
    utter.rate = rate;
    utter.pitch = pitch;

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      onDone();
    };
    utter.onend = finish;
    utter.onerror = finish;

    try {
      window.speechSynthesis.speak(utter);
    } catch {
      finish();
    }
    return match;
  }

  public speak(
    text: string,
    settings: VoiceSettings,
    priority = 2,
    cueKey?: SpeechCueKey,
    allowCanonicalFallback = true,
  ): void {
    if (!settings.enabled || !text.trim()) return;
    const now = Date.now();
    // Deduplicate identical prompt within 5 seconds
    if (text === this.lastSpokenText && now - this.lastSpokenAt < 5000) return;

    // Urgent commands (arrival / turn now) preempt queue
    if (priority >= 4) {
      this.stop();
    } else if (this.queue.some((q) => q.text === text)) {
      return;
    } else if (this.queue.length >= 3) {
      // Keep highest-priority cues only so audio never lags behind driving
      this.queue.sort((a, b) => b.priority - a.priority);
      this.queue = this.queue.slice(0, 2);
    }

    this.queue.push({text, priority, queuedAt: now, cueKey, allowCanonicalFallback});
    this.queue.sort((a, b) => b.priority - a.priority || a.queuedAt - b.queuedAt);
    this.pump(settings);
  }

  public async test(settings: VoiceSettings): Promise<VoiceTestResult> {
    const preset = getAiVoicePreset(settings.aiVoiceId);
    const effectiveLang = preset.forcedLanguage || settings.language;
    const sampleText =
      preset.id === 'defaults_google_maps'
        ? 'In 200 meters, turn left onto Jalan Ampang, then continue straight toward your destination.'
        : effectiveLang === 'en'
          ? `Hello, I am ${preset.name} from Imran Maps. Turn left in 500 meters, then continue straight.`
          : `Hai, saya ${preset.name} dari Imran Maps. Belok kiri dalam 500 meter, kemudian teruskan perjalanan.`;

    const effectiveSettings: VoiceSettings = {...settings, language: effectiveLang};
    this.unlock();
    this.stop();
    const token = this.playbackToken;
    const lockAi = settings.lockAiVoice !== false;

    if ((settings.engineMode || 'ai') === 'ai') {
      const aiAudio = await this.fetchAiAudioUrl(
        sampleText,
        settings.aiVoiceId || 'charon_deep',
        effectiveLang,
        settings.tone || 'standard',
      );
      if (token !== this.playbackToken) {
        return {usedFallback: false, reason: 'ai', voiceName: preset.name};
      }
      if (aiAudio?.url) {
        this.playAudioUrl(aiAudio.url, effectiveSettings, token, () => {}, sampleText);
        return {
          usedFallback: false,
          reason: aiAudio.cached ? 'ai_cached' : 'ai',
          voiceName: aiAudio.voiceName || preset.name,
        };
      }
      // Check if ANY clip is saved locally for this exact voice persona so preview still plays that voice!
      const savedAny = await getAnySavedClipForVoice(settings.aiVoiceId || 'charon_deep', effectiveLang);
      if (savedAny?.blob && token === this.playbackToken) {
        const savedUrl = this.rememberBlobUrl(savedAny.key, savedAny.blob);
        this.playAudioUrl(savedUrl, effectiveSettings, token, () => {});
        return {
          usedFallback: false,
          reason: 'ai_cached',
          voiceName: savedAny.voiceName || preset.name,
        };
      }
      // Keep selected AI voice locked — NEVER silently revert to robotic device voice!
      if (lockAi) {
        return {usedFallback: false, reason: 'ai_unavailable', voiceName: preset.name};
      }
    }

    const match = this.speakDeviceFallback(sampleText, effectiveSettings, () => {});
    return {usedFallback: true, reason: match.reason, voiceName: match.voice?.name};
  }

  public async previewPreset(settings: VoiceSettings, presetId: AiVoicePresetId): Promise<VoiceTestResult> {
    const preset = getAiVoicePreset(presetId);
    return this.test({
      ...settings,
      engineMode: 'ai',
      aiVoiceId: presetId,
      gender: preset.gender,
      language: preset.forcedLanguage || settings.language,
    });
  }

  public stop(): void {
    this.playbackToken += 1;
    this.queue = [];
    this.speaking = false;
    if (this.activeAudio) {
      try {
        this.activeAudio.onended = null;
        this.activeAudio.onerror = null;
        this.activeAudio.pause();
        this.activeAudio.currentTime = 0;
      } catch {
        // ignore
      }
      this.activeAudio = null;
    }
    if (this.activeSourceNode) {
      try {
        this.activeSourceNode.onended = null;
        this.activeSourceNode.stop();
      } catch {
        // ignore
      }
      this.activeSourceNode = null;
    }
    if (isVoiceSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }

  private pump(settings: VoiceSettings): void {
    if (this.speaking || this.queue.length === 0) return;
    const elapsed = Date.now() - this.lastSpokenAt;
    const next = this.queue[0];

    if (elapsed < this.minGapMs && next.priority < 4) {
      setTimeout(() => this.pump(settings), Math.max(250, this.minGapMs - elapsed));
      return;
    }

    this.queue.shift();
    // Drop stale low-priority prompts older than 12s
    if (Date.now() - next.queuedAt > 12000 && next.priority < 3) {
      this.pump(settings);
      return;
    }

    this.speaking = true;
    this.lastSpokenText = next.text;
    this.lastSpokenAt = Date.now();
    const token = this.playbackToken;

    const finish = () => {
      if (token !== this.playbackToken) return;
      this.speaking = false;
      this.lastSpokenAt = Date.now();
      setTimeout(() => this.pump(settings), 260);
    };

    if ((settings.engineMode || 'ai') === 'ai') {
      const voiceId = settings.aiVoiceId || 'charon_deep';
      const preset = getAiVoicePreset(voiceId);
      const effectiveLang = preset.forcedLanguage || settings.language;
      const effectiveSettings: VoiceSettings = {...settings, language: effectiveLang};
      const lockAi = settings.lockAiVoice !== false;
      this.fetchAiAudioUrl(
        next.text,
        voiceId,
        effectiveLang,
        settings.tone || 'standard',
        true,
      )
        .then(async (aiAudio) => {
          if (token !== this.playbackToken) return;
          if (aiAudio?.url) {
            this.playAudioUrl(aiAudio.url, effectiveSettings, token, finish, lockAi ? undefined : next.text);
            return;
          }
          // Try matching a canonical saved clip ONLY when its meaning/timing matches (never say "turn now" 200m early!)
          if (next.allowCanonicalFallback !== false) {
            const canonical = await this.findSavedCanonicalAudio(next.text, voiceId, effectiveLang, next.cueKey);
            if (token !== this.playbackToken) return;
            if (canonical?.url) {
              this.playAudioUrl(canonical.url, effectiveSettings, token, finish, lockAi ? undefined : next.text);
              return;
            }
          }
          if (!lockAi) {
            this.speakDeviceFallback(next.text, effectiveSettings, finish);
          } else {
            // Strictly stay locked to the chosen AI voice — never switch to robotic device voice!
            finish();
          }
        })
        .catch(() => {
          if (token === this.playbackToken) finish();
        });
      return;
    }

    this.speakDeviceFallback(next.text, settings, finish);
  }
}

export const voiceEngine = new SmartVoiceEngine();
