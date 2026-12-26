import type {AiVoicePresetId, VoiceGender} from '../types/navigation';

export interface AiVoicePreset {
  id: AiVoicePresetId;
  name: string;
  gender: VoiceGender;
  geminiVoice: 'Charon' | 'Fenrir' | 'Puck' | 'Kore' | 'Zephyr';
  forcedLanguage?: 'en' | 'ms';
  roleMs: string;
  roleEn: string;
  descMs: string;
  descEn: string;
  style: string;
  fallbackPitch: number;
}

export const AI_VOICE_PRESETS: AiVoicePreset[] = [
  {
    id: 'charon_deep',
    name: 'Haris',
    gender: 'male',
    geminiVoice: 'Charon',
    roleMs: 'Suara Berat',
    roleEn: 'Deep Baritone',
    descMs: 'Garau, dalam & berwibawa',
    descEn: 'Low, deep & authoritative',
    style: 'Very deep, resonant, warm baritone male voice speaking clearly and calmly like a luxury car GPS navigator',
    fallbackPitch: 0.62,
  },
  {
    id: 'fenrir_bold',
    name: 'Hakim',
    gender: 'male',
    geminiVoice: 'Fenrir',
    roleMs: 'Tegas & Mantap',
    roleEn: 'Bold & Firm',
    descMs: 'Padu, fokus & yakin',
    descEn: 'Confident, sharp & steady',
    style: 'Bold, firm, confident male voice with crisp, energetic road-guidance delivery',
    fallbackPitch: 0.78,
  },
  {
    id: 'puck_friendly',
    name: 'Amir',
    gender: 'male',
    geminiVoice: 'Puck',
    roleMs: 'Ceria & Mesra',
    roleEn: 'Friendly & Upbeat',
    descMs: 'Muda, santai & ramah',
    descEn: 'Youthful, warm & upbeat',
    style: 'Warm, upbeat, friendly young male voice sounding natural, helpful, and encouraging',
    fallbackPitch: 0.96,
  },
  {
    id: 'charon_calm',
    name: 'Zul',
    gender: 'male',
    geminiVoice: 'Charon',
    roleMs: 'Tenang & Matang',
    roleEn: 'Calm & Mature',
    descMs: 'Perlahan, damai & jelas',
    descEn: 'Relaxed, smooth & reassuring',
    style: 'Mature, relaxed, soothing low-pitched male voice speaking smoothly at a measured unhurried pace',
    fallbackPitch: 0.7,
  },
  {
    id: 'kore_clear',
    name: 'Aisyah',
    gender: 'female',
    geminiVoice: 'Kore',
    roleMs: 'Jelas & Pro',
    roleEn: 'Clear & Pro',
    descMs: 'Kemasan radio & terang',
    descEn: 'Crisp, poised & articulate',
    style: 'Clear, poised, warm female voice like a professional navigation announcer',
    fallbackPitch: 1.04,
  },
  {
    id: 'zephyr_gentle',
    name: 'Yasmin',
    gender: 'female',
    geminiVoice: 'Zephyr',
    roleMs: 'Lembut & Tenang',
    roleEn: 'Soft & Gentle',
    descMs: 'Halus, sopan & nyaman',
    descEn: 'Soft, polite & soothing',
    style: 'Soft, gentle, soothing female voice speaking politely and calmly for stress-free driving',
    fallbackPitch: 1.12,
  },
  {
    id: 'kore_warm',
    name: 'Farah',
    gender: 'female',
    geminiVoice: 'Kore',
    roleMs: 'Ceria & Ramah',
    roleEn: 'Cheerful & Warm',
    descMs: 'Lincah, mesra & bertenaga',
    descEn: 'Bright, welcoming & lively',
    style: 'Cheerful, bright, welcoming female voice with natural lively intonation',
    fallbackPitch: 1.16,
  },
  {
    id: 'zephyr_steady',
    name: 'Nadia',
    gender: 'female',
    geminiVoice: 'Zephyr',
    roleMs: 'Tegas & Ringkas',
    roleEn: 'Crisp & Direct',
    descMs: 'Pantas, matang & yakin',
    descEn: 'Assured, direct & mature',
    style: 'Mature, slightly lower-pitched, assured female voice delivering direct, confident navigation instructions',
    fallbackPitch: 0.92,
  },
  {
    id: 'defaults_google_maps',
    name: 'Defaults Google Maps Voice',
    gender: 'female',
    geminiVoice: 'Kore',
    forcedLanguage: 'en',
    roleMs: 'English · Wanita Klasik',
    roleEn: 'English · Classic Female',
    descMs: 'Gaya suara navigasi English jelas & tenang',
    descEn: 'Crisp, neutral classic turn-by-turn English voice',
    style: 'Neutral, ultra-clear, calm, classic turn-by-turn English GPS navigation female voice with crisp, even pacing and concise studio delivery, no overly emotional inflection',
    fallbackPitch: 1.0,
  },
];

export function getAiVoicePreset(id?: string): AiVoicePreset {
  return AI_VOICE_PRESETS.find((v) => v.id === id) || AI_VOICE_PRESETS[0];
}
