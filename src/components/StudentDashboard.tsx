import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Award,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  FileText,
  GraduationCap,
  Lock,
  PlayCircle,
  Search,
  Unlock,
  X,
} from 'lucide-react';
import { ApiError, apiRequest } from '../lib/api';
import { useLanguage } from '../lib/i18n';
import type { AuthUser, CertificateRecord, Course, CourseModule, CourseQuiz, StudentPageKey } from '../types';
import { CertificateRenderer } from './CertificateRenderer';
import { CommunityForum } from './CommunityForum';
import { ProtectedVideoPlayer } from './ProtectedVideoPlayer';
import { QuizEngine } from './QuizEngine';
import { StudentProfile } from './StudentProfile';

interface StudentDashboardProps {
  user: AuthUser;
  activeTab: 'courses' | 'certifications' | 'forum' | 'profile';
  lockedPages?: StudentPageKey[];
  onLockedPagesChange?: (pages: StudentPageKey[]) => void;
  onOpenCertifications?: () => void;
  onOpenChat?: () => void;
  onSessionExpired?: () => void;
}

type ClassroomStage =
  | { kind: 'lesson'; moduleId: string }
  | { kind: 'quiz'; quizId: string };

type SyllabusStep =
  | { kind: 'lesson'; id: string; label: string; locked: boolean; module: CourseModule }
  | { kind: 'quiz'; id: string; label: string; locked: boolean; quiz: CourseQuiz; parentModule: CourseModule | null };

export const StudentDashboard: React.FC<StudentDashboardProps> = ({
  user,
  activeTab,
  lockedPages = [],
  onLockedPagesChange,
  onOpenCertifications,
  onOpenChat,
  onSessionExpired,
}) => {
  const { t, translateTrack, translateTier } = useLanguage();
  const [courses, setCourses] = useState<Course[]>([]);
  const [certificates, setCertificates] = useState<CertificateRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [courseSearch, setCourseSearch] = useState('');
  const [courseFilter, setCourseFilter] = useState<'all' | 'in_progress' | 'completed'>('all');

  const [enteredCourseId, setEnteredCourseId] = useState<string | null>(null);
  const [stage, setStage] = useState<ClassroomStage | null>(null);
  const [mobilePane, setMobilePane] = useState<'stage' | 'syllabus'>('stage');
  const [lessonTab, setLessonTab] = useState<'overview' | 'materials'>('overview');

  const [mediaTicket, setMediaTicket] = useState<{
    mode: 'drive-api-stream' | 'drive-embed-fallback' | 'interactive-clinical-stream';
    streamUrl?: string;
    previewUrl?: string;
    authorizedEmail?: string | null;
  } | null>(null);
  const [materialTicket, setMaterialTicket] = useState<{
    mode: string;
    streamUrl?: string;
    previewUrl?: string;
    authorizedEmail?: string | null;
  } | null>(null);
  const [loadingMedia, setLoadingMedia] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const [unlockNotice, setUnlockNotice] = useState<string | null>(null);
  const syncVersionsRef = useRef<{ unlockVersion: number; curriculumVersion: number } | null>(null);
  const prevUnlockStateRef = useRef<{ modules: Map<string, { locked: boolean; title: string }>; quizzes: Map<string, { locked: boolean; title: string }> } | null>(null);
  const stageRef = useRef<ClassroomStage | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const refreshingRef = useRef(false);
  const onSessionExpiredRef = useRef(onSessionExpired);
  const tRef = useRef(t);

  useEffect(() => {
    stageRef.current = stage;
  }, [stage]);

  useEffect(() => {
    onSessionExpiredRef.current = onSessionExpired;
  }, [onSessionExpired]);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const showUnlockNotice = useCallback((message: string) => {
    setUnlockNotice(message);
    if (noticeTimerRef.current) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setUnlockNotice(null);
      noticeTimerRef.current = null;
    }, 6000);
  }, []);

  const fetchMediaForModule = useCallback(async (mod: CourseModule) => {
    setMediaTicket(null);
    setMaterialTicket(null);
    setMediaError(null);
    if (mod.locked) return;

    setLoadingMedia(true);
    try {
      const ticket = await apiRequest(`/api/drive/ticket/${mod.id}/video`);
      setMediaTicket(ticket);

      if (mod.hasMaterial) {
        const mTicket = await apiRequest(`/api/drive/ticket/${mod.id}/material`);
        setMaterialTicket(mTicket);
      }
    } catch (err: any) {
      setMediaError(err?.message || 'Unable to authorize Restricted lesson stream.');
    } finally {
      setLoadingMedia(false);
    }
  }, []);

  const loadDashboard = useCallback(
    async (options: { silent?: boolean } = {}) => {
      if (refreshingRef.current) return;
      refreshingRef.current = true;
      try {
        const res = await apiRequest<{
          courses: Course[];
          certificates: CertificateRecord[];
          lockedPages?: StudentPageKey[];
          syncVersions?: { unlockVersion: number; curriculumVersion: number };
        }>('/api/student/dashboard');

        if (Array.isArray(res.lockedPages)) {
          onLockedPagesChange?.(res.lockedPages);
        }
        if (res.syncVersions) {
          syncVersionsRef.current = res.syncVersions;
        }

        const nextModules = new Map<string, { locked: boolean; title: string }>();
        const nextQuizzes = new Map<string, { locked: boolean; title: string }>();
        const newlyUnlockedModules: CourseModule[] = [];
        const newlyUnlockedQuizzes: CourseQuiz[] = [];
        const prev = prevUnlockStateRef.current;

        for (const course of res.courses) {
          for (const mod of course.modules) {
            nextModules.set(mod.id, { locked: Boolean(mod.locked), title: mod.title });
            if (prev && !mod.locked) {
              const prevMod = prev.modules.get(mod.id);
              if (!prevMod || prevMod.locked) {
                newlyUnlockedModules.push(mod);
              }
            }
          }
          for (const q of course.quizzes) {
            nextQuizzes.set(q.id, { locked: Boolean(q.locked), title: q.title });
            if (prev && !q.locked) {
              const prevQuiz = prev.quizzes.get(q.id);
              if (prevQuiz && prevQuiz.locked) {
                newlyUnlockedQuizzes.push(q);
              }
            }
          }
        }

        prevUnlockStateRef.current = { modules: nextModules, quizzes: nextQuizzes };
        setCourses(res.courses);
        setCertificates(res.certificates);

        if (options.silent && prev) {
          const dict = tRef.current;
          if (newlyUnlockedModules.length === 1) {
            showUnlockNotice(dict.unlockToastSingle(newlyUnlockedModules[0].title));
          } else if (newlyUnlockedModules.length > 1) {
            showUnlockNotice(dict.unlockToastMultiple(newlyUnlockedModules.length));
          } else if (newlyUnlockedQuizzes.length > 0) {
            showUnlockNotice(dict.unlockToastQuizReady(newlyUnlockedQuizzes[0].title));
          }

          // If the student is currently looking at a locked module that just got unlocked, stream it immediately
          const currentStage = stageRef.current;
          if (currentStage?.kind === 'lesson') {
            const justUnlocked = newlyUnlockedModules.find((m) => m.id === currentStage.moduleId);
            if (justUnlocked) {
              void fetchMediaForModule(justUnlocked);
            }
          }
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401 && options.silent) {
          onSessionExpiredRef.current?.();
        }
      } finally {
        refreshingRef.current = false;
        if (!options.silent) setLoading(false);
      }
    },
    [fetchMediaForModule, showUnlockNotice]
  );

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  // Real-time serverless unlock sync (version check every 4s while visible + focus/visibility/online events)
  useEffect(() => {
    const checkSync = async () => {
      if (document.visibilityState !== 'visible' || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        return;
      }
      if (!syncVersionsRef.current || refreshingRef.current) return;
      try {
        const status = await apiRequest<{
          unlockVersion: number;
          curriculumVersion: number;
          lockedPages?: StudentPageKey[];
          status: string;
        }>('/api/student/sync-status');

        if (Array.isArray(status.lockedPages)) {
          onLockedPagesChange?.(status.lockedPages);
        }
        if (
          status.unlockVersion !== syncVersionsRef.current.unlockVersion ||
          status.curriculumVersion !== syncVersionsRef.current.curriculumVersion
        ) {
          await loadDashboard({ silent: true });
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onSessionExpiredRef.current?.();
        }
      }
    };

    const intervalId = window.setInterval(() => {
      void checkSync();
    }, 4000);

    const onFocusOrOnline = () => {
      void checkSync();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void checkSync();
      }
    };

    window.addEventListener('focus', onFocusOrOnline);
    window.addEventListener('online', onFocusOrOnline);
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocusOrOnline);
      window.removeEventListener('online', onFocusOrOnline);
      document.removeEventListener('visibilitychange', onVisibility);
      if (noticeTimerRef.current) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, [loadDashboard]);

  const enteredCourse = useMemo(
    () => courses.find((c) => c.id === enteredCourseId) || null,
    [courses, enteredCourseId]
  );

  // Build ordered syllabus sequence: Module -> Module Quizzes -> Final Certification Exam
  const syllabusSteps = useMemo<SyllabusStep[]>(() => {
    if (!enteredCourse) return [];
    const steps: SyllabusStep[] = [];
    for (const mod of enteredCourse.modules) {
      steps.push({
        kind: 'lesson',
        id: mod.id,
        label: `${mod.orderIndex}. ${mod.title}`,
        locked: Boolean(mod.locked),
        module: mod,
      });
      const modQuizzes = enteredCourse.quizzes.filter((q) => !q.isFinalExam && q.moduleId === mod.id);
      for (const q of modQuizzes) {
        steps.push({
          kind: 'quiz',
          id: q.id,
          label: q.title,
          locked: Boolean(q.locked),
          quiz: q,
          parentModule: mod,
        });
      }
    }
    const capstoneQuizzes = enteredCourse.quizzes.filter((q) => q.isFinalExam || !q.moduleId);
    for (const q of capstoneQuizzes) {
      steps.push({
        kind: 'quiz',
        id: q.id,
        label: q.title,
        locked: Boolean(q.locked),
        quiz: q,
        parentModule: null,
      });
    }
    return steps;
  }, [enteredCourse]);

  const openModuleLesson = async (mod: CourseModule) => {
    setStage({ kind: 'lesson', moduleId: mod.id });
    setMobilePane('stage');
    setLessonTab('overview');
    await fetchMediaForModule(mod);
  };

  const openQuizStage = (quiz: CourseQuiz) => {
    setStage({ kind: 'quiz', quizId: quiz.id });
    setMobilePane('stage');
  };

  const enterCourse = async (course: Course) => {
    setEnteredCourseId(course.id);
    setMobilePane('stage');
    const firstPreferred =
      course.modules.find((m) => !m.locked && !m.completed) ||
      course.modules.find((m) => !m.locked) ||
      course.modules[0] ||
      null;

    if (firstPreferred) {
      await openModuleLesson(firstPreferred);
    } else if (course.quizzes.length > 0) {
      openQuizStage(course.quizzes[0]);
    } else {
      setStage(null);
    }
  };

  const handleMarkComplete = async (modId: string) => {
    await apiRequest(`/api/student/modules/${modId}/complete`, { method: 'POST' });
    await loadDashboard();
  };

  const activeModule = useMemo(() => {
    if (!enteredCourse || stage?.kind !== 'lesson') return null;
    return enteredCourse.modules.find((m) => m.id === stage.moduleId) || null;
  }, [enteredCourse, stage]);

  const activeQuiz = useMemo(() => {
    if (!enteredCourse || stage?.kind !== 'quiz') return null;
    return enteredCourse.quizzes.find((q) => q.id === stage.quizId) || null;
  }, [enteredCourse, stage]);

  const activeStepIndex = useMemo(() => {
    if (!stage) return -1;
    return syllabusSteps.findIndex((s) => s.kind === stage.kind && s.id === (stage.kind === 'lesson' ? stage.moduleId : stage.quizId));
  }, [syllabusSteps, stage]);

  const prevStep = activeStepIndex > 0 ? syllabusSteps[activeStepIndex - 1] : null;
  const nextStep = activeStepIndex >= 0 && activeStepIndex < syllabusSteps.length - 1 ? syllabusSteps[activeStepIndex + 1] : null;

  const goToStep = (step: SyllabusStep) => {
    if (step.kind === 'lesson') {
      openModuleLesson(step.module);
    } else {
      openQuizStage(step.quiz);
    }
  };

  const totalUnlocked = courses.reduce((sum, c) => sum + (c.unlockedModules || 0), 0);
  const totalCompleted = courses.reduce((sum, c) => sum + (c.completedModules || 0), 0);
  const totalModulesAcrossCourses = courses.reduce((sum, c) => sum + (c.totalModules || 0), 0);
  const overallProgressPct = totalModulesAcrossCourses
    ? Math.round((totalCompleted / totalModulesAcrossCourses) * 100)
    : 0;
  const earnedCredits = certificates.reduce((sum, cert) => sum + cert.ceCredits, 0);

  const resumeTarget = useMemo(() => {
    return (
      courses.find((c) => c.modules.some((m) => !m.locked && !m.completed)) ||
      courses.find((c) => (c.unlockedModules || 0) > 0) ||
      courses[0] ||
      null
    );
  }, [courses]);

  const resumeModule = useMemo(() => {
    if (!resumeTarget) return null;
    return resumeTarget.modules.find((m) => !m.locked && !m.completed) || null;
  }, [resumeTarget]);

  const filteredCourses = useMemo(() => {
    const q = courseSearch.trim().toLowerCase();
    return courses.filter((c) => {
      const totalMods = c.totalModules || 0;
      const isCompleted = totalMods > 0 && (c.completedModules || 0) >= totalMods;
      if (courseFilter === 'completed' && !isCompleted) return false;
      if (courseFilter === 'in_progress' && (isCompleted || (c.unlockedModules || 0) === 0)) return false;

      if (!q) return true;
      return (
        c.title.toLowerCase().includes(q) ||
        c.track.toLowerCase().includes(q) ||
        translateTrack(c.track).toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q)
      );
    });
  }, [courses, courseSearch, courseFilter, translateTrack]);

  const isPageLocked = lockedPages.includes(activeTab);
  const pageDisplayName =
    activeTab === 'courses'
      ? t.navCourses
      : activeTab === 'certifications'
      ? t.navCertifications
      : activeTab === 'forum'
      ? t.navPeerForum
      : t.navProfile;

  if (loading) {
    return <div className="py-16 text-center text-sm text-slate-500">{t.loadingWorkspace}</div>;
  }

  return (
    <div className="space-y-6">
      {isPageLocked && (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-900/70 nuera-glass p-8 sm:p-14 text-center space-y-4">
          <div className="w-14 h-14 rounded-2xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 flex items-center justify-center mx-auto">
            <Lock className="w-7 h-7 text-rose-600 dark:text-rose-400" />
          </div>
          <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white">
            {t.lockedPageBannerTitle(pageDisplayName)}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300 max-w-md mx-auto">
            {t.lockedPageBannerDesc}
          </p>
          {onOpenChat && (
            <button
              type="button"
              onClick={onOpenChat}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#081C54] dark:bg-teal-600 px-5 py-2.5 text-xs font-semibold text-white hover:opacity-95 cursor-pointer"
            >
              <span>{t.openSupportChatBtn}</span>
            </button>
          )}
        </div>
      )}
      {unlockNotice && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-36 md:bottom-24 end-4 sm:end-6 z-40 max-w-sm rounded-xl border border-emerald-200 dark:border-emerald-700/70 bg-white/95 dark:bg-slate-900/95 shadow-lg backdrop-blur-md px-4 py-3 flex items-start gap-3"
        >
          <Unlock className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-slate-900 dark:text-white">{t.unlockToastTitle}</p>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 break-words">{unlockNotice}</p>
          </div>
          <button
            type="button"
            onClick={() => setUnlockNotice(null)}
            aria-label={t.dismissToastAria}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-0.5 shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {!isPageLocked && activeTab === 'courses' && !enteredCourse && (
        <>
          {/* Welcome & Resume Learning Banner */}
          <div className="rounded-2xl border nuera-glass p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-5">
            <div className="space-y-1.5 min-w-0">
              <p className="text-xs font-semibold text-teal-700 dark:text-teal-400">
                {translateTier(user.credentialTier)}
              </p>
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                {t.welcomeStudent(user.fullName)}
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-300 max-w-2xl">
                {t.studentOverviewSubtitle}
              </p>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center gap-4 lg:shrink-0">
              <div className="min-w-[190px] space-y-1.5">
                <div className="flex items-center justify-between gap-3 text-xs">
                  <span className="text-slate-600 dark:text-slate-400">{t.overallProgressLabel}</span>
                  <span className="font-mono-num font-bold text-slate-900 dark:text-white">
                    {overallProgressPct}%
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                  <div className="h-full bg-teal-600 transition-all" style={{ width: `${overallProgressPct}%` }} />
                </div>
                {resumeModule && resumeTarget && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate max-w-[240px]">
                    {t.nextUpLabel} {resumeModule.orderIndex}. {resumeModule.title}
                  </p>
                )}
              </div>

              {resumeTarget && (
                <button
                  type="button"
                  onClick={() => enterCourse(resumeTarget)}
                  className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#081C54] dark:bg-teal-600 px-4 py-2.5 min-h-[44px] text-xs font-semibold text-white hover:opacity-95 transition cursor-pointer shrink-0"
                >
                  <PlayCircle className="w-4 h-4 shrink-0" />
                  <span>{t.resumeLearningBtn}</span>
                  <ArrowRight className="w-3.5 h-3.5 shrink-0 rtl:rotate-180" />
                </button>
              )}
            </div>
          </div>

          {/* Progress Overview Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
            <div className="rounded-xl border nuera-glass p-4 sm:p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.unlockedModules}</p>
              <p className="mt-1.5 font-mono-num text-2xl font-bold text-slate-900 dark:text-white">{totalUnlocked}</p>
            </div>
            <div className="rounded-xl border nuera-glass p-4 sm:p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.completedModules}</p>
              <p className="mt-1.5 font-mono-num text-2xl font-bold text-teal-700 dark:text-teal-400">
                {totalCompleted}
              </p>
            </div>
            <div className="rounded-xl border nuera-glass p-4 sm:p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.earnedCeCredits}</p>
              <p className="mt-1.5 font-mono-num text-2xl font-bold text-slate-900 dark:text-white">
                {earnedCredits.toFixed(1)}
              </p>
            </div>
            <div className="rounded-xl border nuera-glass p-4 sm:p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.activeCertifications}</p>
              <p className="mt-1.5 font-mono-num text-2xl font-bold text-indigo-700 dark:text-indigo-400">
                {certificates.length}
              </p>
            </div>
          </div>

          {/* Courses Catalog Header & Search/Filter Toolbar */}
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white">{t.enrolledCurriculum}</h2>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-0.5">{t.enrolledCurriculumDesc}</p>
              </div>
            </div>

            <div className="rounded-xl border nuera-glass p-3 sm:p-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                <input
                  type="text"
                  value={courseSearch}
                  onChange={(e) => setCourseSearch(e.target.value)}
                  placeholder={t.searchCoursesPlaceholder}
                  className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-white/90 dark:bg-slate-900/90 ps-9 pe-9 py-2 min-h-[40px] text-sm text-slate-900 dark:text-white"
                />
                {courseSearch && (
                  <button
                    type="button"
                    onClick={() => setCourseSearch('')}
                    aria-label={t.clearSearchBtn}
                    className="absolute top-1/2 -translate-y-1/2 end-2.5 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="inline-flex items-center gap-1 p-1 rounded-lg border nuera-glass-subtle shrink-0">
                {(
                  [
                    { id: 'all', label: t.filterAllCourses },
                    { id: 'in_progress', label: t.filterInProgress },
                    { id: 'completed', label: t.filterCompleted },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setCourseFilter(item.id)}
                    className={`px-3 py-1.5 min-h-[34px] rounded-md text-xs font-semibold transition cursor-pointer ${
                      courseFilter === item.id
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Course Selection Catalog */}
          {filteredCourses.length === 0 ? (
            <div className="rounded-2xl border nuera-glass p-8 text-center space-y-3">
              <p className="text-sm font-medium text-slate-600 dark:text-slate-300">{t.noMatchingCourses}</p>
              <button
                type="button"
                onClick={() => {
                  setCourseSearch('');
                  setCourseFilter('all');
                }}
                className="inline-flex items-center justify-center rounded-lg border nuera-glass-subtle px-4 py-2 min-h-[40px] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
              >
                {t.resetCourseFilters}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {filteredCourses.map((c) => {
                const pct = c.totalModules ? Math.round(((c.completedModules || 0) / c.totalModules) * 100) : 0;
                const passedQuizzes = c.quizzes.filter((q) => q.passed).length;
                const hasStarted = (c.completedModules || 0) > 0 || passedQuizzes > 0;
                const nextLesson = c.modules.find((m) => !m.locked && !m.completed) || null;

                return (
                  <div
                    key={c.id}
                    className="rounded-2xl border nuera-glass overflow-hidden flex flex-col min-w-0 transition hover:border-teal-500/60"
                  >
                    <div className="h-44 w-full bg-slate-100 dark:bg-slate-800 relative">
                      <img
                        src={c.coverImage}
                        alt={c.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-slate-950/80 via-slate-950/20 to-transparent" />
                      <div className="absolute bottom-3 inset-x-4 flex items-center justify-between gap-2 text-xs text-white font-medium">
                        <span className="truncate">{translateTrack(c.track)}</span>
                        <span className="font-mono-num shrink-0">
                          {c.ceCredits} {t.ceCreditsUnit}
                        </span>
                      </div>
                    </div>

                    <div className="p-4 sm:p-5 flex-1 flex flex-col justify-between space-y-4">
                      <div className="space-y-1.5">
                        <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">{c.title}</h3>
                        <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 line-clamp-2 leading-relaxed">
                          {c.description}
                        </p>
                        {nextLesson && (
                          <p className="text-xs font-medium text-teal-700 dark:text-teal-400 truncate pt-1">
                            {t.nextUpLabel} {nextLesson.orderIndex}. {nextLesson.title}
                          </p>
                        )}
                      </div>

                      <div className="space-y-3 pt-3 border-t border-slate-200/70 dark:border-slate-800/70">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
                          <span>
                            <span className="font-mono-num">
                              {c.unlockedModules}/{c.totalModules}
                            </span>{' '}
                            {t.modulesUnlockedSuffix} · <span className="font-mono-num">{c.quizzes.length}</span>{' '}
                            {t.assessmentsSuffix}
                          </span>
                          <span className="font-mono-num font-semibold text-slate-900 dark:text-white shrink-0">
                            {pct}
                            {t.completeSuffix}
                          </span>
                        </div>

                        <div className="h-1.5 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                          <div className="h-full bg-teal-600 transition-all" style={{ width: `${pct}%` }} />
                        </div>

                        <button
                          type="button"
                          onClick={() => enterCourse(c)}
                          className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#081C54] dark:bg-teal-600 px-4 py-2.5 min-h-[44px] text-xs font-semibold text-white hover:opacity-95 transition cursor-pointer"
                        >
                          <BookOpen className="w-4 h-4 shrink-0" />
                          <span>{hasStarted ? t.continueCourse : t.enterCourseClassroom}</span>
                          <ArrowRight className="w-3.5 h-3.5 shrink-0 rtl:rotate-180" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      {!isPageLocked && activeTab === 'courses' && enteredCourse && (
        <div className="space-y-5">
          {/* Focused Classroom Header Bar */}
          <div className="rounded-2xl border nuera-glass p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <button
                type="button"
                onClick={() => {
                  setEnteredCourseId(null);
                  setStage(null);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border nuera-glass-subtle px-3 py-2 min-h-[40px] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-slate-800/80 shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5 shrink-0 rtl:rotate-180" />
                <span>{t.allCourses}</span>
              </button>

              <div className="min-w-0">
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                  {translateTrack(enteredCourse.track)} ·{' '}
                  <span className="font-mono-num">
                    {enteredCourse.ceCredits} {t.ceCreditsUnit}
                  </span>
                </p>
                <h2 className="text-base sm:text-xl font-bold text-slate-900 dark:text-white truncate">
                  {enteredCourse.title}
                </h2>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <div className="min-w-[140px] flex-1 sm:flex-initial space-y-1">
                <div className="flex items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400">
                  <span>
                    <span className="font-mono-num">
                      {enteredCourse.completedModules}/{enteredCourse.totalModules}
                    </span>{' '}
                    {t.lessonsSuffix}
                  </span>
                  <span className="font-mono-num font-bold text-slate-900 dark:text-white">
                    {enteredCourse.totalModules
                      ? Math.round(((enteredCourse.completedModules || 0) / enteredCourse.totalModules) * 100)
                      : 0}
                    %
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-slate-200/80 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-teal-600 transition-all"
                    style={{
                      width: `${
                        enteredCourse.totalModules
                          ? Math.round(((enteredCourse.completedModules || 0) / enteredCourse.totalModules) * 100)
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>

              {courses.length > 1 && (
                <select
                  aria-label={t.switchCourseAria}
                  value={enteredCourse.id}
                  onChange={(e) => {
                    const next = courses.find((c) => c.id === e.target.value);
                    if (next) enterCourse(next);
                  }}
                  className="w-full sm:w-auto sm:max-w-[220px] rounded-lg border nuera-glass-subtle px-3 py-2 min-h-[40px] text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer"
                >
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Mobile Classroom View Switcher */}
          <div className="lg:hidden grid grid-cols-2 gap-1 p-1 rounded-xl border nuera-glass-subtle">
            <button
              type="button"
              onClick={() => setMobilePane('stage')}
              className={`py-2.5 min-h-[42px] px-3 text-xs font-semibold rounded-lg transition cursor-pointer ${
                mobilePane === 'stage'
                  ? 'bg-white/95 dark:bg-slate-900/95 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {stage?.kind === 'quiz' ? t.activeAssessment : t.activeLecture}
            </button>
            <button
              type="button"
              onClick={() => setMobilePane('syllabus')}
              className={`py-2.5 min-h-[42px] px-3 text-xs font-semibold rounded-lg transition cursor-pointer ${
                mobilePane === 'syllabus'
                  ? 'bg-white/95 dark:bg-slate-900/95 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {t.courseSyllabus} ({enteredCourse.modules.length})
            </button>
          </div>

          {/* 2-Column Structured Classroom Workspace */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Syllabus Sidebar */}
            <aside
              className={`lg:col-span-4 min-w-0 lg:sticky lg:top-20 lg:max-h-[calc(100vh-6rem)] lg:overflow-y-auto ${
                mobilePane === 'syllabus' ? 'block' : 'hidden lg:block'
              }`}
            >
              <div className="rounded-2xl border nuera-glass overflow-hidden">
                <div className="px-4 sm:px-5 py-4 border-b border-slate-200/70 dark:border-slate-800/70">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">{t.courseSyllabus}</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{t.courseSyllabusDesc}</p>
                </div>

                {/* Ordered Modules & Their Nested Module Quizzes */}
                <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
                  {enteredCourse.modules.map((mod) => {
                    const isActiveLesson = stage?.kind === 'lesson' && stage.moduleId === mod.id;
                    const modQuizzes = enteredCourse.quizzes.filter((q) => !q.isFinalExam && q.moduleId === mod.id);

                    return (
                      <div key={mod.id}>
                        <button
                          type="button"
                          onClick={() => openModuleLesson(mod)}
                          className={`w-full text-start px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 transition min-h-[56px] cursor-pointer ${
                            isActiveLesson
                              ? 'bg-teal-500/14 dark:bg-teal-500/18'
                              : mod.locked
                                ? 'opacity-65 bg-slate-100/35 dark:bg-slate-950/25 hover:bg-slate-100/60 dark:hover:bg-slate-900/40'
                                : 'hover:bg-white/60 dark:hover:bg-slate-800/50'
                          }`}
                        >
                          <div className="flex items-start gap-2.5 min-w-0">
                            <span className="mt-0.5 shrink-0">
                              {mod.locked ? (
                                <Lock className="w-4 h-4 text-slate-400" />
                              ) : mod.completed ? (
                                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                              ) : (
                                <PlayCircle
                                  className={`w-4 h-4 ${
                                    isActiveLesson ? 'text-teal-700 dark:text-teal-300' : 'text-teal-600'
                                  }`}
                                />
                              )}
                            </span>
                            <div className="min-w-0 space-y-0.5">
                              <p className="text-sm font-semibold text-slate-900 dark:text-white leading-snug break-words">
                                {mod.orderIndex}. {mod.title}
                              </p>
                              <p className="text-xs text-slate-500 dark:text-slate-400">
                                <span className="font-mono-num">
                                  {mod.durationMinutes} {t.minUnit}
                                </span>{' '}
                                · {mod.locked ? t.lockedByAdmin : mod.completed ? t.completedStatus : t.lectureReady}
                              </p>
                            </div>
                          </div>
                          <ChevronRight className="w-4 h-4 text-slate-400 shrink-0 rtl:rotate-180" />
                        </button>

                        {/* Nested Quizzes Belonging Strictly to This Module */}
                        {modQuizzes.map((q) => {
                          const isActiveQuiz = stage?.kind === 'quiz' && stage.quizId === q.id;
                          return (
                            <button
                              key={q.id}
                              type="button"
                              onClick={() => openQuizStage(q)}
                              className={`w-full text-start ps-9 pe-4 sm:pe-5 py-2.5 flex items-center justify-between gap-3 border-t border-slate-200/50 dark:border-slate-800/50 transition min-h-[46px] cursor-pointer ${
                                isActiveQuiz
                                  ? 'bg-indigo-500/12 dark:bg-indigo-500/18'
                                  : q.locked
                                    ? 'opacity-65 hover:bg-slate-100/50 dark:hover:bg-slate-900/40'
                                    : 'hover:bg-white/50 dark:hover:bg-slate-800/40'
                              }`}
                            >
                              <div className="flex items-start gap-2 min-w-0">
                                <ClipboardCheck
                                  className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${
                                    q.passed
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : q.locked
                                        ? 'text-slate-400'
                                        : 'text-indigo-600 dark:text-indigo-400'
                                  }`}
                                />
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                                    {q.title}
                                  </p>
                                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {t.moduleQuiz} ·{' '}
                                    {q.locked
                                      ? t.lockedStatus
                                      : q.passed
                                        ? `${t.passedStatus} (${q.bestScore}%)`
                                        : q.bestScore !== null && q.bestScore !== undefined
                                          ? `${t.bestPrefix} ${q.bestScore}% · ${t.passThresholdPrefix} ${q.passingScore}%`
                                          : `${q.questionCount ?? q.questions.length} ${t.qsShort} · ${t.passThresholdPrefix} ${q.passingScore}%`}
                                  </p>
                                </div>
                              </div>
                              {q.locked ? (
                                <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0 rtl:rotate-180" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>

                {/* Dedicated Capstone / Final Certification Assessment Section */}
                {enteredCourse.quizzes.some((q) => q.isFinalExam || !q.moduleId) && (
                  <div className="border-t border-slate-200/80 dark:border-slate-800/80 bg-white/35 dark:bg-slate-950/35">
                    <div className="px-4 sm:px-5 py-3 border-b border-slate-200/60 dark:border-slate-800/60">
                      <p className="text-xs font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                        <GraduationCap className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                        <span>{t.finalCertAssessment}</span>
                      </p>
                    </div>
                    <div className="divide-y divide-slate-200/60 dark:divide-slate-800/60">
                      {enteredCourse.quizzes
                        .filter((q) => q.isFinalExam || !q.moduleId)
                        .map((q) => {
                          const isActiveQuiz = stage?.kind === 'quiz' && stage.quizId === q.id;
                          return (
                            <button
                              key={q.id}
                              type="button"
                              onClick={() => openQuizStage(q)}
                              className={`w-full text-start px-4 sm:px-5 py-3.5 flex items-center justify-between gap-3 transition min-h-[54px] cursor-pointer ${
                                isActiveQuiz
                                  ? 'bg-teal-500/14 dark:bg-teal-500/20'
                                  : q.locked
                                    ? 'opacity-70 hover:bg-slate-100/50 dark:hover:bg-slate-900/40'
                                    : 'hover:bg-white/60 dark:hover:bg-slate-800/50'
                              }`}
                            >
                              <div className="min-w-0 space-y-0.5">
                                <p className="text-sm font-bold text-slate-900 dark:text-white break-words">
                                  {q.title}
                                </p>
                                <p className="text-xs text-slate-500 dark:text-slate-400">
                                  {q.locked
                                    ? t.unlocksAllModules
                                    : q.passed
                                      ? `${t.passedStatus} (${q.bestScore}%) · ${t.certificateIssued}`
                                      : `${q.questionCount ?? q.questions.length} ${t.questionsWord} · ${t.passThresholdPrefix} ${q.passingScore}%`}
                                </p>
                              </div>
                              {q.locked ? (
                                <Lock className="w-4 h-4 text-slate-400 shrink-0" />
                              ) : q.passed ? (
                                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              ) : (
                                <ChevronRight className="w-4 h-4 text-teal-600 shrink-0 rtl:rotate-180" />
                              )}
                            </button>
                          );
                        })}
                    </div>
                  </div>
                )}
              </div>
            </aside>

            {/* Right Focused Learning Stage */}
            <div className={`lg:col-span-8 min-w-0 space-y-5 ${mobilePane === 'stage' ? 'block' : 'hidden lg:block'}`}>
              {stage?.kind === 'lesson' && activeModule ? (
                activeModule.locked ? (
                  <div className="rounded-2xl border nuera-glass p-6 sm:p-10 text-center space-y-3">
                    <Lock className="w-10 h-10 text-slate-400 mx-auto" />
                    <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
                      {t.moduleLockedTitle(activeModule.orderIndex, activeModule.title)}
                    </h3>
                    <p className="text-sm text-slate-600 dark:text-slate-300 max-w-md mx-auto">{t.moduleLockedDesc}</p>
                  </div>
                ) : (
                  <div className="relative p-4 sm:p-6 space-y-5">
                    <div
                      aria-hidden="true"
                      className="absolute inset-0 rounded-2xl border nuera-glass pointer-events-none -z-10"
                    />
                    {/* Lesson Top Bar */}
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-teal-700 dark:text-teal-400">
                          {t.moduleProgressLabel(activeModule.orderIndex, enteredCourse.modules.length)} ·{' '}
                          <span className="font-mono-num">
                            {activeModule.durationMinutes} {t.minUnit}
                          </span>
                        </p>
                        <h3 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white mt-0.5 break-words">
                          {activeModule.title}
                        </h3>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
                        {!activeModule.completed ? (
                          <button
                            type="button"
                            onClick={() => handleMarkComplete(activeModule.id)}
                            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#081C54] dark:bg-teal-600 px-3.5 py-2 min-h-[42px] text-xs font-semibold text-white hover:opacity-95 cursor-pointer shrink-0"
                          >
                            <CheckCircle2 className="w-4 h-4 shrink-0" />
                            <span>{t.markLessonComplete}</span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-400 shrink-0 px-1 py-1.5">
                            <CheckCircle2 className="w-4 h-4 shrink-0" />
                            <span>{t.lessonCompleted}</span>
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Protected Video Stage */}
                    {loadingMedia ? (
                      <div className="aspect-video w-full rounded-xl bg-slate-950/90 border border-slate-800 flex items-center justify-center text-xs text-slate-300 px-4 text-center">
                        {t.preparingStream}
                      </div>
                    ) : mediaError ? (
                      <div className="aspect-video w-full rounded-xl bg-rose-950/85 border border-rose-700 flex flex-col items-center justify-center p-6 text-center text-rose-100 space-y-2">
                        <Lock className="w-8 h-8 text-rose-300" />
                        <p className="text-sm font-semibold max-w-md">{mediaError}</p>
                      </div>
                    ) : mediaTicket ? (
                      <ProtectedVideoPlayer
                        moduleId={activeModule.id}
                        moduleTitle={activeModule.title}
                        courseTitle={enteredCourse.title}
                        evidenceNotes={activeModule.evidenceNotes}
                        studentFullName={user.fullName}
                        studentUsername={user.username}
                        mode={mediaTicket.mode}
                        streamUrl={mediaTicket.streamUrl}
                        previewUrl={mediaTicket.previewUrl}
                        authorizedEmail={mediaTicket.authorizedEmail}
                      />
                    ) : null}

                    {/* Structured Lesson Sub-Navigation */}
                    <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800/70 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg border nuera-glass-subtle">
                          <button
                            type="button"
                            onClick={() => setLessonTab('overview')}
                            className={`px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-md transition cursor-pointer ${
                              lessonTab === 'overview'
                                ? 'bg-white/95 dark:bg-slate-900/95 text-slate-900 dark:text-white shadow-sm'
                                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                            }`}
                          >
                            {t.clinicalOverviewCitations}
                          </button>
                          {activeModule.hasMaterial && materialTicket && (
                            <button
                              type="button"
                              onClick={() => setLessonTab('materials')}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-semibold rounded-md transition cursor-pointer ${
                                lessonTab === 'materials'
                                  ? 'bg-white/95 dark:bg-slate-900/95 text-slate-900 dark:text-white shadow-sm'
                                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                              }`}
                            >
                              <FileText className="w-3.5 h-3.5 shrink-0" />
                              <span>{t.referenceMaterial}</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {lessonTab === 'overview' && (
                        <div className="space-y-4">
                          <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                            {activeModule.summary}
                          </p>

                          {activeModule.evidenceNotes && (
                            <div className="pt-3 border-t border-slate-200/60 dark:border-slate-800/60 space-y-1">
                              <p className="text-xs font-bold text-slate-900 dark:text-white">
                                {t.evidenceCitationsTitle}
                              </p>
                              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                                {activeModule.evidenceNotes}
                              </p>
                            </div>
                          )}
                        </div>
                      )}

                      {lessonTab === 'materials' && activeModule.hasMaterial && materialTicket && (
                        <div className="space-y-2.5">
                          <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 truncate">
                            {activeModule.driveMaterialName || t.clinicalRefDoc}
                          </p>
                          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden h-[320px] sm:h-[460px] bg-slate-100 dark:bg-slate-950 relative">
                            <iframe
                              src={
                                materialTicket.mode === 'drive-api-stream'
                                  ? materialTicket.streamUrl
                                  : materialTicket.previewUrl
                              }
                              title={activeModule.driveMaterialName || t.courseMaterialTitle}
                              className="w-full h-full border-0"
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Guided Progression Footer */}
                    <div className="pt-4 border-t border-slate-200/70 dark:border-slate-800/70 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5">
                      <button
                        type="button"
                        disabled={!prevStep}
                        onClick={() => prevStep && goToStep(prevStep)}
                        className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg border nuera-glass-subtle px-3 py-2 min-h-[42px] text-xs font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                      >
                        <ChevronLeft className="w-3.5 h-3.5 shrink-0 rtl:rotate-180" />
                        <span>{t.previousBtn}</span>
                      </button>

                      {nextStep && (
                        <button
                          type="button"
                          onClick={() => goToStep(nextStep)}
                          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg bg-[#081C54] dark:bg-teal-600 px-4 py-2 min-h-[42px] text-xs font-semibold text-white hover:opacity-95 transition cursor-pointer"
                        >
                          <span className="truncate max-w-[240px] sm:max-w-[320px]">
                            {t.nextPrefix} {nextStep.kind === 'quiz' ? `${t.takePrefix} ${nextStep.label}` : nextStep.label}
                          </span>
                          <ChevronRight className="w-3.5 h-3.5 shrink-0 rtl:rotate-180" />
                        </button>
                      )}
                    </div>
                  </div>
                )
              ) : stage?.kind === 'quiz' && activeQuiz ? (
                <div className="space-y-4">
                  {/* Dedicated Assessment Breadcrumb & Navigation Bar */}
                  <div className="rounded-2xl border nuera-glass px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        const parentMod =
                          (activeQuiz.moduleId && enteredCourse.modules.find((m) => m.id === activeQuiz.moduleId)) ||
                          enteredCourse.modules.find((m) => !m.locked) ||
                          enteredCourse.modules[0];
                        if (parentMod) openModuleLesson(parentMod);
                      }}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer min-h-[36px]"
                    >
                      <ArrowLeft className="w-3.5 h-3.5 shrink-0 rtl:rotate-180" />
                      <span>{activeQuiz.moduleId ? t.returnToModuleLecture : t.returnToCourseLectures}</span>
                    </button>

                    <div className="flex items-center gap-2">
                      {prevStep && (
                        <button
                          type="button"
                          onClick={() => goToStep(prevStep)}
                          className="inline-flex items-center gap-1 rounded-lg border nuera-glass-subtle px-2.5 py-1.5 min-h-[36px] text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          <ChevronLeft className="w-3.5 h-3.5 rtl:rotate-180" />
                          <span>{t.previousBtn}</span>
                        </button>
                      )}
                      {nextStep && (
                        <button
                          type="button"
                          onClick={() => goToStep(nextStep)}
                          className="inline-flex items-center gap-1 rounded-lg border nuera-glass-subtle px-2.5 py-1.5 min-h-[36px] text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                        >
                          <span>{t.nextBtn}</span>
                          <ChevronRight className="w-3.5 h-3.5 rtl:rotate-180" />
                        </button>
                      )}
                    </div>
                  </div>

                  {activeQuiz.locked ? (
                    <div className="rounded-2xl border nuera-glass p-6 sm:p-10 text-center space-y-3">
                      <Lock className="w-10 h-10 text-slate-400 mx-auto" />
                      <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white">
                        {t.quizCurrentlyLocked(activeQuiz.title)}
                      </h3>
                      <p className="text-sm text-slate-600 dark:text-slate-300 max-w-md mx-auto">
                        {activeQuiz.isFinalExam
                          ? t.finalExamLockedDesc(enteredCourse.modules.length)
                          : t.moduleQuizLockedDesc}
                      </p>
                    </div>
                  ) : (
                    <QuizEngine
                      key={activeQuiz.id}
                      quiz={activeQuiz}
                      onCompleted={loadDashboard}
                      onOpenCertifications={onOpenCertifications}
                    />
                  )}
                </div>
              ) : (
                <div className="rounded-2xl border nuera-glass p-6 sm:p-10 text-center space-y-3">
                  <PlayCircle className="w-10 h-10 text-teal-600 mx-auto" />
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">{t.selectFromSyllabus}</h3>
                  <p className="text-sm text-slate-600 dark:text-slate-300 max-w-md mx-auto">{t.selectFromSyllabusDesc}</p>
                  {enteredCourse.unlockedModules === 0 && (
                    <p className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400 pt-2">
                      <Unlock className="w-3.5 h-3.5 shrink-0" />
                      <span>{t.askAdminUnlock}</span>
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {!isPageLocked && activeTab === 'certifications' && (
        <div className="space-y-6">
          <div className="rounded-2xl border nuera-glass p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">{t.earnedCertsTitle}</h2>
              <p className="text-sm text-slate-600 dark:text-slate-300 mt-0.5">{t.earnedCertsDesc}</p>
            </div>
            <div className="grid grid-cols-2 gap-3 shrink-0">
              <div className="rounded-xl border nuera-glass-subtle px-4 py-2.5 text-center">
                <p className="text-[11px] text-slate-500 dark:text-slate-400">{t.totalCertsEarned}</p>
                <p className="font-mono-num text-lg font-bold text-slate-900 dark:text-white mt-0.5">
                  {certificates.length}
                </p>
              </div>
              <div className="rounded-xl border nuera-glass-subtle px-4 py-2.5 text-center">
                <p className="text-[11px] text-slate-500 dark:text-slate-400">{t.totalCeAwarded}</p>
                <p className="font-mono-num text-lg font-bold text-teal-700 dark:text-teal-400 mt-0.5">
                  {earnedCredits.toFixed(1)}
                </p>
              </div>
            </div>
          </div>

          {certificates.length === 0 ? (
            <div className="rounded-2xl border nuera-glass p-8 sm:p-12 text-center space-y-2">
              <Award className="w-10 h-10 text-slate-400 mx-auto" />
              <h3 className="text-base font-bold text-slate-900 dark:text-white">{t.noCertsYet}</h3>
              <p className="text-sm text-slate-500 max-w-md mx-auto">{t.noCertsDesc}</p>
            </div>
          ) : (
            <div className="space-y-8">
              {certificates.map((cert) => (
                <CertificateRenderer
                  key={cert.id}
                  config={cert.certificateConfig}
                  studentName={cert.studentName}
                  credentialTier={cert.credentialTier}
                  courseTitle={cert.courseTitle}
                  track={cert.track}
                  ceCredits={cert.ceCredits}
                  score={cert.score}
                  issuedAt={cert.issuedAt}
                  verificationCode={cert.verificationCode}
                  printable
                />
              ))}
            </div>
          )}
        </div>
      )}

      {!isPageLocked && activeTab === 'forum' && <CommunityForum user={user} />}

      {!isPageLocked && activeTab === 'profile' && (
        <StudentProfile
          user={user}
          courses={courses}
          certificates={certificates}
          onOpenCertifications={onOpenCertifications}
        />
      )}
    </div>
  );
};
