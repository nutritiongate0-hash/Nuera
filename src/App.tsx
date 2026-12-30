import React, { useEffect, useState } from 'react';
import {
  Award,
  BookOpen,
  LayoutDashboard,
  Lock,
  LogOut,
  MessageSquare,
  Moon,
  Sun,
  User,
  Users,
} from 'lucide-react';
import { AuthPortal } from './components/AuthPortal';
import { AdminStudio } from './components/AdminStudio';
import { IdentityBackdrop } from './components/IdentityBackdrop';
import { LanguageToggle } from './components/LanguageToggle';
import { NotificationsBell } from './components/NotificationsBell';
import { NuEraLogo } from './components/NuEraLogo';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { StudentDashboard } from './components/StudentDashboard';
import { SupportChatBubble } from './components/SupportChatBubble';
import { apiRequest, setAuthToken } from './lib/api';
import { disconnectGoogleDrive, initDriveAuth } from './lib/driveAuth';
import { useLanguage } from './lib/i18n';
import type { AuthUser, StudentPageKey } from './types';

export default function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [darkMode, setDarkMode] = useState(false);
  const [adminTab, setAdminTab] = useState<'overview' | 'courses' | 'students' | 'forum'>('overview');
  const [studentTab, setStudentTab] = useState<'courses' | 'certifications' | 'forum' | 'profile'>('courses');
  const [chatOpen, setChatOpen] = useState(false);
  const [lockedPages, setLockedPages] = useState<StudentPageKey[]>([]);
  const { t } = useLanguage();

  useEffect(() => {
    setLockedPages(user?.role === 'student' ? user.lockedPages || [] : []);
  }, [user?.id, user?.role, user?.lockedPages]);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  useEffect(() => {
    const unsub = initDriveAuth();
    return () => unsub();
  }, []);

  useEffect(() => {
    let active = true;
    apiRequest<{ user: AuthUser }>('/api/auth/me')
      .then((res) => {
        if (active && res?.user) {
          setUser(res.user);
        }
      })
      .catch(() => {
        // No persistent session cookie present or session expired
      })
      .finally(() => {
        if (active) setCheckingSession(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSessionExpired = () => {
    setAuthToken(null);
    setUser(null);
  };

  const handleLogout = async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    await disconnectGoogleDrive().catch(() => {});
    setAuthToken(null);
    setUser(null);
  };

  if (checkingSession) {
    return (
      <div className="relative min-h-screen flex flex-col items-center justify-center px-4">
        <IdentityBackdrop />
        <div className="relative z-10 flex flex-col items-center gap-4">
          <NuEraLogo size={42} />
          <p className="text-xs font-medium text-slate-600 dark:text-slate-300">{t.restoringSession}</p>
        </div>
        <OfflineIndicator />
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <AuthPortal onAuthenticated={setUser} />
        <OfflineIndicator />
      </>
    );
  }

  const adminNav = [
    { id: 'overview' as const, label: t.navOverview, icon: LayoutDashboard },
    { id: 'courses' as const, label: t.navCourseStudio, icon: BookOpen },
    { id: 'students' as const, label: t.navStudentsUnlocks, icon: Users },
    { id: 'forum' as const, label: t.navPeerForum, icon: MessageSquare },
  ];

  const studentNav = [
    { id: 'courses' as const, label: t.navCourses, icon: BookOpen },
    { id: 'certifications' as const, label: t.navCertifications, icon: Award },
    { id: 'forum' as const, label: t.navPeerForum, icon: MessageSquare },
    { id: 'profile' as const, label: t.navProfile, icon: User },
  ];

  return (
    <div className="relative min-h-screen text-slate-900 dark:text-slate-100 flex flex-col pb-20 md:pb-0 overflow-x-clip">
      <IdentityBackdrop />

      {/* Top Navigation Bar (Strict 3-zone contract) */}
      <header className="sticky top-0 z-30 flex items-center justify-between gap-2 sm:gap-6 px-3 sm:px-6 py-2.5 sm:py-3 border-b border-white/60 dark:border-slate-800/70 nuera-glass-bar no-print">
        <NuEraLogo size={26} />

        {/* Desktop Nav Links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
          {user.role === 'admin'
            ? adminNav.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setAdminTab(item.id)}
                  className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition cursor-pointer ${
                    adminTab === item.id
                      ? 'border-teal-600 text-slate-900 dark:text-white font-semibold'
                      : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {item.label}
                </button>
              ))
            : studentNav.map((item) => {
                const isLocked = lockedPages.includes(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setStudentTab(item.id)}
                    className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition cursor-pointer inline-flex items-center gap-1 ${
                      studentTab === item.id
                        ? 'border-teal-600 text-slate-900 dark:text-white font-semibold'
                        : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    } ${isLocked ? 'opacity-65' : ''}`}
                  >
                    <span>{item.label}</span>
                    {isLocked && <Lock className="w-3 h-3 text-rose-500 shrink-0" />}
                  </button>
                );
              })}
        </nav>

        {/* Primary Action / Account Controls */}
        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0 min-w-0">
          <div className="hidden lg:block text-end me-1">
            <p className="text-xs font-semibold text-slate-900 dark:text-white truncate max-w-[160px]">
              {user.fullName}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-mono-num truncate max-w-[160px]">
              {user.username}
            </p>
          </div>
          <NotificationsBell
            user={user}
            onNavigateTab={(tab) => {
              if (user.role === 'admin') {
                if (tab === 'overview' || tab === 'courses' || tab === 'students' || tab === 'forum') {
                  setAdminTab(tab);
                }
              } else {
                if (tab === 'courses' || tab === 'certifications' || tab === 'forum' || tab === 'profile') {
                  setStudentTab(tab);
                }
              }
            }}
            onOpenChat={() => setChatOpen(true)}
          />
          <PWAInstallButton />
          <LanguageToggle />
          <button
            type="button"
            onClick={() => setDarkMode((d) => !d)}
            className="flex items-center justify-center min-h-[36px] min-w-[36px] p-2 rounded-lg border nuera-glass-subtle text-slate-700 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-slate-800/80 cursor-pointer shrink-0"
            aria-label={darkMode ? t.switchToLight : t.switchToDark}
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#081C54] dark:bg-teal-600 px-2.5 sm:px-3.5 py-2 min-h-[36px] text-xs font-semibold text-white hover:opacity-95 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0 rtl:rotate-180" />
            <span className="sm:hidden">{t.signOutShort}</span>
            <span className="hidden sm:inline">{t.signOut}</span>
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-3 sm:px-6 py-4 sm:py-8 min-w-0">
        {user.role === 'admin' ? (
          <AdminStudio user={user} activeTab={adminTab} onNavigateTab={setAdminTab} />
        ) : (
          <StudentDashboard
            user={user}
            activeTab={studentTab}
            lockedPages={lockedPages}
            onLockedPagesChange={setLockedPages}
            onOpenCertifications={() => setStudentTab('certifications')}
            onOpenChat={() => setChatOpen(true)}
            onSessionExpired={handleSessionExpired}
          />
        )}
      </main>

      {/* Mobile Bottom Navigation Bar (<= 15% sticky height, >= 44px touch targets) */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 nuera-glass-bar border-t border-white/60 dark:border-slate-800/80 pb-safe no-print">
        <div className="grid grid-cols-4 h-16 items-center px-1">
          {user.role === 'admin'
            ? adminNav.map((item) => {
                const Icon = item.icon;
                const active = adminTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setAdminTab(item.id)}
                    className={`flex flex-col items-center justify-center min-h-[44px] px-1 text-[11px] font-medium ${
                      active ? 'text-teal-700 dark:text-teal-400 font-bold' : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    <Icon className="w-5 h-5" />
                    <span className="mt-1 truncate max-w-full">{item.label}</span>
                  </button>
                );
              })
            : studentNav.map((item) => {
                const Icon = item.icon;
                const active = studentTab === item.id;
                const isLocked = lockedPages.includes(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setStudentTab(item.id)}
                    className={`relative flex flex-col items-center justify-center min-h-[44px] px-1 text-[11px] font-medium ${
                      active ? 'text-teal-700 dark:text-teal-400 font-bold' : 'text-slate-600 dark:text-slate-400'
                    } ${isLocked ? 'opacity-65' : ''}`}
                  >
                    <Icon className="w-5 h-5" />
                    {isLocked && (
                      <Lock className="w-3 h-3 text-rose-500 absolute top-1.5 end-4" />
                    )}
                    <span className="mt-1 truncate max-w-full">{item.label}</span>
                  </button>
                );
              })}
        </div>
      </nav>

      {/* Global Bottom-Right Floating 3D Support Chat Bubble */}
      <SupportChatBubble user={user} externalOpen={chatOpen} onOpenChange={setChatOpen} />

      <OfflineIndicator />
    </div>
  );
}
