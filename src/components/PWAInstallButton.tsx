import React, {useState} from 'react';
import {Download, WifiOff, X} from 'lucide-react';
import {useOnlineStatus, usePWAInstall} from '../hooks/usePWAInstall';
import type {AppLanguage} from '../types/navigation';
import {getStrings} from '../utils/i18n';

interface PWAInstallButtonProps {
  language: AppLanguage;
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({language, compact = false}) => {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const s = getStrings(language);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className={`flex items-center justify-center gap-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-semibold transition-colors whitespace-nowrap shrink-0 ${
          compact ? 'px-3 min-h-[44px] text-xs' : 'w-full px-4 min-h-[48px] text-sm'
        }`}
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>{s.installApp}</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={`flex items-center justify-center gap-2 rounded-xl bg-[#1C1829] border border-purple-500/40 hover:border-purple-400 text-purple-100 font-medium transition-colors whitespace-nowrap shrink-0 ${
            compact ? 'px-3 min-h-[44px] text-xs' : 'w-full px-4 min-h-[48px] text-sm'
          }`}
        >
          <Download className="w-4 h-4 shrink-0" />
          <span>{s.installApp}</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
            <div className="w-full max-w-sm rounded-2xl bg-[#12101A] border border-[#2E2547] p-5 text-slate-100 shadow-2xl">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-base font-semibold font-[var(--font-display)]">{s.installApp} (iOS)</h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label={s.close}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-white/10"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="mt-3 text-sm text-slate-300 leading-relaxed">
                {language === 'en' ? (
                  <>
                    1. Tap the <strong>Share</strong> button in Safari.
                    <br />
                    2. Scroll down and select <strong>Add to Home Screen</strong>.
                  </>
                ) : (
                  <>
                    1. Tekan butang <strong>Kongsi (Share)</strong> di Safari.
                    <br />
                    2. Tatal ke bawah dan pilih <strong>Tambah ke Skrin Utama</strong>.
                  </>
                )}
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full min-h-[44px] rounded-xl bg-purple-600 hover:bg-purple-500 text-sm font-semibold text-white"
              >
                {s.close}
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC<{language: AppLanguage}> = ({language}) => {
  const isOnline = useOnlineStatus();
  const s = getStrings(language);
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-xl bg-amber-950/90 border border-amber-500/50 px-3 py-2 text-xs text-amber-100 backdrop-blur-md shadow-lg"
    >
      <WifiOff className="w-4 h-4 text-amber-400 shrink-0" />
      <span className="truncate">{s.offlineBanner}</span>
    </div>
  );
};
