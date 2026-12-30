import React from 'react';

interface NuEraLogoProps {
  variant?: 'primary' | 'dark' | 'light';
  showWordmark?: boolean;
  size?: number;
  className?: string;
}

function getHeightClass(size: number): string {
  if (size <= 26) return 'h-[26px]';
  if (size <= 28) return 'h-7';
  if (size <= 34) return 'h-[34px]';
  if (size <= 42) return 'h-[42px]';
  if (size <= 64) return 'h-16';
  return 'h-[84px]';
}

export const NuEraLogo: React.FC<NuEraLogoProps> = ({
  variant = 'primary',
  showWordmark = true,
  size = 34,
  className = '',
}) => {
  const heightClass = getHeightClass(size);
  const isLight = variant === 'light';

  if (!showWordmark) {
    return (
      <span dir="ltr" className={`inline-flex items-center select-none shrink-0 ${className}`}>
        <img
          src={isLight ? '/nuera-mark-light.png' : '/nuera-mark.png'}
          alt="NuEra"
          width={size}
          height={size}
          referrerPolicy="no-referrer"
          className={`${heightClass} w-auto object-contain shrink-0`}
        />
      </span>
    );
  }

  // Full horizontal official lockup with automatic light/dark wordmark contrast
  if (isLight) {
    return (
      <span dir="ltr" className={`inline-flex items-center select-none shrink-0 ${className}`}>
        <img
          src="/nuera-logo-dark-bg.png"
          alt="NuEra"
          height={size}
          referrerPolicy="no-referrer"
          className={`${heightClass} w-auto object-contain shrink-0`}
        />
      </span>
    );
  }

  if (variant === 'dark') {
    return (
      <span dir="ltr" className={`inline-flex items-center select-none shrink-0 ${className}`}>
        <img
          src="/nuera-logo.png"
          alt="NuEra"
          height={size}
          referrerPolicy="no-referrer"
          className={`${heightClass} w-auto object-contain shrink-0`}
        />
      </span>
    );
  }

  return (
    <span dir="ltr" className={`inline-flex items-center select-none shrink-0 ${className}`}>
      <img
        src="/nuera-logo.png"
        alt="NuEra"
        height={size}
        referrerPolicy="no-referrer"
        className={`${heightClass} w-auto object-contain shrink-0 dark:hidden`}
      />
      <img
        src="/nuera-logo-dark-bg.png"
        alt="NuEra"
        height={size}
        referrerPolicy="no-referrer"
        className={`${heightClass} w-auto object-contain shrink-0 hidden dark:block`}
      />
    </span>
  );
};
