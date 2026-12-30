import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  BellRing,
  BookOpen,
  CheckCheck,
  Gift,
  LockOpen,
  Megaphone,
  MessageCircle,
  Send,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useLanguage } from '../lib/i18n';
import type { AppNotification, AuthUser } from '../types';

interface NotificationsBellProps {
  user: AuthUser;
  onNavigateTab?: (tab: string) => void;
  onOpenChat?: () => void;
}

const MAX_RECENT = 20;
const PAGE_SIZE = 10;

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function getPushSupport(): 'supported' | 'denied' | 'unsupported' {
  if (
    typeof window === 'undefined' ||
    !('Notification' in window) ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    return 'unsupported';
  }
  if (Notification.permission === 'denied') return 'denied';
  return 'supported';
}

export const NotificationsBell: React.FC<NotificationsBellProps> = ({
  user,
  onNavigateTab,
  onOpenChat,
}) => {
  const { t, formatDate } = useLanguage();
  const [open, setOpen] = useState(false);
  const [activeView, setActiveView] = useState<'list' | 'broadcast'>('list');
  const [items, setItems] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [totalAvailable, setTotalAvailable] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pushSupport, setPushSupport] = useState<'supported' | 'denied' | 'unsupported'>(() =>
    getPushSupport()
  );
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);

  // Broadcast state (for Admins with manageAnnouncements)
  const [bTitle, setBTitle] = useState('');
  const [bBody, setBBody] = useState('');
  const [bType, setBType] = useState<'announcement' | 'offer' | 'course'>('offer');
  const [bTarget, setBTarget] = useState<'students' | 'admins' | 'all'>('students');
  const [bSending, setBSending] = useState(false);
  const [bFeedback, setBFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const panelRef = useRef<HTMLDivElement>(null);
  const prevUnreadRef = useRef<number | null>(null);

  const canBroadcast =
    user.role === 'admin' && Boolean(user.isOwner || user.permissions?.manageAnnouncements);

  const fetchNotifications = useCallback(async (offset = 0, append = false) => {
    if (append) setLoadingMore(true);
    else setLoading(true);
    try {
      const res = await apiRequest<{
        notifications: AppNotification[];
        unreadCount: number;
        totalAvailable: number;
        hasMore: boolean;
      }>(`/api/notifications?limit=${PAGE_SIZE}&offset=${offset}`);
      setUnreadCount(res.unreadCount);
      prevUnreadRef.current = res.unreadCount;
      setTotalAvailable(res.totalAvailable);
      setHasMore(res.hasMore);
      if (append) {
        setItems((prev) => {
          const seen = new Set(prev.map((p) => p.id));
          return [...prev, ...res.notifications.filter((n) => !seen.has(n.id))].slice(0, MAX_RECENT);
        });
      } else {
        setItems(res.notifications);
      }
    } catch {
      // Keep current list on transient polling errors
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  const fetchUnreadCount = useCallback(async () => {
    if (document.visibilityState !== 'visible') return;
    try {
      const res = await apiRequest<{ unreadCount: number }>('/api/notifications/unread-count');
      const nextCount = res.unreadCount;
      if (
        prevUnreadRef.current !== null &&
        nextCount > prevUnreadRef.current &&
        typeof window !== 'undefined' &&
        'Notification' in window &&
        Notification.permission === 'granted' &&
        !open
      ) {
        // Pull latest item title to show gentle foreground alert when user isn't looking at the bell
        apiRequest<{ notifications: AppNotification[] }>('/api/notifications?limit=1&offset=0')
          .then((latest) => {
            const top = latest.notifications[0];
            if (!top) return;
            if ('serviceWorker' in navigator) {
              navigator.serviceWorker.ready
                .then((reg) => {
                  reg.showNotification(top.title, {
                    body: top.body,
                    icon: '/pwa-192x192.png',
                    badge: '/pwa-192x192.png',
                    tag: `nuera-fg-${top.id}`,
                  });
                })
                .catch(() => {});
            }
          })
          .catch(() => {});
      }
      prevUnreadRef.current = nextCount;
      setUnreadCount(nextCount);
    } catch {
      // Ignore silent polling errors
    }
  }, [open]);

  // Check existing service worker push subscription
  useEffect(() => {
    const support = getPushSupport();
    setPushSupport(support);
    if (support !== 'supported') return;
    let active = true;
    navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => {
        if (active) setPushSubscribed(Boolean(sub));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // Poll unread count every 8s
  useEffect(() => {
    fetchUnreadCount();
    const timer = window.setInterval(fetchUnreadCount, 8000);
    const onFocus = () => fetchUnreadCount();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [fetchUnreadCount]);

  // Load notifications whenever popover opens
  useEffect(() => {
    if (open) {
      fetchNotifications(0, false);
      setPushSupport(getPushSupport());
    }
  }, [open, fetchNotifications]);

  // Close popover on outside click or Escape
  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleMarkAllRead = async () => {
    try {
      await apiRequest('/api/notifications/read', {
        method: 'POST',
        body: JSON.stringify({ markAll: true }),
      });
      setItems((prev) => prev.map((n) => ({ ...n, read: true })));
      setUnreadCount(0);
      prevUnreadRef.current = 0;
    } catch {
      // ignore
    }
  };

  const handleItemClick = async (item: AppNotification) => {
    if (!item.read) {
      setItems((prev) => prev.map((n) => (n.id === item.id ? { ...n, read: true } : n)));
      setUnreadCount((c) => Math.max(0, c - 1));
      apiRequest('/api/notifications/read', {
        method: 'POST',
        body: JSON.stringify({ notificationId: item.id }),
      }).catch(() => {});
    }

    if (item.type === 'chat' && onOpenChat) {
      setOpen(false);
      onOpenChat();
      return;
    }
    if (item.linkTab && onNavigateTab) {
      setOpen(false);
      onNavigateTab(item.linkTab);
    }
  };

  const handleTogglePush = async () => {
    if (pushSupport !== 'supported' || pushBusy) return;
    setPushBusy(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      if (pushSubscribed) {
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          const endpoint = sub.endpoint;
          await sub.unsubscribe().catch(() => {});
          await apiRequest('/api/notifications/push-subscribe', {
            method: 'DELETE',
            body: JSON.stringify({ endpoint }),
          }).catch(() => {});
        }
        setPushSubscribed(false);
      } else {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
          setPushSupport(permission === 'denied' ? 'denied' : 'supported');
          setPushSubscribed(false);
          return;
        }
        const keyRes = await apiRequest<{ publicKey: string }>('/api/notifications/push-public-key');
        if (!keyRes?.publicKey) return;
        const sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(keyRes.publicKey),
        });
        await apiRequest('/api/notifications/push-subscribe', {
          method: 'POST',
          body: JSON.stringify({ subscription: sub.toJSON() }),
        });
        setPushSubscribed(true);
      }
    } catch {
      // ignore subscription failures (e.g. non-HTTPS dev iframe)
    } finally {
      setPushBusy(false);
    }
  };

  const handleBroadcastSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bTitle.trim() || !bBody.trim()) return;
    setBSending(true);
    setBFeedback(null);
    try {
      const res = await apiRequest<{ ok: boolean; sentCount: number }>(
        '/api/admin/notifications/broadcast',
        {
          method: 'POST',
          body: JSON.stringify({
            title: bTitle.trim(),
            body: bBody.trim(),
            type: bType,
            target: bTarget,
          }),
        }
      );
      setBFeedback({ kind: 'ok', text: t.broadcastSentSuccess(res.sentCount) });
      setBTitle('');
      setBBody('');
      fetchNotifications(0, false);
    } catch (err: any) {
      setBFeedback({ kind: 'err', text: err?.message || t.broadcastSendError });
    } finally {
      setBSending(false);
    }
  };

  const renderTypeIcon = (type: AppNotification['type']) => {
    switch (type) {
      case 'module_unlock':
        return <LockOpen className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />;
      case 'course':
        return <BookOpen className="w-4 h-4 text-teal-600 dark:text-teal-400" />;
      case 'offer':
        return <Gift className="w-4 h-4 text-amber-600 dark:text-amber-400" />;
      case 'chat':
        return <MessageCircle className="w-4 h-4 text-sky-600 dark:text-sky-400" />;
      case 'achievement':
        return <Trophy className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />;
      case 'announcement':
        return <Megaphone className="w-4 h-4 text-[#081C54] dark:text-teal-300" />;
      default:
        return <Sparkles className="w-4 h-4 text-slate-600 dark:text-slate-300" />;
    }
  };

  return (
    <div ref={panelRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="relative flex items-center justify-center min-h-[36px] min-w-[36px] p-2 rounded-lg border nuera-glass-subtle text-slate-700 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-slate-800/80 cursor-pointer shrink-0 transition"
        aria-label={t.notificationsAria}
        aria-expanded={open}
      >
        {unreadCount > 0 ? (
          <BellRing className="w-4 h-4 text-teal-700 dark:text-teal-400" />
        ) : (
          <Bell className="w-4 h-4" />
        )}
        {unreadCount > 0 && (
          <span className="absolute -top-1 -end-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center shadow-sm font-mono-num">
            {unreadCount > 20 ? '20+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="fixed sm:absolute top-16 sm:top-full sm:mt-2 end-3 sm:end-0 z-50 w-[calc(100vw-1.5rem)] sm:w-96 max-h-[80vh] flex flex-col rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl shadow-2xl overflow-hidden">
          {/* Header */}
          <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200/70 dark:border-slate-800">
            <div className="flex items-center gap-2 min-w-0">
              <Bell className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                {t.notificationsTitle}
              </h3>
              {unreadCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 text-[10px] font-bold font-mono-num">
                  {unreadCount}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {activeView === 'list' && unreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/40 cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  <span>{t.markAllRead}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label={t.closeBtn}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Optional Admin Tab Switcher */}
          {canBroadcast && (
            <div className="grid grid-cols-2 p-1.5 bg-slate-50/90 dark:bg-slate-800/50 border-b border-slate-200/70 dark:border-slate-800 gap-1">
              <button
                type="button"
                onClick={() => setActiveView('list')}
                className={`py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  activeView === 'list'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {t.notificationsTitle}
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveView('broadcast');
                  setBFeedback(null);
                }}
                className={`py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer flex items-center justify-center gap-1 ${
                  activeView === 'broadcast'
                    ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-400 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Megaphone className="w-3.5 h-3.5" />
                <span className="truncate">{t.broadcastTabLabel}</span>
              </button>
            </div>
          )}

          {/* Device Push Subscription Bar */}
          {activeView === 'list' && (
            <div className="flex items-center justify-between gap-2 px-4 py-2.5 bg-slate-50/80 dark:bg-slate-800/40 border-b border-slate-200/70 dark:border-slate-800">
              <div className="flex items-center gap-2 min-w-0">
                {pushSubscribed ? (
                  <BellRing className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                ) : (
                  <BellOff className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                )}
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {t.pushNotificationsLabel}
                  </p>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                    {pushSupport === 'unsupported'
                      ? t.pushUnsupportedStatus
                      : pushSupport === 'denied'
                      ? t.pushDeniedStatus
                      : pushSubscribed
                      ? t.pushEnabledStatus
                      : 'PC & Mobile'}
                  </p>
                </div>
              </div>
              {pushSupport === 'supported' && (
                <button
                  type="button"
                  disabled={pushBusy}
                  onClick={handleTogglePush}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap shrink-0 transition cursor-pointer disabled:opacity-60 ${
                    pushSubscribed
                      ? 'border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700'
                      : 'bg-teal-600 text-white hover:bg-teal-700'
                  }`}
                >
                  {pushBusy ? t.pushUpdating : pushSubscribed ? t.pushDisableBtn : t.pushEnableBtn}
                </button>
              )}
            </div>
          )}

          {/* Notifications List View */}
          {activeView === 'list' ? (
            <>
              <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
                {loading && items.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                    {t.loadingWorkspace}
                  </div>
                ) : items.length === 0 ? (
                  <div className="p-8 text-center">
                    <Bell className="w-8 h-8 mx-auto text-slate-300 dark:text-slate-600 mb-2" />
                    <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      {t.noNotificationsYet}
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                      {t.noNotificationsHint}
                    </p>
                  </div>
                ) : (
                  items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleItemClick(item)}
                      className={`w-full text-start px-4 py-3 flex items-start gap-3 transition cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60 ${
                        !item.read ? 'bg-teal-50/50 dark:bg-teal-950/20' : ''
                      }`}
                    >
                      <div className="mt-0.5 w-8 h-8 rounded-lg bg-white dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 flex items-center justify-center shrink-0">
                        {renderTypeIcon(item.type)}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <p
                            className={`text-xs leading-snug ${
                              !item.read
                                ? 'font-bold text-slate-900 dark:text-white'
                                : 'font-semibold text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {item.title}
                          </p>
                          {!item.read && (
                            <span className="mt-1 w-2 h-2 rounded-full bg-teal-600 shrink-0" />
                          )}
                        </div>
                        <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 line-clamp-2">
                          {item.body}
                        </p>
                        <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-1 font-mono-num">
                          {formatDate(item.createdAt, true)}
                        </p>
                      </div>
                    </button>
                  ))
                )}
              </div>

              {items.length > 0 && (
                <div className="px-4 py-2.5 border-t border-slate-200/70 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 flex items-center justify-between gap-2">
                  <span className="text-[10px] text-slate-500 dark:text-slate-400 font-mono-num">
                    {t.showingMaxNotifications(items.length, Math.min(totalAvailable || MAX_RECENT, MAX_RECENT))}
                  </span>
                  {hasMore && items.length < MAX_RECENT && (
                    <button
                      type="button"
                      disabled={loadingMore}
                      onClick={() => fetchNotifications(items.length, true)}
                      className="px-3 py-1 rounded-lg bg-[#081C54] dark:bg-teal-600 text-white text-[11px] font-semibold hover:opacity-95 cursor-pointer disabled:opacity-60"
                    >
                      {loadingMore ? '...' : t.loadMoreNotifications}
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            /* Broadcast Composer (Admins with manageAnnouncements) */
            <form onSubmit={handleBroadcastSubmit} className="p-4 space-y-3 overflow-y-auto">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t.broadcastTypeLabel}
                  </label>
                  <select
                    value={bType}
                    onChange={(e) => setBType(e.target.value as 'announcement' | 'offer' | 'course')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="offer">{t.broadcastTypeOffer}</option>
                    <option value="announcement">{t.broadcastTypeAnnouncement}</option>
                    <option value="course">{t.broadcastTypeCourse}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t.broadcastTargetLabel}
                  </label>
                  <select
                    value={bTarget}
                    onChange={(e) => setBTarget(e.target.value as 'students' | 'admins' | 'all')}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-2 text-xs text-slate-900 dark:text-white"
                  >
                    <option value="students">{t.broadcastTargetStudents}</option>
                    <option value="admins">{t.broadcastTargetAdmins}</option>
                    <option value="all">{t.broadcastTargetAll}</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {t.broadcastTitleLabel}
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={120}
                  value={bTitle}
                  onChange={(e) => setBTitle(e.target.value)}
                  placeholder={t.broadcastTitlePlaceholder}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {t.broadcastBodyLabel}
                </label>
                <textarea
                  required
                  minLength={4}
                  maxLength={400}
                  rows={3}
                  value={bBody}
                  onChange={(e) => setBBody(e.target.value)}
                  placeholder={t.broadcastBodyPlaceholder}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs text-slate-900 dark:text-white resize-none"
                />
              </div>

              {bFeedback && (
                <div
                  className={`rounded-lg px-3 py-2 text-[11px] font-semibold ${
                    bFeedback.kind === 'ok'
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                      : 'bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800'
                  }`}
                >
                  {bFeedback.text}
                </div>
              )}

              <button
                type="submit"
                disabled={bSending}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#081C54] dark:bg-teal-600 px-4 py-2.5 text-xs font-semibold text-white hover:opacity-95 cursor-pointer disabled:opacity-60"
              >
                <Send className="w-3.5 h-3.5 rtl:rotate-180" />
                <span>{bSending ? t.broadcastSendingBtn : t.broadcastSendBtn}</span>
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
};
