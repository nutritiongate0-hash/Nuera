import React from 'react';

interface NuEraLogoProps {
  variant?: 'primary' | 'dark' | 'light';
  showWordmark?: boolean;
  size?: number;
  className?: string;
}

export const NuEraLogo: React.FC<NuEraLogoProps> = ({
  variant = 'primary',
  showWordmark = true,
  size = 34,
  className = '',
}) => {
  const gradId = React.useId().replace(/:/g, '');

  const isLight = variant === 'light';
  const isDark = variant === 'dark';

  return (
    <span
      dir="ltr"
      className={`inline-flex items-center gap-1.5 sm:gap-2.5 select-none whitespace-nowrap shrink-0 ${className}`}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 120 120"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <defs>
          <linearGradient id={`cyan-${gradId}`} x1="18" y1="16" x2="78" y2="96" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#00E5D4" />
            <stop offset="55%" stopColor="#0090C1" />
            <stop offset="100%" stopColor="#0044B8" />
          </linearGradient>
          <linearGradient id={`indigo-${gradId}`} x1="56" y1="10" x2="104" y2="98" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#2268FF" />
            <stop offset="55%" stopColor="#351CE0" />
            <stop offset="100%" stopColor="#4407BA" />
          </linearGradient>
          <linearGradient id={`book-${gradId}`} x1="14" y1="95" x2="106" y2="108" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#0052A8" />
            <stop offset="50%" stopColor="#0B2E8A" />
            <stop offset="100%" stopColor="#2B0B94" />
          </linearGradient>
        </defs>

        {/* Right / Back Column */}
        <path
          d="M54 27.5C64 20.5 72.5 14 78.5 11.5C83 9.7 87.5 11.2 91.5 14.5L99.5 21.5C101.8 23.5 103 26.2 103 29.2V95.5C93.5 89.5 82.5 87 72 89.2V45.5C72 38.5 67 33.5 54 27.5Z"
          fill={isLight ? '#FFFFFF' : isDark ? '#081C54' : `url(#indigo-${gradId})`}
        />

        {/* Left / Front Ribbon N */}
        <path
          d="M17 95.5V31.5C17 20.8 26.2 15.2 35.8 19.6L73.2 36.8C78.8 39.4 82 44.5 82 50.8V88.2C75.5 88.8 68.5 90.8 62.5 94.2V60.5C62.5 55.2 59.5 51 54.5 48.8L35 40.2C27.2 36.8 21 41.2 21 49.5V93.2C19.6 93.8 18.2 94.6 17 95.5Z"
          fill={isLight ? '#FFFFFF' : isDark ? '#081C54' : `url(#cyan-${gradId})`}
        />

        {!isLight && !isDark && (
          <path
            d="M17 95.5V47.5C17 37.5 25.2 33 34.2 37L55.5 46.5C60 48.6 62.5 52.8 62.5 58V94.2C53.2 88.8 36 86.2 17 95.5Z"
            fill="#007FA8"
            opacity="0.2"
          />
        )}

        {/* Open Book Base */}
        <path
          d="M16.5 103.5C31.5 93.5 49.5 94.2 60 106C70.5 94.2 88.5 93.5 103.5 103.5C88.5 100.8 71.5 102.2 60 111.5C48.5 102.2 31.5 100.8 16.5 103.5Z"
          fill={isLight ? '#FFFFFF' : isDark ? '#081C54' : `url(#book-${gradId})`}
        />
      </svg>

      {showWordmark && (
        <span className="font-brand-latin text-lg sm:text-xl font-extrabold tracking-tight leading-none">
          <span className={isLight ? 'text-white' : 'text-[#007B8A] dark:text-[#22D3EE]'}>Nu</span>
          <span className={isLight ? 'text-white/90' : 'text-[#1B0684] dark:text-indigo-300'}>Era</span>
        </span>
      )}
    </span>
  );
};
