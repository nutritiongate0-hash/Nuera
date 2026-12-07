import React from 'react';
import { useLanguage } from '../lib/i18n';

export const LanguageToggle: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { lang, setLang, t } = useLanguage();

  return (
    <div
      role="group"
      aria-label={t.switchLanguageLabel}
      dir="ltr"
      className={`inline-flex items-center rounded-lg border nuera-glass-subtle p-0.5 min-h-[36px] shrink-0 select-none ${className}`}
    >
      <button
        type="button"
        onClick={() => setLang('en')}
        aria-pressed={lang === 'en'}
        className={`px-2 sm:px-2.5 py-1 min-h-[30px] text-[11px] font-bold rounded-md transition whitespace-nowrap shrink-0 cursor-pointer ${
          lang === 'en'
            ? 'bg-[#081C54] dark:bg-teal-600 text-white shadow-sm'
            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
        }`}
      >
        EN
      </button>
      <button
        type="button"
        onClick={() => setLang('ar')}
        aria-pressed={lang === 'ar'}
        className={`px-2 sm:px-2.5 py-1 min-h-[30px] text-[11px] font-bold rounded-md transition whitespace-nowrap shrink-0 cursor-pointer ${
          lang === 'ar'
            ? 'bg-[#081C54] dark:bg-teal-600 text-white shadow-sm'
            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
        }`}
      >
        AR
      </button>
    </div>
  );
};
