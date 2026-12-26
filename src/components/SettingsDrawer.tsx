import React, {useEffect, useState} from 'react';
import {
  Bookmark,
  BookmarkCheck,
  Briefcase,
  Compass,
  GraduationCap,
  HardDriveDownload,
  Home,
  Layers,
  List,
  Loader2,
  Lock,
  Navigation,
  Play,
  RefreshCw,
  ShieldCheck,
  Store,
  Tag,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type {
  AiVoicePresetId,
  AppLanguage,
  AppSettings,
  MapDisplayMode,
  NavigationRoute,
  PlaceResult,
  SavedOfflineRoute,
  ServerCapabilities,
  TaggedPlace,
  TrafficLevel,
  VoiceEngineMode,
  VoiceGender,
  VoiceTone,
} from '../types/navigation';
import {AI_VOICE_PRESETS, getAiVoicePreset} from '../utils/aiVoices';
import {computeStepVertexIndices, formatDistance, formatDuration} from '../utils/geo';
import {getStrings, getTrafficLabel, TRAFFIC_COLORS} from '../utils/i18n';
import {buildStepInstruction, getAvailableVoices, getCoreVoicePackTotal, isVoiceSupported, matchBestVoice, voiceEngine} from '../utils/voiceEngine';
import {PlaceThumbnail} from './PlaceThumbnail';
import {PWAInstallButton} from './PWAInstallButton';

export type DrawerTab = 'layers' | 'voice' | 'routes' | 'offline';

interface SettingsDrawerProps {
  open: boolean;
  initialTab: DrawerTab;
  settings: AppSettings;
  capabilities: ServerCapabilities | null;
  activeRoute: NavigationRoute | null;
  trafficUpdatedAt: string | null;
  trafficAvailable: boolean;
  trafficOverallLevel: TrafficLevel;
  savedRoutes: SavedOfflineRoute[];
  favorites: PlaceResult[];
  recentPlaces: PlaceResult[];
  taggedPlaces: TaggedPlace[];
  onClose: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onUpdateVoice: (patch: Partial<AppSettings['voice']>) => void;
  onRefreshTraffic: () => void;
  onSaveCurrentOffline: () => void;
  onLoadOfflineRoute: (saved: SavedOfflineRoute) => void;
  onDeleteOfflineRoute: (id: string) => void;
  onSelectPlace: (place: PlaceResult) => void;
  onRemoveFavorite: (id: string) => void;
  onNavigateTaggedPlace: (place: TaggedPlace) => void;
  onRemoveTaggedPlace: (id: string) => void;
}

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  open,
  initialTab,
  settings,
  capabilities,
  activeRoute,
  trafficUpdatedAt,
  trafficAvailable,
  trafficOverallLevel,
  savedRoutes,
  favorites,
  recentPlaces,
  taggedPlaces,
  onClose,
  onUpdateSettings,
  onUpdateVoice,
  onRefreshTraffic,
  onSaveCurrentOffline,
  onLoadOfflineRoute,
  onDeleteOfflineRoute,
  onSelectPlace,
  onRemoveFavorite,
  onNavigateTaggedPlace,
  onRemoveTaggedPlace,
}) => {
  const [tab, setTab] = useState<DrawerTab>(initialTab);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);
  const [voiceFilter, setVoiceFilter] = useState<'all' | VoiceGender>('all');
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [savedClipCount, setSavedClipCount] = useState<number>(0);
  const [savedCountsByVoice, setSavedCountsByVoice] = useState<Record<string, number>>({});
  const [savingVoicePack, setSavingVoicePack] = useState<{done: number; total: number} | null>(null);
  const [voiceSavedBanner, setVoiceSavedBanner] = useState<string | null>(null);

  const s = getStrings(settings.language);
  const voiceSupported = isVoiceSupported();
  const activeEngineMode: VoiceEngineMode = settings.voice.engineMode || 'ai';
  const activeAiPreset = getAiVoicePreset(settings.voice.aiVoiceId);
  const lockAiVoice = settings.voice.lockAiVoice !== false;

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || tab !== 'voice') return;
    let active = true;
    voiceEngine.getSavedCountsByVoice().then((map) => {
      if (!active) return;
      setSavedCountsByVoice(map);
      setSavedClipCount(map[activeAiPreset.id] || 0);
    });
    return () => {
      active = false;
    };
  }, [open, tab, activeAiPreset.id]);

  useEffect(() => {
    if (!voiceSupported) return;
    const load = () => setVoices(getAvailableVoices());
    load();
    window.speechSynthesis.addEventListener?.('voiceschanged', load);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', load);
    };
  }, [voiceSupported, open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const voiceMatch = matchBestVoice(
    voices,
    settings.voice.language,
    settings.voice.gender,
    settings.voice.voiceURI,
  );

  const handleTestVoice = async () => {
    setPreviewingId('__test__');
    setVoiceNotice(null);
    try {
      const res = await voiceEngine.test(settings.voice);
      if (res.reason === 'unsupported') {
        setVoiceNotice(s.voiceUnsupported);
      } else if (res.reason === 'ai_unavailable') {
        setVoiceNotice(s.aiVoiceTempRetry);
      } else if (activeEngineMode === 'ai' && res.usedFallback) {
        setVoiceNotice(s.aiVoiceErrorFallback);
      } else if (res.usedFallback) {
        setVoiceNotice(s.voiceFallbackNotice);
      } else {
        setVoiceNotice(null);
        const map = await voiceEngine.getSavedCountsByVoice();
        setSavedCountsByVoice(map);
        setSavedClipCount(map[activeAiPreset.id] || 0);
      }
    } finally {
      setPreviewingId(null);
    }
  };

  const handleSelectAndPreviewAiVoice = async (presetId: AiVoicePresetId) => {
    const preset = getAiVoicePreset(presetId);
    const nextLang = preset.forcedLanguage || settings.voice.language;
    const patch = {
      engineMode: 'ai' as const,
      aiVoiceId: presetId,
      gender: preset.gender,
      lockAiVoice: true,
      language: nextLang,
    };
    onUpdateVoice(patch);
    setPreviewingId(presetId);
    setVoiceNotice(null);
    setVoiceSavedBanner(null);
    try {
      const res = await voiceEngine.previewPreset(
        {...settings.voice, ...patch},
        presetId,
      );
      if (res.reason === 'ai_unavailable') {
        setVoiceNotice(s.aiVoiceTempRetry);
      } else if (res.usedFallback) {
        setVoiceNotice(s.aiVoiceErrorFallback);
      }
      const map = await voiceEngine.getSavedCountsByVoice();
      setSavedCountsByVoice(map);
      setSavedClipCount(map[presetId] || 0);
    } finally {
      setPreviewingId(null);
    }
  };

  const handleSaveAiVoiceOffline = async () => {
    const packLang = activeAiPreset.forcedLanguage || settings.voice.language;
    const packTotal = getCoreVoicePackTotal(packLang);
    setSavingVoicePack({done: 0, total: packTotal});
    setVoiceSavedBanner(null);
    setVoiceNotice(null);
    onUpdateVoice({engineMode: 'ai', aiVoiceId: activeAiPreset.id, gender: activeAiPreset.gender, lockAiVoice: true, language: packLang});
    try {
      const res = await voiceEngine.saveCoreVoicePack(
        {...settings.voice, engineMode: 'ai', aiVoiceId: activeAiPreset.id, gender: activeAiPreset.gender, lockAiVoice: true, language: packLang},
        (done, total) => setSavingVoicePack({done, total}),
      );
      const map = await voiceEngine.getSavedCountsByVoice();
      setSavedCountsByVoice(map);
      setSavedClipCount(map[activeAiPreset.id] || 0);
      if (res.rateLimited) {
        const msg =
          settings.language === 'en'
            ? `${res.savedCount}/${res.total} clips saved for ${activeAiPreset.name}. Temporary limit reached — tap Save again in ~${res.retryAfterSec}s to finish the rest.`
            : `${res.savedCount}/${res.total} klip disimpan untuk ${activeAiPreset.name}. Had sementara dicapai — tekan Simpan semula dalam ~${res.retryAfterSec}s untuk lengkapkan baki klip.`;
        if (res.savedCount > 0) setVoiceSavedBanner(msg);
        else setVoiceNotice(msg);
      } else if (res.savedCount > 0) {
        setVoiceSavedBanner(`${s.savedVoiceSuccess}: ${activeAiPreset.name} (${res.savedCount}/${res.total})`);
      } else {
        setVoiceNotice(s.aiVoiceTempRetry);
      }
    } finally {
      setSavingVoicePack(null);
    }
  };

  const handleClearVoiceCache = async () => {
    await voiceEngine.clearSavedVoices();
    setSavedCountsByVoice({});
    setSavedClipCount(0);
    setVoiceSavedBanner(null);
  };

  const handleSaveOfflineClick = () => {
    onSaveCurrentOffline();
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 2600);
  };

  const tabs: Array<{id: DrawerTab; label: string; icon: React.ReactNode}> = [
    {id: 'layers', label: s.layersTitle, icon: <Layers className="w-4 h-4 shrink-0" />},
    {id: 'voice', label: s.voiceTitle, icon: <Volume2 className="w-4 h-4 shrink-0" />},
    {id: 'routes', label: s.stepsList, icon: <List className="w-4 h-4 shrink-0" />},
    {id: 'offline', label: s.savedTitle, icon: <HardDriveDownload className="w-4 h-4 shrink-0" />},
  ];

  const mapModes: Array<{id: MapDisplayMode; label: string; desc: string}> = [
    {id: 'standard', label: s.mapStandard, desc: settings.language === 'en' ? 'OpenStreetMap roads & names' : 'Jalan, bangunan & nama tempat OSM'},
    {id: 'satellite', label: s.mapSatellite, desc: settings.language === 'en' ? 'Aerial imagery + labels' : 'Imej satelit + label jalan'},
    {id: 'terrain', label: s.mapTerrain, desc: settings.language === 'en' ? 'Mountains, hills & contours' : 'Gunung, bukit, hutan & sungai'},
    {id: '3d', label: s.map3d, desc: settings.language === 'en' ? '3D buildings & terrain relief' : 'Bangunan 3D & bentuk muka bumi'},
  ];

  const trafficLegend: Array<{level: TrafficLevel; label: string}> = [
    {level: 'blue', label: s.trafficBlue},
    {level: 'yellow', label: s.trafficYellow},
    {level: 'red', label: s.trafficRed},
    {level: 'black', label: s.trafficBlack},
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center md:justify-end bg-black/65 backdrop-blur-sm md:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={s.settingsTitle}
        className="w-full md:w-[440px] max-h-[88dvh] md:max-h-[92dvh] flex flex-col rounded-t-3xl md:rounded-3xl bg-[#12101A] border border-[#2E2547] shadow-2xl shadow-black/70 overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[#2A233A] shrink-0">
          <div className="flex items-center gap-2.5">
            <Compass className="w-5 h-5 text-purple-400" />
            <h2 className="text-base font-semibold font-[var(--font-display)] text-white">
              {s.brand} · {s.settingsTitle}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={s.close}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-300 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Navigation tabs */}
        <div className="grid grid-cols-4 gap-1 p-2 bg-[#09090D]/60 border-b border-[#2A233A] shrink-0">
          {tabs.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex flex-col items-center justify-center gap-1 rounded-xl px-1.5 py-2 min-h-[48px] text-[11px] font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-purple-600 text-white'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-white/5'
                }`}
              >
                {item.icon}
                <span className="truncate max-w-full">{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {tab === 'layers' && (
            <>
              <div>
                <h3 className="text-xs font-medium text-purple-300 mb-2.5">{s.layersTitle}</h3>
                <div className="grid grid-cols-2 gap-2.5">
                  {mapModes.map((m) => {
                    const active = settings.mapMode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => onUpdateSettings({mapMode: m.id})}
                        className={`text-left rounded-2xl p-3 min-h-[68px] border transition-colors ${
                          active
                            ? 'bg-purple-600/20 border-purple-400 text-white'
                            : 'bg-[#09090D]/60 border-[#2A233A] text-slate-300 hover:border-purple-500/40'
                        }`}
                      >
                        <div className="text-sm font-semibold">{m.label}</div>
                        <div className="text-[11px] text-slate-400 mt-0.5 leading-snug">{m.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 py-3 border-y border-[#2A233A]">
                <span className="text-sm text-slate-200">{settings.darkMapBase ? s.mapAppearanceDark : s.mapAppearanceDay}</span>
                <div className="flex items-center gap-1 p-1 bg-[#09090D] rounded-xl border border-[#2A233A]">
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({darkMapBase: true})}
                    className={`px-3 min-h-[38px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      settings.darkMapBase ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {s.mapAppearanceDark}
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdateSettings({darkMapBase: false})}
                    className={`px-3 min-h-[38px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                      !settings.darkMapBase ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {s.mapAppearanceDay}
                  </button>
                </div>
              </div>

              {/* Traffic Legend & Real Status */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-white">
                    {trafficAvailable ? getTrafficLabel(trafficOverallLevel, settings.language) : s.trafficDataUnavailable}
                  </span>
                  <button
                    type="button"
                    onClick={onRefreshTraffic}
                    className="flex items-center gap-1.5 px-3 min-h-[38px] rounded-xl bg-[#1C1829] border border-[#2E2547] hover:border-purple-400 text-xs text-purple-200 whitespace-nowrap"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{s.refreshTraffic}</span>
                  </button>
                </div>

                {!trafficAvailable && (
                  <p className="text-xs text-amber-300/90 leading-relaxed">
                    {s.trafficDataUnavailableNote}
                  </p>
                )}

                {trafficUpdatedAt && (
                  <p className="text-[11px] text-slate-400 font-mono tabular-nums">
                    {s.trafficUpdated}: {new Date(trafficUpdatedAt).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', second: '2-digit'})}
                  </p>
                )}

                <div className="grid grid-cols-1 gap-2">
                  {trafficLegend.map((item) => (
                    <div key={item.level} className="flex items-center gap-2.5 text-xs text-slate-200">
                      <span
                        className={`h-3.5 w-8 rounded-sm shrink-0 border ${
                          item.level === 'black' ? 'border-slate-300' : 'border-white/25'
                        }`}
                        style={{backgroundColor: TRAFFIC_COLORS[item.level]}}
                      />
                      <span>{item.label}</span>
                    </div>
                  ))}
                </div>
                {trafficAvailable && activeRoute?.trafficSource !== 'tomtom_live' && (
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    {s.trafficHonestProfileNote}
                  </p>
                )}

                <label className="flex items-center justify-between gap-3 pt-2 cursor-pointer min-h-[44px]">
                  <span className="text-sm text-slate-200">{settings.language === 'en' ? 'Show traffic flow overlay' : 'Paparkan warna trafik pada laluan'}</span>
                  <input
                    type="checkbox"
                    checked={settings.showTrafficLayer}
                    onChange={(e) => onUpdateSettings({showTrafficLayer: e.target.checked})}
                    className="h-5 w-5 accent-purple-500 rounded"
                  />
                </label>
              </div>

              {/* Traffic Lights System */}
              <div className="pt-3 border-t border-[#2A233A] space-y-2">
                <label className="flex items-center justify-between gap-3 cursor-pointer min-h-[44px]">
                  <span className="text-sm font-medium text-white">{s.trafficLightsLabel}</span>
                  <input
                    type="checkbox"
                    checked={settings.showTrafficLights}
                    onChange={(e) => onUpdateSettings({showTrafficLights: e.target.checked})}
                    className="h-5 w-5 accent-purple-500 rounded"
                  />
                </label>
                <p className="text-xs text-slate-400 leading-relaxed">{s.trafficLightsNote}</p>
              </div>

              {capabilities && (
                <div className="pt-3 border-t border-[#2A233A] text-[11px] text-slate-400 space-y-1">
                  <div>Routing: {capabilities.routingProvider}</div>
                  <div>Geocoding: {capabilities.geocodingProvider}</div>
                  <div>{s.trafficLightsLabel}: {capabilities.trafficLightsProvider}</div>
                </div>
              )}
            </>
          )}

          {tab === 'voice' && (
            <>
              <div className="space-y-4">
                {/* App language */}
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm text-slate-200">{s.appLanguage}</span>
                  <div className="flex items-center gap-1 p-1 bg-[#09090D] rounded-xl border border-[#2A233A]">
                    {(['ms', 'en'] as AppLanguage[]).map((lng) => (
                      <button
                        key={lng}
                        type="button"
                        onClick={() => {
                          onUpdateSettings({language: lng});
                          onUpdateVoice({language: lng, voiceURI: ''});
                        }}
                        className={`px-3.5 min-h-[38px] rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                          settings.language === lng ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {lng === 'ms' ? 'Bahasa Melayu' : 'English'}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Voice enabled toggle */}
                <label className="flex items-center justify-between gap-3 cursor-pointer min-h-[44px] border-t border-[#2A233A] pt-3">
                  <span className="text-sm font-medium text-white">{s.voiceEnabled}</span>
                  <input
                    type="checkbox"
                    checked={settings.voice.enabled}
                    onChange={(e) => onUpdateVoice({enabled: e.target.checked})}
                    className="h-5 w-5 accent-purple-500 rounded"
                  />
                </label>

                {!voiceSupported && (
                  <p className="text-xs text-amber-300 leading-relaxed">{s.voiceUnsupported}</p>
                )}

                {/* Voice Language */}
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm text-slate-200">{s.voiceLanguage}</span>
                  <div className="flex items-center gap-1 p-1 bg-[#09090D] rounded-xl border border-[#2A233A]">
                    {(['ms', 'en'] as AppLanguage[]).map((lng) => (
                      <button
                        key={lng}
                        type="button"
                        onClick={() => onUpdateVoice({language: lng, voiceURI: ''})}
                        className={`px-3 min-h-[38px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                          settings.voice.language === lng ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {lng === 'ms' ? 'Melayu' : 'English'}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Voice Source: Multi-persona AI Studio Voices vs Device TTS */}
                <div className="space-y-1.5">
                  <span className="block text-sm text-slate-200">{s.voiceEngineLabel}</span>
                  <div className="grid grid-cols-2 gap-1 p-1 bg-[#09090D] rounded-xl border border-[#2A233A]">
                    <button
                      type="button"
                      onClick={() => onUpdateVoice({engineMode: 'ai'})}
                      className={`px-3 min-h-[40px] rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                        activeEngineMode === 'ai' ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {s.voiceEngineAi}
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateVoice({engineMode: 'device'})}
                      className={`px-3 min-h-[40px] rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                        activeEngineMode === 'device' ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {s.voiceEngineDevice}
                    </button>
                  </div>
                </div>

                {activeEngineMode === 'ai' ? (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm text-slate-200">{s.aiVoicePersona}</span>
                      <div className="flex items-center gap-1 p-0.5 bg-[#09090D] rounded-lg border border-[#2A233A]">
                        {(
                          [
                            {id: 'all', label: s.aiVoiceAll},
                            {id: 'male', label: s.male},
                            {id: 'female', label: s.female},
                          ] as Array<{id: 'all' | VoiceGender; label: string}>
                        ).map((f) => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => setVoiceFilter(f.id)}
                            className={`px-2 min-h-[30px] rounded-md text-[11px] font-medium transition-colors whitespace-nowrap ${
                              voiceFilter === f.id ? 'bg-purple-600/80 text-white' : 'text-slate-400 hover:text-white'
                            }`}
                          >
                            {f.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {AI_VOICE_PRESETS.filter((v) => voiceFilter === 'all' || v.gender === voiceFilter).map((preset) => {
                        const selected = activeAiPreset.id === preset.id;
                        const isPlayingThis = previewingId === preset.id;
                        const role = settings.language === 'en' ? preset.roleEn : preset.roleMs;
                        const desc = settings.language === 'en' ? preset.descEn : preset.descMs;
                        const savedForThis = savedCountsByVoice[preset.id] || 0;
                        const packTotal = getCoreVoicePackTotal(preset.forcedLanguage || settings.voice.language);
                        const isWidePreset = preset.name.length > 16;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => handleSelectAndPreviewAiVoice(preset.id)}
                            className={`text-left rounded-xl p-2.5 min-h-[64px] border transition-colors flex items-center justify-between gap-2 ${
                              isWidePreset ? 'col-span-2' : ''
                            } ${
                              selected
                                ? 'bg-purple-600/20 border-purple-400 text-white'
                                : 'bg-[#09090D]/70 border-[#2A233A] text-slate-200 hover:border-purple-500/45'
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-baseline gap-1.5 min-w-0">
                                <span className={`text-sm font-semibold ${isWidePreset ? 'leading-tight' : 'truncate'}`}>{preset.name}</span>
                                <span className="text-[10px] text-purple-300 shrink-0">
                                  {preset.gender === 'male' ? s.male : s.female}
                                </span>
                                {savedForThis > 0 && (
                                  <span className="text-[10px] font-mono tabular-nums text-emerald-300 ml-auto shrink-0">
                                    {Math.min(savedForThis, packTotal)}/{packTotal}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] font-medium text-purple-200/95 truncate">{role}</div>
                              <div className="text-[10px] text-slate-400 truncate">{desc}</div>
                            </div>
                            <span
                              className={`shrink-0 h-8 w-8 rounded-lg flex items-center justify-center border ${
                                selected
                                  ? 'bg-purple-600 border-purple-300 text-white'
                                  : 'bg-[#1C1829] border-[#2E2547] text-purple-300'
                              }`}
                            >
                              {isPlayingThis ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Voice Gender (device mode) */}
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-sm text-slate-200">{s.voiceGender}</span>
                      <div className="flex items-center gap-1 p-1 bg-[#09090D] rounded-xl border border-[#2A233A]">
                        {(['female', 'male'] as VoiceGender[]).map((g) => (
                          <button
                            key={g}
                            type="button"
                            onClick={() => onUpdateVoice({gender: g, voiceURI: ''})}
                            className={`px-3.5 min-h-[38px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                              settings.voice.gender === g ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
                            }`}
                          >
                            {g === 'female' ? s.female : s.male}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Actual device voice selector */}
                    <div className="space-y-1.5">
                      <label htmlFor="imran-voice-select" className="block text-xs text-slate-400">
                        {s.deviceVoice}
                      </label>
                      <select
                        id="imran-voice-select"
                        value={settings.voice.voiceURI}
                        onChange={(e) => onUpdateVoice({voiceURI: e.target.value})}
                        className="w-full min-h-[44px] rounded-xl bg-[#09090D] border border-[#2E2547] px-3 text-sm text-slate-100 focus:border-purple-400"
                      >
                        <option value="">
                          {voiceMatch.voice
                            ? `${settings.language === 'en' ? 'Auto' : 'Automatik'}: ${voiceMatch.voice.name} (${voiceMatch.voice.lang})`
                            : settings.language === 'en'
                              ? 'Default System Voice'
                              : 'Suara Sistem Asal'}
                        </option>
                        {voices.map((v, idx) => (
                          <option key={`${v.voiceURI}::${v.lang}::${idx}`} value={v.voiceURI}>
                            {v.name} ({v.lang})
                          </option>
                        ))}
                      </select>
                    </div>
                  </>
                )}

                {/* Voice Tone / Style Variety */}
                <div className="space-y-1.5">
                  <span className="block text-sm text-slate-200">{s.voiceTone}</span>
                  <div className="grid grid-cols-4 gap-1 p-1 bg-[#09090D] rounded-xl border border-[#2A233A]">
                    {(
                      [
                        {id: 'standard', label: s.toneStandard},
                        {id: 'gentle', label: s.toneGentle},
                        {id: 'firm', label: s.toneFirm},
                        {id: 'bright', label: s.toneBright},
                      ] as Array<{id: VoiceTone; label: string}>
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => onUpdateVoice({tone: t.id})}
                        className={`px-2 min-h-[38px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                          (settings.voice.tone || 'standard') === t.id
                            ? 'bg-purple-600 text-white'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                {(voiceNotice || (activeEngineMode === 'device' && voiceSupported && voices.length > 0 && voiceMatch.usedFallback && !settings.voice.voiceURI)) && (
                  <p className="text-xs text-amber-300/90 leading-relaxed">
                    {voiceNotice || s.voiceFallbackNotice}
                  </p>
                )}

                {/* Volume Slider */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">{s.voiceVolume}</span>
                    <span className="font-mono tabular-nums text-purple-300">
                      {Math.round(settings.voice.volume * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={settings.voice.volume}
                    onChange={(e) => onUpdateVoice({volume: Number(e.target.value)})}
                    className="w-full accent-purple-500 h-2"
                  />
                </div>

                {/* Speech Rate Slider */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-slate-300">{s.voiceRate}</span>
                    <span className="font-mono tabular-nums text-purple-300">
                      {settings.voice.rate.toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.7}
                    max={1.4}
                    step={0.05}
                    value={settings.voice.rate}
                    onChange={(e) => onUpdateVoice({rate: Number(e.target.value)})}
                    className="w-full accent-purple-500 h-2"
                  />
                </div>

                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={handleTestVoice}
                      disabled={previewingId !== null || savingVoicePack !== null}
                      className="min-h-[48px] px-3 flex items-center justify-center gap-2 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-70 text-xs sm:text-sm font-semibold text-white transition-colors"
                    >
                      {previewingId === '__test__' ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                          <span className="truncate">{s.aiVoiceLoading}</span>
                        </>
                      ) : (
                        <>
                          <Volume2 className="w-4 h-4 shrink-0" />
                          <span className="truncate">
                            {s.testVoice}
                            {activeEngineMode === 'ai' ? ` · ${activeAiPreset.name}` : ''}
                          </span>
                        </>
                      )}
                    </button>

                    {activeEngineMode === 'ai' && (
                      <button
                        type="button"
                        onClick={handleSaveAiVoiceOffline}
                        disabled={savingVoicePack !== null}
                        className="min-h-[48px] px-3 flex items-center justify-center gap-2 rounded-xl bg-[#1C1829] border border-purple-400/60 hover:bg-purple-600/25 disabled:opacity-70 text-xs sm:text-sm font-semibold text-purple-100 transition-colors"
                      >
                        {savingVoicePack ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                            <span className="truncate">
                              {savingVoicePack.done}/{savingVoicePack.total}
                            </span>
                          </>
                        ) : (
                          <>
                            <BookmarkCheck className="w-4 h-4 shrink-0 text-purple-300" />
                            <span className="truncate">{s.saveVoiceBtn}</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>

                  {activeEngineMode === 'ai' && (
                    <div className="rounded-xl bg-[#09090D]/70 border border-[#2A233A] p-3 space-y-2">
                      <label className="flex items-center justify-between gap-3 cursor-pointer min-h-[36px]">
                        <span className="flex items-center gap-2 text-xs text-slate-200">
                          <Lock className="w-3.5 h-3.5 text-purple-300 shrink-0" />
                          <span>{s.lockAiVoice}</span>
                        </span>
                        <input
                          type="checkbox"
                          checked={lockAiVoice}
                          onChange={(e) => onUpdateVoice({lockAiVoice: e.target.checked})}
                          className="h-4.5 w-4.5 accent-purple-500 rounded shrink-0"
                        />
                      </label>
                      <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400 pt-1 border-t border-[#2A233A]">
                        <span>
                          {activeAiPreset.name} ·{' '}
                          <span className="font-mono tabular-nums text-purple-300">{savedClipCount}</span>{' '}
                          {s.savedClipsCount}
                        </span>
                        {savedClipCount > 0 && (
                          <button
                            type="button"
                            onClick={handleClearVoiceCache}
                            className="text-slate-400 hover:text-red-300 underline"
                          >
                            {s.clearVoiceCache}
                          </button>
                        )}
                      </div>
                      {voiceSavedBanner && (
                        <p className="text-[11px] text-emerald-400">{voiceSavedBanner}</p>
                      )}
                    </div>
                  )}
                </div>

                <div className="pt-3 border-t border-[#2A233A] space-y-1">
                  <label className="flex items-center justify-between gap-3 cursor-pointer min-h-[44px]">
                    <span className="text-sm text-slate-200">{s.distanceAdaptive}</span>
                    <input
                      type="checkbox"
                      checked={settings.voice.distanceAdaptive}
                      onChange={(e) => onUpdateVoice({distanceAdaptive: e.target.checked})}
                      className="h-5 w-5 accent-purple-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-3 cursor-pointer min-h-[44px]">
                    <span className="text-sm text-slate-200">{s.announceTrafficLights}</span>
                    <input
                      type="checkbox"
                      checked={settings.voice.announceTrafficLights}
                      onChange={(e) => onUpdateVoice({announceTrafficLights: e.target.checked})}
                      className="h-5 w-5 accent-purple-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-3 cursor-pointer min-h-[44px]">
                    <span className="text-sm text-slate-200">{s.announceTraffic}</span>
                    <input
                      type="checkbox"
                      checked={settings.voice.announceTrafficConditions}
                      onChange={(e) => onUpdateVoice({announceTrafficConditions: e.target.checked})}
                      className="h-5 w-5 accent-purple-500 rounded"
                    />
                  </label>
                </div>
              </div>
            </>
          )}

          {tab === 'routes' && (
            <div className="space-y-4">
              <div className="space-y-1 pb-3 border-b border-[#2A233A]">
                <label className="flex items-center justify-between gap-3 cursor-pointer min-h-[44px]">
                  <span className="text-sm text-slate-200">{s.avoidTollsToggle}</span>
                  <input
                    type="checkbox"
                    checked={settings.avoidTolls}
                    onChange={(e) => onUpdateSettings({avoidTolls: e.target.checked})}
                    className="h-5 w-5 accent-purple-500 rounded"
                  />
                </label>
                <label className="flex items-center justify-between gap-3 cursor-pointer min-h-[44px]">
                  <span className="text-sm text-slate-200">{s.autoReroute}</span>
                  <input
                    type="checkbox"
                    checked={settings.autoReroute}
                    onChange={(e) => onUpdateSettings({autoReroute: e.target.checked})}
                    className="h-5 w-5 accent-purple-500 rounded"
                  />
                </label>
              </div>

              {activeRoute ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>{s.stepsList}</span>
                    <span className="font-mono tabular-nums text-purple-300">
                      {formatDistance(activeRoute.distance, settings.language)} · {formatDuration(activeRoute.duration, settings.language)}
                    </span>
                  </div>
                  <div className="divide-y divide-[#2A233A]">
                    {(() => {
                      const coords = activeRoute?.geometry.coordinates;
                      const vIndices = coords ? computeStepVertexIndices(activeRoute.steps, coords) : [];
                      return activeRoute.steps.map((step, idx) => (
                        <div key={`${step.index}-${idx}`} className="py-2.5 flex items-start justify-between gap-3">
                          <div className="text-sm text-slate-100 leading-snug">
                            {buildStepInstruction(step, settings.language, coords, vIndices[idx])}
                            {step.hasToll && (
                              <span className="ml-2 text-[11px] text-amber-300">({s.tollYes})</span>
                            )}
                          </div>
                          <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                            {formatDistance(step.distance, settings.language)}
                          </span>
                        </div>
                      ));
                    })()}
                  </div>
                </div>
              ) : (
                <p className="text-sm text-slate-400 py-6 text-center">{s.tapMapHint}</p>
              )}
            </div>
          )}

          {tab === 'offline' && (
            <div className="space-y-5">
              <div className="space-y-2.5">
                {activeRoute && (
                  <button
                    type="button"
                    onClick={handleSaveOfflineClick}
                    className="w-full min-h-[48px] flex items-center justify-center gap-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-sm font-semibold text-white transition-colors"
                  >
                    <BookmarkCheck className="w-4 h-4" />
                    <span>{s.saveOffline}</span>
                  </button>
                )}
                {savedToast && (
                  <p className="text-xs text-emerald-400 text-center">{s.savedOfflineSuccess}</p>
                )}
                <PWAInstallButton language={settings.language} />
              </div>

              {/* Tagged Places (Rumah, Tempat Kerja, Sekolah, Kedai, Tersuai) */}
              <div className="space-y-2">
                <h3 className="text-xs font-medium text-purple-300">{s.taggedPlacesTitle}</h3>
                {taggedPlaces.length === 0 ? (
                  <p className="text-xs text-slate-400">{s.tagEmptyList}</p>
                ) : (
                  <div className="divide-y divide-[#2A233A]">
                    {taggedPlaces.map((tp) => {
                      const TagIcon =
                        tp.tagCategory === 'home'
                          ? Home
                          : tp.tagCategory === 'work'
                            ? Briefcase
                            : tp.tagCategory === 'school'
                              ? GraduationCap
                              : tp.tagCategory === 'shop'
                                ? Store
                                : Tag;
                      return (
                        <div key={`${tp.tagCategory}-${tp.id}`} className="py-2.5 flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              onNavigateTaggedPlace(tp);
                              onClose();
                            }}
                            className="flex items-center gap-2.5 text-left min-w-0 flex-1 hover:text-purple-300 transition-colors"
                          >
                            <PlaceThumbnail
                              place={tp}
                              language={settings.language}
                              fetchLive={false}
                              className="w-12 h-9 rounded-lg"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <TagIcon className="w-3.5 h-3.5 text-purple-300 shrink-0" />
                                <span className="text-sm font-semibold text-white truncate">{tp.tagLabel}</span>
                              </div>
                              <div className="text-[11px] text-slate-400 truncate">{tp.name}</div>
                            </div>
                          </button>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                onNavigateTaggedPlace(tp);
                                onClose();
                              }}
                              className="min-h-[38px] px-2.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-xs font-semibold text-white flex items-center gap-1"
                            >
                              <Navigation className="w-3 h-3" />
                              <span>{s.tagGoNow}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => onRemoveTaggedPlace(tp.id)}
                              aria-label={s.removeTagBtn}
                              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Saved Offline Routes */}
              <div className="space-y-2 pt-3 border-t border-[#2A233A]">
                <h3 className="text-xs font-medium text-purple-300">{s.savedTitle}</h3>
                {savedRoutes.length === 0 ? (
                  <p className="text-xs text-slate-400">{s.savedRoutesEmpty}</p>
                ) : (
                  <div className="divide-y divide-[#2A233A]">
                    {savedRoutes.map((sr) => (
                      <div key={sr.id} className="py-2.5 flex items-center justify-between gap-2.5">
                        <button
                          type="button"
                          onClick={() => {
                            onLoadOfflineRoute(sr);
                            onClose();
                          }}
                          className="flex items-center gap-2.5 text-left min-w-0 flex-1 py-0.5 hover:text-purple-300 transition-colors"
                        >
                          <PlaceThumbnail
                            place={sr.destination}
                            language={settings.language}
                            fetchLive={false}
                            className="w-12 h-9 rounded-lg"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-medium text-slate-100 truncate">{sr.destination.name}</div>
                            <div className="text-[11px] font-mono tabular-nums text-slate-400">
                              {formatDistance(sr.route.distance, settings.language)} · {formatDuration(sr.route.duration, settings.language)}
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteOfflineRoute(sr.id)}
                          aria-label={s.deleteRoute}
                          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-400 hover:text-red-400 hover:bg-red-500/10"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Favorites */}
              {favorites.length > 0 && (
                <div className="space-y-2 pt-3 border-t border-[#2A233A]">
                  <h3 className="text-xs font-medium text-purple-300">{s.favorites}</h3>
                  <div className="divide-y divide-[#2A233A]">
                    {favorites.map((fav) => (
                      <div key={fav.id} className="py-2 flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectPlace(fav);
                            onClose();
                          }}
                          className="flex items-center gap-2.5 text-left min-w-0 flex-1 hover:text-purple-300"
                        >
                          <PlaceThumbnail
                            place={fav}
                            language={settings.language}
                            fetchLive={false}
                            className="w-12 h-9 rounded-lg"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <Bookmark className="w-3.5 h-3.5 text-purple-400 shrink-0 fill-purple-400/40" />
                              <span className="text-sm font-medium text-slate-100 truncate">{fav.name}</span>
                            </div>
                            <div className="text-[11px] text-slate-400 truncate">{fav.displayName}</div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveFavorite(fav.id)}
                          aria-label={s.deleteRoute}
                          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl text-slate-400 hover:text-red-400"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Recent Places */}
              {recentPlaces.length > 0 && (
                <div className="space-y-2 pt-3 border-t border-[#2A233A]">
                  <h3 className="text-xs font-medium text-purple-300">{s.recentPlaces}</h3>
                  <div className="divide-y divide-[#2A233A]">
                    {recentPlaces.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          onSelectPlace(p);
                          onClose();
                        }}
                        className="w-full flex items-center gap-2.5 text-left py-2 hover:text-purple-300 transition-colors"
                      >
                        <PlaceThumbnail
                          place={p}
                          language={settings.language}
                          fetchLive={false}
                          className="w-12 h-9 rounded-lg"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium text-slate-100 truncate">{p.name}</div>
                          <div className="text-[11px] text-slate-400 truncate">{p.displayName}</div>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="pt-3 border-t border-[#2A233A] space-y-2 text-xs text-slate-400 leading-relaxed">
                <div className="flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 text-purple-400 shrink-0 mt-0.5" />
                  <span>{s.safetyNote}</span>
                </div>
                <p className="text-[11px] text-slate-500">{s.remoteHint}</p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
