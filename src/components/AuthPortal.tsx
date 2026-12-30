import React, { useEffect, useState } from 'react';
import { Award, CheckCircle2, Eye, EyeOff, KeyRound, Lock, Smartphone } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';
import { signInWithGoogleAccount } from '../lib/firebase';
import { useLanguage } from '../lib/i18n';
import type { AuthUser } from '../types';
import { IdentityBackdrop } from './IdentityBackdrop';
import { LanguageToggle } from './LanguageToggle';
import { NuEraLogo } from './NuEraLogo';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthPortalProps {
  onAuthenticated: (user: AuthUser) => void;
}

export const AuthPortal: React.FC<AuthPortalProps> = ({ onAuthenticated }) => {
  const { t, formatDate, translateTier } = useLanguage();
  const [role, setRole] = useState<'student' | 'admin'>('student');
  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState(true);

  // Admin first-run setup state
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPassword, setSetupPassword] = useState('');

  // Standard login state
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [stayLoggedIn, setStayLoggedIn] = useState(false);

  // Certificate public verifier
  const [showVerifier, setShowVerifier] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyResult, setVerifyResult] = useState<any>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiRequest<{ needsAdminSetup: boolean }>('/api/auth/bootstrap-status')
      .then((res) => {
        setNeedsAdminSetup(res.needsAdminSetup);
      })
      .catch(() => {})
      .finally(() => setLoadingStatus(false));
  }, []);

  const handleAdminSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/admin-setup', {
        method: 'POST',
        body: JSON.stringify({ fullName: setupName, email: setupEmail, password: setupPassword, stayLoggedIn }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err: any) {
      setError(err.message || t.authErrAdminSetup);
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ role, username, password, stayLoggedIn }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err: any) {
      setError(err.message || t.authErrSignIn);
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setGoogleLoading(true);
    try {
      const { idToken } = await signInWithGoogleAccount();
      const res = await apiRequest<{ token: string; user: AuthUser }>('/api/auth/google', {
        method: 'POST',
        body: JSON.stringify({ idToken, role, stayLoggedIn }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err: any) {
      if (err?.code === 'auth/popup-closed-by-user' || err?.code === 'auth/cancelled-popup-request') {
        return;
      }
      if (err?.code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        setError(
          `Domain "${host}" is not authorized for Google Sign-In yet. Add "${host}" in Firebase Console → Authentication → Settings → Authorized domains.`
        );
        return;
      }
      setError(err?.message || t.authErrGoogle);
    } finally {
      setGoogleLoading(false);
    }
  };

  const handleVerifyCertificate = async (e: React.FormEvent) => {
    e.preventDefault();
    setVerifyError(null);
    setVerifyResult(null);
    try {
      const res = await apiRequest(`/api/certificates/verify/${encodeURIComponent(verifyCode.trim())}`);
      setVerifyResult(res.certificate);
    } catch (err: any) {
      setVerifyError(err.message || t.verifyNotFound);
    }
  };

  return (
    <div className="relative min-h-screen flex flex-col overflow-x-clip">
      <IdentityBackdrop />

      {/* Top Bar */}
      <header className="sticky top-0 z-30 flex items-center justify-between gap-2 sm:gap-6 px-3 sm:px-6 py-2.5 sm:py-3 border-b border-white/60 dark:border-slate-800/70 nuera-glass-bar">
        <NuEraLogo size={28} />
        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowVerifier((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border nuera-glass-subtle px-2 sm:px-3 py-2 min-h-[36px] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-slate-800/80 transition whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Award className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
            <span className="sm:hidden">{t.verifyShort}</span>
            <span className="hidden sm:inline">{t.verifyCredential}</span>
          </button>
          <PWAInstallButton />
          <LanguageToggle />
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-3 sm:px-6 py-4 sm:py-8 lg:py-12 grid grid-cols-1 lg:grid-cols-12 gap-5 sm:gap-8 items-stretch">
        {/* Left Brand Showcase — Brand Name & Motto always stay in English */}
        <section className="lg:col-span-7 min-w-0 relative flex flex-col items-center justify-center rounded-2xl overflow-hidden border nuera-glass px-5 py-8 sm:px-12 sm:py-16 text-center">
          {/* Ambient Identity Halo */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden"
          >
            <div
              className="nuera-aura-breath w-64 h-64 sm:w-[26rem] sm:h-[26rem] rounded-full blur-3xl"
              style={{
                background:
                  'radial-gradient(circle at 38% 35%, rgba(0, 229, 212, 0.34), rgba(34, 104, 255, 0.22) 55%, rgba(27, 6, 132, 0.14) 82%, transparent)',
              }}
            />
          </div>

          <div className="relative z-10 flex flex-col items-center max-w-xl mx-auto">
            <div className="nuera-logo-float relative flex items-center justify-center rounded-full border border-white/75 dark:border-white/15 bg-white/45 dark:bg-slate-900/45 p-6 sm:p-9 shadow-[0_22px_55px_-16px_rgba(0,123,138,0.28)] backdrop-blur-md">
              <NuEraLogo size={84} showWordmark={false} />
            </div>

            <div dir="ltr" className="mt-4 sm:mt-5 flex items-center justify-center select-none">
              <img
                src="/nuera-wordmark.png"
                alt="NuEra"
                referrerPolicy="no-referrer"
                className="h-8 sm:h-10 w-auto object-contain dark:hidden"
              />
              <img
                src="/nuera-wordmark-dark-bg.png"
                alt="NuEra"
                referrerPolicy="no-referrer"
                className="h-8 sm:h-10 w-auto object-contain hidden dark:block"
              />
            </div>

            <h1 dir="ltr" className="mt-5 sm:mt-7 font-brand-latin tracking-tight text-center text-balance">
              <span className="block text-base sm:text-xl font-normal tracking-[0.04em] text-slate-600 dark:text-slate-300">
                Welcome to a
              </span>
              <span className="mt-1.5 block text-2xl sm:text-4xl lg:text-[2.6rem] font-extrabold leading-[1.15] bg-gradient-to-r from-[#007B8A] via-[#2268FF] to-[#1B0684] dark:from-[#00E5D4] dark:via-[#60A5FA] dark:to-[#A5B4FC] bg-clip-text text-transparent">
                new era of nutrition
              </span>
            </h1>
          </div>
        </section>

        {/* Right Auth Card */}
        <section className="lg:col-span-5 min-w-0 flex flex-col justify-center rounded-2xl border nuera-glass p-4 sm:p-8">
          {showVerifier ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">{t.verifyTitle}</h2>
                <button
                  type="button"
                  onClick={() => setShowVerifier(false)}
                  className="text-xs font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                >
                  {t.backToSignIn}
                </button>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-400">{t.verifyDescription}</p>
              <form onSubmit={handleVerifyCertificate} className="space-y-3">
                <input
                  type="text"
                  dir="ltr"
                  value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value)}
                  placeholder={t.verifyPlaceholder}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 min-h-[44px] text-base sm:text-sm font-mono-num uppercase text-slate-900 dark:text-white"
                  required
                />
                <button
                  type="submit"
                  className="w-full rounded-lg bg-[#081C54] dark:bg-teal-600 py-2.5 min-h-[44px] text-sm font-semibold text-white hover:opacity-95 transition cursor-pointer"
                >
                  {t.verifyCredential}
                </button>
              </form>
              {verifyError && (
                <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-3 text-xs text-rose-700 dark:text-rose-300">
                  {verifyError}
                </div>
              )}
              {verifyResult && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 p-4 space-y-2">
                  <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300 font-bold text-sm">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{t.validCredential}</span>
                  </div>
                  <div className="text-xs text-slate-700 dark:text-slate-200 space-y-1">
                    <p>
                      <strong>{t.practitionerLabel}</strong> {verifyResult.holderName} ·{' '}
                      {translateTier(verifyResult.credentialTier)}
                    </p>
                    <p>
                      <strong>{t.courseLabel}</strong> {verifyResult.courseTitle} (
                      <span className="font-mono-num">{verifyResult.ceCredits}</span> {t.ceCreditsUnit})
                    </p>
                    <p>
                      <strong>{t.examScoreLabel}</strong>{' '}
                      <span className="font-mono-num">{verifyResult.score}%</span> · {t.issuedLabel}{' '}
                      {formatDate(verifyResult.issuedAt)}
                    </p>
                  </div>
                </div>
              )}
            </div>
          ) : loadingStatus ? (
            <div className="py-12 text-center text-sm text-slate-500">{t.connectingAcademy}</div>
          ) : needsAdminSetup && role === 'admin' ? (
            /* Single-Step First-Run Admin Claim */
            <div className="space-y-5">
              <div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">{t.initAdminTitle}</h2>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{t.initAdminDesc}</p>
              </div>

              <form onSubmit={handleAdminSetup} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t.adminFullNameLabel}
                  </label>
                  <input
                    type="text"
                    value={setupName}
                    onChange={(e) => setSetupName(e.target.value)}
                    placeholder="Dr. Nadia Al-Mansoor"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 min-h-[44px] text-base sm:text-sm text-slate-900 dark:text-white"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t.adminEmailLabel}
                  </label>
                  <input
                    type="email"
                    dir="ltr"
                    value={setupEmail}
                    onChange={(e) => setSetupEmail(e.target.value)}
                    placeholder="nutritiongate0@gmail.com"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 min-h-[44px] text-base sm:text-sm text-slate-900 dark:text-white"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t.masterPasswordLabel}
                  </label>
                  <input
                    type="password"
                    dir="ltr"
                    value={setupPassword}
                    onChange={(e) => setSetupPassword(e.target.value)}
                    minLength={8}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 min-h-[44px] text-base sm:text-sm text-slate-900 dark:text-white"
                    required
                  />
                </div>

                {error && (
                  <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                    {error}
                  </div>
                )}

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setRole('student')}
                    className="px-4 py-2.5 min-h-[44px] rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    {t.backBtn}
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || googleLoading}
                    className="flex-1 rounded-lg bg-[#081C54] dark:bg-teal-600 py-2.5 min-h-[44px] text-sm font-semibold text-white hover:opacity-95 disabled:opacity-50 cursor-pointer"
                  >
                    {submitting ? t.creatingAdmin : t.completeAdminSetup}
                  </button>
                </div>
              </form>

              <div className="relative flex items-center py-1">
                <div className="flex-grow border-t border-slate-200 dark:border-slate-700" />
                <span className="mx-3 text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  {t.orDivider}
                </span>
                <div className="flex-grow border-t border-slate-200 dark:border-slate-700" />
              </div>

              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={submitting || googleLoading}
                className="w-full inline-flex items-center justify-center gap-3 rounded-lg border nuera-glass-subtle px-4 py-2.5 min-h-[44px] text-sm font-semibold text-slate-800 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800/80 disabled:opacity-50 transition cursor-pointer"
              >
                <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true" className="shrink-0">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
                <span>{googleLoading ? t.signingIn : t.signInWithGoogle}</span>
              </button>
            </div>
          ) : (
            /* Direct Login: Username/Phone + Password or Gmail */
            <div className="space-y-5">
              <div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">{t.signInTitle}</h2>
                <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.signInSubtitle}</p>
              </div>

              <div className="grid grid-cols-2 gap-1 p-1 rounded-lg nuera-glass-subtle border">
                <button
                  type="button"
                  onClick={() => {
                    setRole('student');
                    setError(null);
                  }}
                  className={`py-2 min-h-[38px] text-xs font-semibold rounded-md transition cursor-pointer ${
                    role === 'student'
                      ? 'bg-white/95 dark:bg-slate-900/95 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {t.studentAccountTab}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRole('admin');
                    setError(null);
                  }}
                  className={`py-2 min-h-[38px] text-xs font-semibold rounded-md transition cursor-pointer ${
                    role === 'admin'
                      ? 'bg-white/95 dark:bg-slate-900/95 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {t.adminStudioTab}
                </button>
              </div>

              {needsAdminSetup && role === 'student' && (
                <div className="rounded-lg border border-teal-200 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/30 p-3 text-xs text-teal-900 dark:text-teal-200">
                  {t.firstTimeNoticePrefix}
                  <strong>{t.firstTimeNoticeStrong}</strong>
                  {t.firstTimeNoticeSuffix}
                </div>
              )}

              <form onSubmit={handleLogin} className="space-y-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {role === 'student' ? t.studentUsernameLabel : t.adminUsernameLabel}
                  </label>
                  <div className="relative">
                    <Smartphone className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder={role === 'student' ? t.studentUsernamePlaceholder : t.adminUsernamePlaceholder}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 ps-10 pe-3.5 py-2.5 min-h-[44px] text-base sm:text-sm text-slate-900 dark:text-white"
                      required
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {role === 'student' ? t.passwordLabel : t.adminPasswordLabel}
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={t.passwordPlaceholder}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 ps-10 pe-10 py-2.5 min-h-[44px] text-base sm:text-sm text-slate-900 dark:text-white"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <label className="inline-flex items-center gap-2.5 text-xs font-medium text-slate-700 dark:text-slate-300 select-none cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stayLoggedIn}
                    onChange={(e) => setStayLoggedIn(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 dark:border-slate-600 accent-[#081C54] dark:accent-teal-500 cursor-pointer"
                  />
                  <span>{t.stayLoggedIn}</span>
                </label>

                {error && (
                  <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                    {error}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || googleLoading}
                  className="w-full flex items-center justify-center gap-2 rounded-lg bg-[#081C54] dark:bg-teal-600 py-2.5 min-h-[44px] text-sm font-semibold text-white hover:opacity-95 disabled:opacity-50 transition cursor-pointer"
                >
                  <Lock className="w-4 h-4 shrink-0" />
                  <span>{submitting ? t.signingIn : t.signInBtn}</span>
                </button>
              </form>

              <div className="relative flex items-center py-0.5">
                <div className="flex-grow border-t border-slate-200 dark:border-slate-700" />
                <span className="mx-3 text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  {t.orDivider}
                </span>
                <div className="flex-grow border-t border-slate-200 dark:border-slate-700" />
              </div>

              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={submitting || googleLoading}
                className="w-full inline-flex items-center justify-center gap-3 rounded-lg border nuera-glass-subtle px-4 py-2.5 min-h-[44px] text-sm font-semibold text-slate-800 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800/80 disabled:opacity-50 transition cursor-pointer"
              >
                <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true" className="shrink-0">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
                <span>{googleLoading ? t.connectingGoogle : t.signInWithGoogleGmail}</span>
              </button>

              <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                {role === 'student' ? t.studentAuthNote : t.adminAuthNote}
              </p>
            </div>
          )}
        </section>
      </main>
    </div>
  );
};
