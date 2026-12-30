import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  BookOpen,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Eye,
  EyeOff,
  Flame,
  GraduationCap,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Star,
  Trophy,
  UserCheck,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useLanguage } from '../lib/i18n';
import type {
  AuthUser,
  CertificateRecord,
  Course,
  ModuleCompletionRecord,
  QuizAttemptSummary,
  StudentProfileData,
} from '../types';

interface StudentProfileProps {
  user: AuthUser;
  courses: Course[];
  certificates: CertificateRecord[];
  onOpenCertifications?: () => void;
}

interface MilestoneBadge {
  id: string;
  title: string;
  description: string;
  earned: boolean;
  progressLabel: string;
  accent: 'teal' | 'indigo' | 'emerald' | 'amber';
  icon: React.ComponentType<{ className?: string }>;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'NE';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

const BADGE_ACCENT_STYLES: Record<
  MilestoneBadge['accent'],
  { card: string; iconWrap: string; label: string }
> = {
  teal: {
    card: 'border-teal-300/80 dark:border-teal-700/70 bg-teal-50/70 dark:bg-teal-950/35',
    iconWrap: 'bg-teal-600 text-white shadow-sm',
    label: 'text-teal-700 dark:text-teal-300',
  },
  indigo: {
    card: 'border-indigo-300/80 dark:border-indigo-700/70 bg-indigo-50/70 dark:bg-indigo-950/35',
    iconWrap: 'bg-indigo-600 text-white shadow-sm',
    label: 'text-indigo-700 dark:text-indigo-300',
  },
  emerald: {
    card: 'border-emerald-300/80 dark:border-emerald-700/70 bg-emerald-50/70 dark:bg-emerald-950/35',
    iconWrap: 'bg-emerald-600 text-white shadow-sm',
    label: 'text-emerald-700 dark:text-emerald-300',
  },
  amber: {
    card: 'border-amber-300/80 dark:border-amber-700/70 bg-amber-50/70 dark:bg-amber-950/35',
    iconWrap: 'bg-amber-500 text-white shadow-sm',
    label: 'text-amber-700 dark:text-amber-300',
  },
};

export const StudentProfile: React.FC<StudentProfileProps> = ({
  user,
  courses,
  certificates,
  onOpenCertifications,
}) => {
  const { t, formatDate, translateTier, translateTrack, translateStatus } = useLanguage();
  const [profile, setProfile] = useState<StudentProfileData | null>(null);
  const [completions, setCompletions] = useState<ModuleCompletionRecord[]>([]);
  const [quizAttempts, setQuizAttempts] = useState<QuizAttemptSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Change password form state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [savingPassword, setSavingPassword] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  const [pwSuccess, setPwSuccess] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    apiRequest<{
      profile: StudentProfileData;
      completions: ModuleCompletionRecord[];
      quizAttempts: QuizAttemptSummary[];
    }>('/api/student/profile')
      .then((res) => {
        if (!active) return;
        setProfile(res.profile);
        setCompletions(res.completions || []);
        setQuizAttempts(res.quizAttempts || []);
      })
      .catch((err: any) => {
        if (active) setLoadError(err?.message || t.somethingWrong);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t.somethingWrong]);

  const completionDateByModule = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of completions) {
      map.set(c.moduleId, c.completedAt);
    }
    return map;
  }, [completions]);

  const passedDateByQuiz = useMemo(() => {
    const map = new Map<string, { score: number; submittedAt: string }>();
    for (const a of quizAttempts) {
      if (!a.passed) continue;
      const prev = map.get(a.quizId);
      if (!prev || a.score > prev.score) {
        map.set(a.quizId, { score: a.score, submittedAt: a.submittedAt });
      }
    }
    return map;
  }, [quizAttempts]);

  const stats = useMemo(() => {
    const totalModules = courses.reduce((sum, c) => sum + (c.totalModules ?? c.modules.length), 0);
    const unlockedModules = courses.reduce((sum, c) => sum + (c.unlockedModules ?? 0), 0);
    const completedModules = courses.reduce((sum, c) => sum + (c.completedModules ?? 0), 0);
    const completedCourses = courses.filter((c) => {
      const total = c.totalModules ?? c.modules.length;
      return total > 0 && (c.completedModules ?? 0) >= total;
    }).length;
    const passedQuizzes = courses.reduce(
      (sum, c) => sum + c.quizzes.filter((q) => Boolean(q.passed)).length,
      0
    );
    const totalQuizzes = courses.reduce((sum, c) => sum + c.quizzes.length, 0);
    const bestQuizScore = courses.reduce((best, c) => {
      for (const q of c.quizzes) {
        if (typeof q.bestScore === 'number' && q.bestScore > best) {
          best = q.bestScore;
        }
      }
      return best;
    }, 0);
    const earnedCredits = certificates.reduce((sum, cert) => sum + cert.ceCredits, 0);
    return {
      totalModules,
      unlockedModules,
      completedModules,
      completedCourses,
      passedQuizzes,
      totalQuizzes,
      bestQuizScore,
      earnedCredits,
    };
  }, [courses, certificates]);

  const milestoneBadges = useMemo<MilestoneBadge[]>(() => {
    const momentumTarget = stats.totalModules > 0 ? Math.min(5, stats.totalModules) : 5;
    return [
      {
        id: 'first-step',
        title: t.badgeFirstStepTitle,
        description: t.badgeFirstStepDesc,
        earned: stats.completedModules >= 1,
        progressLabel: `${Math.min(stats.completedModules, 1)}/1`,
        accent: 'teal',
        icon: Sparkles,
      },
      {
        id: 'dedicated-learner',
        title: t.badgeDedicatedTitle,
        description: t.badgeDedicatedDesc,
        earned: stats.completedModules >= 3,
        progressLabel: `${Math.min(stats.completedModules, 3)}/3`,
        accent: 'teal',
        icon: Flame,
      },
      {
        id: 'curriculum-champion',
        title: t.badgeMomentumTitle,
        description: t.badgeMomentumDesc,
        earned: stats.completedModules >= momentumTarget && momentumTarget > 0,
        progressLabel: `${Math.min(stats.completedModules, momentumTarget)}/${momentumTarget}`,
        accent: 'indigo',
        icon: Trophy,
      },
      {
        id: 'quiz-achiever',
        title: t.badgeQuizAchieverTitle,
        description: t.badgeQuizAchieverDesc,
        earned: stats.passedQuizzes >= 1,
        progressLabel: `${Math.min(stats.passedQuizzes, 1)}/1`,
        accent: 'indigo',
        icon: ClipboardCheck,
      },
      {
        id: 'honor-scholar',
        title: t.badgeHonorScholarTitle,
        description: t.badgeHonorScholarDesc,
        earned: stats.bestQuizScore >= 90,
        progressLabel: stats.bestQuizScore > 0 ? `${stats.bestQuizScore}% / 90%` : '0% / 90%',
        accent: 'amber',
        icon: Star,
      },
      {
        id: 'course-graduate',
        title: t.badgeCourseGradTitle,
        description: t.badgeCourseGradDesc,
        earned: stats.completedCourses >= 1,
        progressLabel: `${Math.min(stats.completedCourses, 1)}/1`,
        accent: 'emerald',
        icon: GraduationCap,
      },
      {
        id: 'board-certified',
        title: t.badgeBoardCertifiedTitle,
        description: t.badgeBoardCertifiedDesc,
        earned: certificates.length >= 1,
        progressLabel: `${Math.min(certificates.length, 1)}/1`,
        accent: 'emerald',
        icon: Award,
      },
      {
        id: 'ce-collector',
        title: t.badgeCeCollectorTitle,
        description: t.badgeCeCollectorDesc,
        earned: stats.earnedCredits >= 2,
        progressLabel: `${stats.earnedCredits.toFixed(1)} / 2.0`,
        accent: 'amber',
        icon: ShieldCheck,
      },
    ];
  }, [stats, certificates.length, t]);

  const earnedBadgesCount = milestoneBadges.filter((b) => b.earned).length;
  const overallProgressPct = stats.totalModules
    ? Math.round((stats.completedModules / stats.totalModules) * 100)
    : 0;

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwError(null);
    setPwSuccess(null);

    if (newPassword.length < 8) {
      setPwError(t.pwMinLengthError);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwError(t.pwMismatchError);
      return;
    }

    setSavingPassword(true);
    try {
      const res = await apiRequest<{ ok: boolean; passwordUpdatedAt: string }>(
        '/api/student/change-password',
        {
          method: 'POST',
          body: JSON.stringify({ currentPassword, newPassword }),
        }
      );
      setProfile((prev) =>
        prev ? { ...prev, passwordUpdatedAt: res.passwordUpdatedAt } : prev
      );
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPwSuccess(t.pwUpdatedSuccess);
    } catch (err: any) {
      setPwError(err?.message || t.pwUpdateFailed);
    } finally {
      setSavingPassword(false);
    }
  };

  if (loading) {
    return <div className="py-16 text-center text-sm text-slate-500">{t.loadingProfile}</div>;
  }

  const displayProfile: StudentProfileData = profile || {
    id: user.id,
    fullName: user.fullName,
    phone: user.username,
    email: null,
    credentialTier: user.credentialTier,
    status: 'active',
    createdAt: null,
    passwordUpdatedAt: null,
    role: user.role,
  };

  return (
    <div className="space-y-6">
      {/* Profile Identity Header */}
      <div className="rounded-2xl border nuera-glass p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div className="flex items-center gap-4 min-w-0">
          <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-2xl bg-gradient-to-br from-[#007B8A] via-[#2268FF] to-[#081C54] text-white flex items-center justify-center text-xl sm:text-2xl font-extrabold tracking-tight shadow-md shrink-0">
            {getInitials(displayProfile.fullName)}
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight truncate">
                {displayProfile.fullName}
              </h1>
              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                <UserCheck className="w-3.5 h-3.5 shrink-0" />
                {translateStatus(displayProfile.status)}
              </span>
            </div>
            <p className="text-xs sm:text-sm font-semibold text-teal-700 dark:text-teal-400">
              {translateTier(displayProfile.credentialTier)}
            </p>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300">
              {t.profileHeaderSubtitle}
            </p>
          </div>
        </div>

        <div className="min-w-[200px] lg:w-64 space-y-1.5 shrink-0">
          <div className="flex items-center justify-between text-xs">
            <span className="text-slate-600 dark:text-slate-400">{t.overallProgressLabel}</span>
            <span className="font-mono-num font-bold text-slate-900 dark:text-white">
              {overallProgressPct}%
            </span>
          </div>
          <div className="h-2.5 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-[#007B8A] to-[#2268FF] transition-all"
              style={{ width: `${overallProgressPct}%` }}
            />
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            <span className="font-mono-num">
              {stats.completedModules}/{stats.totalModules}
            </span>{' '}
            {t.lessonsSuffix} ·{' '}
            <span className="font-mono-num">
              {earnedBadgesCount}/{milestoneBadges.length}
            </span>{' '}
            {t.statBadgesEarned}
          </p>
        </div>
      </div>

      {loadError && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs text-rose-700 dark:text-rose-300">
          {loadError}
        </div>
      )}

      {/* Accomplishments KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="rounded-xl border nuera-glass p-4 sm:p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">{t.statBadgesEarned}</p>
          <p className="mt-1.5 font-mono-num text-2xl font-bold text-teal-700 dark:text-teal-400">
            {earnedBadgesCount}/{milestoneBadges.length}
          </p>
        </div>
        <div className="rounded-xl border nuera-glass p-4 sm:p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">{t.completedModules}</p>
          <p className="mt-1.5 font-mono-num text-2xl font-bold text-slate-900 dark:text-white">
            {stats.completedModules}
          </p>
        </div>
        <div className="rounded-xl border nuera-glass p-4 sm:p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">{t.statQuizzesPassed}</p>
          <p className="mt-1.5 font-mono-num text-2xl font-bold text-indigo-700 dark:text-indigo-400">
            {stats.passedQuizzes}
          </p>
        </div>
        <div className="rounded-xl border nuera-glass p-4 sm:p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">{t.statCoursesDone}</p>
          <p className="mt-1.5 font-mono-num text-2xl font-bold text-emerald-700 dark:text-emerald-400">
            {stats.completedCourses}/{courses.length}
          </p>
        </div>
      </div>

      {/* Account Data & Change Password Side by Side */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Account Details */}
        <section className="lg:col-span-6 rounded-2xl border nuera-glass p-5 sm:p-6 space-y-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">{t.accountInfoTitle}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{t.profileHeaderTitle}</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-xl border border-slate-200/70 dark:border-slate-800/70 bg-white/60 dark:bg-slate-900/50 p-3.5 space-y-1">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Smartphone className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                <span>{t.accountPhoneLabel}</span>
              </p>
              <p dir="ltr" className="text-sm font-mono-num font-bold text-slate-900 dark:text-white text-start break-all">
                {displayProfile.phone}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/70 dark:border-slate-800/70 bg-white/60 dark:bg-slate-900/50 p-3.5 space-y-1">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                <span>{t.accountEmailLabel}</span>
              </p>
              <p
                dir={displayProfile.email ? 'ltr' : undefined}
                className={`text-sm font-semibold break-all text-start ${
                  displayProfile.email
                    ? 'text-slate-900 dark:text-white'
                    : 'text-amber-700 dark:text-amber-400 text-xs'
                }`}
              >
                {displayProfile.email || t.accountEmailMissing}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/70 dark:border-slate-800/70 bg-white/60 dark:bg-slate-900/50 p-3.5 space-y-1">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <GraduationCap className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                <span>{t.accountTierLabel}</span>
              </p>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                {translateTier(displayProfile.credentialTier)}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/70 dark:border-slate-800/70 bg-white/60 dark:bg-slate-900/50 p-3.5 space-y-1">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                <span>{t.accountJoinedLabel}</span>
              </p>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                {displayProfile.createdAt ? formatDate(displayProfile.createdAt, true) : '—'}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/70 dark:border-slate-800/70 bg-white/60 dark:bg-slate-900/50 p-3.5 space-y-1">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                <span>{t.accountLastPwChangeLabel}</span>
              </p>
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                {displayProfile.passwordUpdatedAt
                  ? formatDate(displayProfile.passwordUpdatedAt, true)
                  : t.accountNotChangedYet}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200/70 dark:border-slate-800/70 bg-white/60 dark:bg-slate-900/50 p-3.5 space-y-1">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <Award className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                <span>{t.earnedCeCredits}</span>
              </p>
              <p className="text-sm font-mono-num font-bold text-slate-900 dark:text-white">
                {stats.earnedCredits.toFixed(1)} {t.ceCreditsUnit}
              </p>
            </div>
          </div>
        </section>

        {/* Change Password Form */}
        <section className="lg:col-span-6 rounded-2xl border nuera-glass p-5 sm:p-6 space-y-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">{t.changePasswordTitle}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed">
              {t.changePasswordDesc}
            </p>
          </div>

          {displayProfile.role === 'admin' ? (
            <div className="rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/30 p-4 text-xs text-teal-900 dark:text-teal-200">
              {t.pwAdminNotice}
            </div>
          ) : (
            <form onSubmit={handlePasswordChange} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {t.currentPasswordLabel}
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type={showCurrent ? 'text' : 'password'}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder={t.passwordPlaceholder}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 ps-10 pe-10 py-2.5 min-h-[44px] text-sm text-slate-900 dark:text-white"
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowCurrent((p) => !p)}
                    aria-label={showCurrent ? 'Hide password' : 'Show password'}
                    className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 cursor-pointer"
                  >
                    {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t.newPasswordLabel}
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type={showNew ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      minLength={8}
                      maxLength={128}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 ps-10 pe-10 py-2.5 min-h-[44px] text-sm text-slate-900 dark:text-white"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowNew((p) => !p)}
                      aria-label={showNew ? 'Hide password' : 'Show password'}
                      className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 cursor-pointer"
                    >
                      {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t.confirmNewPasswordLabel}
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-400 absolute start-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type={showConfirm ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      minLength={8}
                      maxLength={128}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 ps-10 pe-10 py-2.5 min-h-[44px] text-sm text-slate-900 dark:text-white"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirm((p) => !p)}
                      aria-label={showConfirm ? 'Hide password' : 'Show password'}
                      className="absolute end-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 cursor-pointer"
                    >
                      {showConfirm ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </div>

              {pwError && (
                <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                  {pwError}
                </div>
              )}

              {pwSuccess && (
                <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{pwSuccess}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={savingPassword}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg bg-[#081C54] dark:bg-teal-600 px-5 py-2.5 min-h-[44px] text-sm font-semibold text-white hover:opacity-95 disabled:opacity-50 transition cursor-pointer"
              >
                <KeyRound className="w-4 h-4 shrink-0" />
                <span>{savingPassword ? t.updatingPasswordBtn : t.updatePasswordBtn}</span>
              </button>
            </form>
          )}
        </section>
      </div>

      {/* Milestone Badges Gallery */}
      <section className="rounded-2xl border nuera-glass p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">{t.milestoneBadgesTitle}</h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-0.5">
              {t.milestoneBadgesDesc}
            </p>
          </div>
          <span className="font-mono-num text-xs font-bold text-teal-700 dark:text-teal-400">
            {earnedBadgesCount} / {milestoneBadges.length} {t.badgeEarnedStatus}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {milestoneBadges.map((badge) => {
            const Icon = badge.icon;
            const accent = BADGE_ACCENT_STYLES[badge.accent];
            return (
              <div
                key={badge.id}
                className={`rounded-xl border p-4 flex flex-col gap-3 transition ${
                  badge.earned
                    ? accent.card
                    : 'border-slate-200/70 dark:border-slate-800/70 bg-white/40 dark:bg-slate-900/30 opacity-75'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                      badge.earned
                        ? accent.iconWrap
                        : 'bg-slate-200 dark:bg-slate-800 text-slate-400'
                    }`}
                  >
                    <Icon className="w-5 h-5" />
                  </div>
                  <span
                    className={`text-[11px] font-bold font-mono-num ${
                      badge.earned ? accent.label : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {badge.earned ? t.badgeEarnedStatus : badge.progressLabel}
                  </span>
                </div>
                <div className="space-y-0.5">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">{badge.title}</h3>
                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {badge.description}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Course Mastery & Per-Step Module / Quiz Badges */}
      <section className="rounded-2xl border nuera-glass p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">{t.courseMilestonesTitle}</h2>
            <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 mt-0.5">
              {t.courseMilestonesDesc}
            </p>
          </div>
          {certificates.length > 0 && onOpenCertifications && (
            <button
              type="button"
              onClick={onOpenCertifications}
              className="inline-flex items-center gap-1.5 rounded-lg border nuera-glass-subtle px-3 py-2 min-h-[38px] text-xs font-semibold text-teal-700 dark:text-teal-300 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
            >
              <Award className="w-4 h-4 shrink-0" />
              <span>{t.viewMyCertificatesBtn}</span>
            </button>
          )}
        </div>

        <div className="space-y-4">
          {courses.map((course) => {
            const totalMods = course.totalModules ?? course.modules.length;
            const completedMods = course.completedModules ?? 0;
            const pct = totalMods > 0 ? Math.round((completedMods / totalMods) * 100) : 0;
            const isCourseDone = totalMods > 0 && completedMods >= totalMods;
            const courseCert = certificates.find((c) => c.courseId === course.id);
            const hasStarted = completedMods > 0 || course.quizzes.some((q) => q.passed);

            return (
              <div
                key={course.id}
                className="rounded-xl border border-slate-200/80 dark:border-slate-800/80 bg-white/55 dark:bg-slate-900/45 p-4 sm:p-5 space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <BookOpen className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                      <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                        {course.title}
                      </h3>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {translateTrack(course.track)} ·{' '}
                      <span className="font-mono-num">
                        {course.ceCredits} {t.ceCreditsUnit}
                      </span>
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <span
                      className={`inline-flex items-center gap-1 text-xs font-bold ${
                        isCourseDone
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : hasStarted
                            ? 'text-teal-700 dark:text-teal-400'
                            : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {isCourseDone ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>
                        {isCourseDone
                          ? t.courseCompletedBadge
                          : hasStarted
                            ? t.courseInProgressBadge
                            : t.courseNotStartedBadge}
                      </span>
                    </span>
                    <span className="font-mono-num text-xs font-bold text-slate-900 dark:text-white">
                      {completedMods}/{totalMods} ({pct}%)
                    </span>
                  </div>
                </div>

                <div className="h-2 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      isCourseDone ? 'bg-emerald-600' : 'bg-teal-600'
                    }`}
                    style={{ width: `${pct}%` }}
                  />
                </div>

                {/* Per-Step Module & Quiz Badges */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {course.modules.map((mod) => {
                    const completedAt = completionDateByModule.get(mod.id);
                    return (
                      <div
                        key={mod.id}
                        className={`rounded-lg border px-3 py-2.5 flex items-center gap-2.5 min-w-0 ${
                          mod.completed
                            ? 'border-emerald-200/90 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30'
                            : mod.locked
                              ? 'border-slate-200/60 dark:border-slate-800/60 bg-slate-50/60 dark:bg-slate-950/30 opacity-65'
                              : 'border-slate-200/80 dark:border-slate-800/80 bg-white/70 dark:bg-slate-900/60'
                        }`}
                      >
                        <div
                          className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                            mod.completed
                              ? 'bg-emerald-600 text-white'
                              : mod.locked
                                ? 'bg-slate-200 dark:bg-slate-800 text-slate-400'
                                : 'bg-teal-100 dark:bg-teal-900/50 text-teal-700 dark:text-teal-300'
                          }`}
                        >
                          {mod.completed ? (
                            <CheckCircle2 className="w-4 h-4" />
                          ) : mod.locked ? (
                            <Lock className="w-3.5 h-3.5" />
                          ) : (
                            <BookOpen className="w-3.5 h-3.5" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                            {t.moduleShortPrefix(mod.orderIndex)}: {mod.title}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {mod.completed
                              ? completedAt
                                ? `${t.stepBadgeCompleted} · ${formatDate(completedAt)}`
                                : t.stepBadgeCompleted
                              : mod.locked
                                ? t.stepBadgeLocked
                                : t.stepBadgePending}
                          </p>
                        </div>
                      </div>
                    );
                  })}

                  {course.quizzes.map((q) => {
                    const passMeta = passedDateByQuiz.get(q.id);
                    return (
                      <div
                        key={q.id}
                        className={`rounded-lg border px-3 py-2.5 flex items-center gap-2.5 min-w-0 ${
                          q.passed
                            ? 'border-indigo-200/90 dark:border-indigo-800/70 bg-indigo-50/70 dark:bg-indigo-950/30'
                            : q.locked
                              ? 'border-slate-200/60 dark:border-slate-800/60 bg-slate-50/60 dark:bg-slate-950/30 opacity-65'
                              : 'border-slate-200/80 dark:border-slate-800/80 bg-white/70 dark:bg-slate-900/60'
                        }`}
                      >
                        <div
                          className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
                            q.passed
                              ? 'bg-indigo-600 text-white'
                              : q.locked
                                ? 'bg-slate-200 dark:bg-slate-800 text-slate-400'
                                : 'bg-indigo-100 dark:bg-indigo-900/50 text-indigo-700 dark:text-indigo-300'
                          }`}
                        >
                          {q.passed ? (
                            q.isFinalExam ? (
                              <Award className="w-4 h-4" />
                            ) : (
                              <ClipboardCheck className="w-4 h-4" />
                            )
                          ) : q.locked ? (
                            <Lock className="w-3.5 h-3.5" />
                          ) : (
                            <ClipboardCheck className="w-3.5 h-3.5" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                            {q.title}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                            {q.passed
                              ? `${t.passedQuizBadge(q.bestScore ?? passMeta?.score ?? 100)}${
                                  passMeta?.submittedAt ? ` · ${formatDate(passMeta.submittedAt)}` : ''
                                }`
                              : q.locked
                                ? t.stepBadgeLocked
                                : `${t.passThresholdPrefix} ${q.passingScore}%`}
                          </p>
                        </div>
                      </div>
                    );
                  })}

                  {courseCert && (
                    <div className="rounded-lg border border-amber-300/90 dark:border-amber-700/70 bg-amber-50/80 dark:bg-amber-950/35 px-3 py-2.5 flex items-center gap-2.5 min-w-0">
                      <div className="w-7 h-7 rounded-lg bg-amber-500 text-white flex items-center justify-center shrink-0">
                        <Trophy className="w-4 h-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {t.certificateIssued}
                        </p>
                        <p className="text-[11px] font-mono-num text-amber-800 dark:text-amber-300 truncate">
                          {courseCert.verificationCode}
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
