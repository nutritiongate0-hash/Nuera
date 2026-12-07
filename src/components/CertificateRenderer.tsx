import React from 'react';
import { Award, Printer } from 'lucide-react';
import { useLanguage } from '../lib/i18n';
import type { CertificateConfig } from '../types';
import { NuEraLogo } from './NuEraLogo';

interface CertificateRendererProps {
  config: CertificateConfig;
  studentName: string;
  credentialTier: string;
  courseTitle: string;
  track: string;
  ceCredits: number;
  score: number;
  issuedAt: string;
  verificationCode: string;
  printable?: boolean;
}

export const CertificateRenderer: React.FC<CertificateRendererProps> = ({
  config,
  studentName,
  credentialTier,
  courseTitle,
  track,
  ceCredits,
  score,
  issuedAt,
  verificationCode,
  printable = false,
}) => {
  const { t, translateTier, translateTrack, formatDate } = useLanguage();
  const isDarkTemplate = config.templateStyle === 'executive-dark';
  const isRibbonTemplate = config.templateStyle === 'modern-ribbon';
  const formattedDate = formatDate(issuedAt, true);

  return (
    <div className="space-y-4">
      <div
        className={`relative overflow-hidden rounded-2xl border p-5 sm:p-10 shadow-sm ${
          isDarkTemplate
            ? 'bg-slate-950/95 backdrop-blur-md text-white border-slate-800'
            : 'bg-white/90 backdrop-blur-md text-slate-900 border-white/80 print:bg-white'
        }`}
      >
        {/* Decorative top accent bar or ribbon */}
        <div
          className="h-2 w-full rounded-full mb-8"
          style={{
            background: isRibbonTemplate
              ? `linear-gradient(90deg, #00C4D4 0%, ${config.accentColor} 50%, #1B0684 100%)`
              : config.accentColor,
          }}
        />

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-slate-200/70 dark:border-slate-800">
          <NuEraLogo variant={isDarkTemplate ? 'light' : 'primary'} size={42} />
          <div className="text-start sm:text-end">
            <p className="text-xs font-semibold uppercase tracking-wider opacity-70">{t.accreditationId}</p>
            <p className="font-mono-num text-xs font-bold mt-0.5">{config.accreditationCode}</p>
          </div>
        </div>

        <div className="py-6 sm:py-8 text-center space-y-4 max-w-2xl mx-auto">
          <p
            className="text-xs font-bold uppercase tracking-[0.14em] sm:tracking-[0.2em]"
            style={{ color: isDarkTemplate ? '#22D3EE' : config.accentColor }}
          >
            {config.subtitle}
          </p>
          <h2 className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight">{config.title}</h2>
          <p className="text-sm opacity-75">{t.certConferredUpon}</p>
          <div className="py-2">
            <p className="font-display text-2xl sm:text-4xl font-extrabold tracking-tight break-words">
              {studentName}
            </p>
            <p className="mt-1 text-xs font-medium opacity-75">{translateTier(credentialTier)}</p>
          </div>
          <p className="text-sm leading-relaxed opacity-85">
            {t.certBodyPart1} <strong className="font-semibold">{courseTitle}</strong> ({translateTrack(track)}){' '}
            {t.certBodyPart2} <strong className="font-mono-num">{score}%</strong>
            {t.certBodyPart3}{' '}
            <strong className="font-mono-num">
              {ceCredits} {t.ceCreditsUnit}
            </strong>
            .
          </p>
        </div>

        <div className="pt-6 border-t border-slate-200/70 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-3 gap-6 items-end">
          <div>
            <p className="font-display text-sm font-bold">{config.signatoryName}</p>
            <p className="text-xs opacity-70 mt-0.5">{config.signatoryTitle}</p>
          </div>

          <div className="flex justify-start sm:justify-center">
            <div
              className="inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold tracking-wide"
              style={{
                borderColor: config.accentColor,
                color: isDarkTemplate ? '#FFFFFF' : config.accentColor,
              }}
            >
              <Award className="w-4 h-4 shrink-0" />
              <span>{config.sealText}</span>
            </div>
          </div>

          <div className="text-start sm:text-end">
            <p className="text-xs opacity-70">
              {t.issuedLabel} {formattedDate}
            </p>
            <p className="font-mono-num text-xs font-semibold mt-0.5 break-all">{verificationCode}</p>
          </div>
        </div>
      </div>

      {printable && (
        <div className="flex justify-end no-print">
          <button
            type="button"
            onClick={() => window.print()}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg bg-[#081C54] dark:bg-teal-600 px-4 py-2.5 min-h-[44px] text-xs font-semibold text-white hover:opacity-95 transition cursor-pointer"
          >
            <Printer className="w-4 h-4 shrink-0" />
            <span>{t.printSaveCert}</span>
          </button>
        </div>
      )}
    </div>
  );
};
