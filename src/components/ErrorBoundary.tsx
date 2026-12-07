import React from 'react';
import { IdentityBackdrop } from './IdentityBackdrop';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || '',
    };
  }

  override componentDidCatch(error: Error) {
    console.error('NuEra Application ErrorBoundary:', error);
  }

  override render() {
    if (this.state.hasError) {
      const isArabic = typeof document !== 'undefined' && document.documentElement.lang === 'ar';
      return (
        <div className="relative min-h-screen flex items-center justify-center p-4">
          <IdentityBackdrop />
          <div className="relative z-10 max-w-md w-full rounded-2xl border nuera-glass p-6 sm:p-8 text-center space-y-4">
            <h1 className="font-display text-xl font-bold text-slate-900 dark:text-white">
              {isArabic ? 'حدث خطأ غير متوقع' : 'Something went wrong'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 break-words">
              {this.state.message ||
                (isArabic ? 'وقع خطأ غير متوقع في التطبيق.' : 'An unexpected application error occurred.')}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center justify-center rounded-lg bg-[#081C54] dark:bg-teal-600 px-5 py-2.5 min-h-[44px] text-sm font-semibold text-white hover:opacity-95 transition cursor-pointer"
            >
              {isArabic ? 'إعادة تحميل NuEra' : 'Reload NuEra'}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
