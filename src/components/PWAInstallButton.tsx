import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';
import { useLanguage } from '../lib/i18n';

export const PWAInstallButton: React.FC<{ variant?: 'compact' | 'card' }> = ({ variant = 'compact' }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const { t, isRtl } = useLanguage();
  const [showGuide, setShowGuide] = useState(false);

  useEffect(() => {
    if (!showGuide) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowGuide(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showGuide]);

  if (isInstalled) return null;

  const handleAction = async () => {
    if (isInstallable) {
      await install();
    } else {
      setShowGuide(true);
    }
  };

  const guideModal =
    showGuide && typeof document !== 'undefined'
      ? createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="nuera-install-title"
            dir={isRtl ? 'rtl' : 'ltr'}
            onClick={() => setShowGuide(false)}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-3 sm:p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border nuera-glass p-5 sm:p-6 shadow-2xl"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-500/15 text-teal-700 dark:text-teal-300 shrink-0">
                    <Smartphone className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <h3 id="nuera-install-title" className="text-base font-bold text-slate-900 dark:text-white leading-snug">
                      {t.installModalTitle}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{t.installModalSubtitle}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="flex items-center justify-center min-h-[40px] min-w-[40px] -m-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100/70 dark:hover:bg-slate-800/70 shrink-0 cursor-pointer"
                  aria-label={t.closeInstallInstructions}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="mt-4 space-y-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {isIOS ? (
                  <ol className="list-decimal ps-5 space-y-2">
                    <li>
                      {t.iosStep1Prefix}
                      <strong>{t.iosStep1Strong}</strong>
                      {t.iosStep1Suffix}
                    </li>
                    <li>
                      {t.iosStep2Prefix}
                      <strong>{t.iosStep2Strong}</strong>
                      {t.iosStep2Suffix}
                    </li>
                    <li>{t.iosStep3}</li>
                  </ol>
                ) : (
                  <ol className="list-decimal ps-5 space-y-2">
                    <li>{t.androidStep1}</li>
                    <li>
                      {t.androidStep2Prefix}
                      <strong>{t.androidStep2Strong1}</strong>
                      {t.androidStep2Mid}
                      <strong>{t.androidStep2Strong2}</strong>
                      {t.androidStep2Suffix}
                    </li>
                    <li>{t.androidStep3}</li>
                  </ol>
                )}
              </div>

              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="mt-5 w-full rounded-lg bg-[#081C54] dark:bg-teal-600 py-2.5 min-h-[44px] text-sm font-semibold text-white hover:opacity-95 transition cursor-pointer"
              >
                {t.gotIt}
              </button>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        type="button"
        onClick={handleAction}
        className={
          variant === 'card'
            ? 'inline-flex items-center gap-2 rounded-lg bg-[#081C54] dark:bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white hover:opacity-95 transition whitespace-nowrap shrink-0 cursor-pointer'
            : 'inline-flex items-center gap-1.5 rounded-lg border nuera-glass-subtle px-2 sm:px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-white/80 dark:hover:bg-slate-800/80 transition whitespace-nowrap shrink-0 cursor-pointer min-h-[36px]'
        }
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span className="sm:hidden">{t.installShort}</span>
        <span className="hidden sm:inline">{isIOS ? t.installOnIOS : t.installApp}</span>
      </button>

      {guideModal}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  const { t } = useLanguage();
  if (isOnline) return null;

  return (
    <div className="fixed bottom-20 md:bottom-4 start-3 end-3 sm:end-auto sm:start-4 z-50 flex items-center gap-2 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white shadow-lg">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span className="min-w-0 truncate">{t.offlineBanner}</span>
    </div>
  );
};
