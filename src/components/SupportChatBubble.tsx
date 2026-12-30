import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Lock,
  MessageCircle,
  Search,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useLanguage } from '../lib/i18n';
import type { AuthUser, ChatMessage, ChatThread } from '../types';

interface SupportChatBubbleProps {
  user: AuthUser;
  externalOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export const SupportChatBubble: React.FC<SupportChatBubbleProps> = ({
  user,
  externalOpen,
  onOpenChange,
}) => {
  const { t, formatDate } = useLanguage();
  const isAdmin = user.role === 'admin';
  const [internalOpen, setInternalOpen] = useState(false);
  const open = externalOpen !== undefined ? externalOpen : internalOpen;

  const setOpen = useCallback(
    (next: boolean) => {
      if (externalOpen === undefined) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [externalOpen, onOpenChange]
  );

  const [unreadCount, setUnreadCount] = useState(0);
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [threadSearch, setThreadSearch] = useState('');
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [mobileShowThread, setMobileShowThread] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  const fetchUnread = useCallback(async () => {
    if (document.visibilityState !== 'visible') return;
    try {
      const res = await apiRequest<{ unreadCount: number }>('/api/chat/unread-count');
      setUnreadCount(res.unreadCount);
    } catch {
      // ignore transient errors
    }
  }, []);

  const fetchThreads = useCallback(
    async (silent = false) => {
      if (!isAdmin) return;
      if (!silent) setLoadingThreads(true);
      try {
        const res = await apiRequest<{ threads: ChatThread[] }>('/api/chat/threads');
        setThreads(res.threads);
        if (!selectedStudentId && res.threads.length > 0 && window.innerWidth >= 768) {
          setSelectedStudentId(res.threads[0].studentId);
        }
      } catch {
        // ignore transient errors
      } finally {
        if (!silent) setLoadingThreads(false);
      }
    },
    [isAdmin, selectedStudentId]
  );

  const fetchMessages = useCallback(
    async (studentId: string, silent = false) => {
      if (isAdmin && !studentId) {
        setMessages([]);
        return;
      }
      if (!silent) setLoadingMessages(true);
      try {
        const query = isAdmin ? `?studentId=${encodeURIComponent(studentId)}` : '';
        const res = await apiRequest<{ messages: ChatMessage[] }>(`/api/chat/messages${query}`);
        setMessages(res.messages);
        if (isAdmin) {
          setThreads((prev) =>
            prev.map((th) =>
              th.studentId === studentId ? { ...th, unreadForAdmin: 0 } : th
            )
          );
        } else {
          setUnreadCount(0);
        }
      } catch {
        // ignore
      } finally {
        if (!silent) setLoadingMessages(false);
      }
    },
    [isAdmin]
  );

  // Poll unread count when closed
  useEffect(() => {
    fetchUnread();
    const timer = window.setInterval(fetchUnread, 8000);
    return () => window.clearInterval(timer);
  }, [fetchUnread]);

  // Load & poll active conversation while open
  useEffect(() => {
    if (!open) return;
    if (isAdmin) {
      fetchThreads(false);
    } else {
      fetchMessages(user.id, false);
    }
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (isAdmin) {
        fetchThreads(true);
        if (selectedStudentId) fetchMessages(selectedStudentId, true);
      } else {
        fetchMessages(user.id, true);
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [open, isAdmin, user.id, selectedStudentId, fetchThreads, fetchMessages]);

  // Fetch messages when Admin selects a different thread
  useEffect(() => {
    if (open && isAdmin && selectedStudentId) {
      fetchMessages(selectedStudentId, false);
    }
  }, [open, isAdmin, selectedStudentId, fetchMessages]);

  // Smooth scroll to latest message
  useEffect(() => {
    if (open) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [open, messages.length]);

  // Escape closes modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, setOpen]);

  const filteredThreads = useMemo(() => {
    const q = threadSearch.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter(
      (th) =>
        th.studentName.toLowerCase().includes(q) ||
        th.studentPhone.toLowerCase().includes(q) ||
        th.lastMessage.toLowerCase().includes(q)
    );
  }, [threads, threadSearch]);

  const activeThread = useMemo(
    () => threads.find((th) => th.studentId === selectedStudentId) || null,
    [threads, selectedStudentId]
  );

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const body = draft.trim();
    if (!body || sending) return;
    if (isAdmin && !selectedStudentId) return;

    setSending(true);
    setSendError('');
    try {
      const payload = isAdmin
        ? { studentId: selectedStudentId, body }
        : { body };
      const res = await apiRequest<{ message: ChatMessage }>('/api/chat/messages', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setMessages((prev) => [...prev, res.message]);
      setDraft('');
      if (isAdmin) {
        fetchThreads(true);
      }
    } catch (err: any) {
      setSendError(err?.message || 'Unable to send message.');
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      {/* Bottom-Right Floating 3D Chat Bubble */}
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t.chatBubbleAria}
        className="nuera-chat-orb-3d fixed bottom-20 md:bottom-6 end-4 md:end-6 z-40 w-14 h-14 sm:w-16 sm:h-16 rounded-full flex items-center justify-center text-white cursor-pointer focus:outline-none focus-visible:ring-4 focus-visible:ring-teal-400/50 no-print"
      >
        <MessageCircle className="w-7 h-7 sm:w-8 sm:h-8 drop-shadow-md" />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -end-1 min-w-[22px] h-[22px] px-1.5 rounded-full bg-rose-600 text-white text-[11px] font-bold flex items-center justify-center ring-2 ring-white dark:ring-slate-900 shadow-lg font-mono-num">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {/* Blurred Full-Screen Modal Backdrop */}
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-950/35 backdrop-blur-md no-print"
          role="dialog"
          aria-modal="true"
          aria-label={isAdmin ? t.chatModalTitleAdmin : t.chatModalTitleStudent}
          onClick={(e) => {
            if (e.target === e.currentTarget) setOpen(false);
          }}
        >
          <div className="w-full max-w-4xl h-[82vh] max-h-[680px] flex flex-col rounded-2xl border border-white/60 dark:border-slate-700/80 bg-white/95 dark:bg-slate-900/95 backdrop-blur-2xl shadow-2xl overflow-hidden">
            {/* Header */}
            <div className="flex items-center justify-between gap-3 px-4 sm:px-5 py-3.5 border-b border-slate-200/80 dark:border-slate-800 bg-gradient-to-r from-[#081C54] to-[#0B6F7A] text-white shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-white/15 backdrop-blur-sm flex items-center justify-center shrink-0">
                  {isAdmin ? (
                    <ShieldCheck className="w-5 h-5" />
                  ) : (
                    <MessageCircle className="w-5 h-5" />
                  )}
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm sm:text-base font-bold truncate">
                    {isAdmin ? t.chatModalTitleAdmin : t.chatModalTitleStudent}
                  </h2>
                  <p className="text-[11px] text-white/80 truncate flex items-center gap-1">
                    <Lock className="w-3 h-3 shrink-0" />
                    <span className="truncate">
                      {isAdmin ? t.chatModalSubtitleAdmin : t.chatModalSubtitleStudent}
                    </span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition cursor-pointer shrink-0"
                aria-label={t.closeBtn}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 flex min-h-0 overflow-hidden">
              {/* Admin Threads Sidebar */}
              {isAdmin && (
                <aside
                  className={`${
                    mobileShowThread ? 'hidden md:flex' : 'flex'
                  } w-full md:w-72 lg:w-80 flex-col border-e border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 min-h-0`}
                >
                  <div className="p-3 border-b border-slate-200/70 dark:border-slate-800">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={threadSearch}
                        onChange={(e) => setThreadSearch(e.target.value)}
                        placeholder={t.chatSearchThreadsPlaceholder}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 ps-8 pe-3 py-2 text-xs text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                  <div className="flex-1 overflow-y-auto divide-y divide-slate-200/60 dark:divide-slate-800/80">
                    {loadingThreads && threads.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500">...</div>
                    ) : filteredThreads.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                        {t.chatNoThreadsYet}
                      </div>
                    ) : (
                      filteredThreads.map((th) => {
                        const selected = th.studentId === selectedStudentId;
                        return (
                          <button
                            key={th.id}
                            type="button"
                            onClick={() => {
                              setSelectedStudentId(th.studentId);
                              setMobileShowThread(true);
                            }}
                            className={`w-full text-start px-3.5 py-3 transition cursor-pointer hover:bg-white dark:hover:bg-slate-800/80 ${
                              selected
                                ? 'bg-white dark:bg-slate-800 border-s-2 border-teal-600'
                                : ''
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                                {th.studentName}
                              </p>
                              {th.unreadForAdmin > 0 && (
                                <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold font-mono-num shrink-0">
                                  {th.unreadForAdmin}
                                </span>
                              )}
                            </div>
                            <p className="text-[10px] text-slate-500 dark:text-slate-400 font-mono-num truncate" dir="ltr">
                              {th.studentPhone}
                            </p>
                            <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1 truncate">
                              {th.lastSenderRole === 'admin' ? `${t.chatAdminBadge}: ` : ''}
                              {th.lastMessage}
                            </p>
                          </button>
                        );
                      })
                    )}
                  </div>
                </aside>
              )}

              {/* Active Messages Pane */}
              <section
                className={`${
                  isAdmin && !mobileShowThread ? 'hidden md:flex' : 'flex'
                } flex-1 flex-col min-w-0 min-h-0`}
              >
                {isAdmin && activeThread && (
                  <div className="flex items-center gap-2 px-4 py-2.5 border-b border-slate-200/70 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 shrink-0">
                    <button
                      type="button"
                      onClick={() => setMobileShowThread(false)}
                      className="md:hidden inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5 rtl:rotate-180" />
                      <span>{t.chatBackToThreads}</span>
                    </button>
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-slate-900 dark:text-white truncate">
                        {activeThread.studentName}
                      </p>
                      <p className="text-[10px] text-slate-500 dark:text-slate-400 font-mono-num truncate" dir="ltr">
                        {activeThread.studentPhone}
                      </p>
                    </div>
                  </div>
                )}

                <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-gradient-to-b from-slate-50/40 to-white/40 dark:from-slate-950/30 dark:to-slate-900/30">
                  {isAdmin && !selectedStudentId ? (
                    <div className="h-full flex flex-col items-center justify-center text-center px-6">
                      <MessageCircle className="w-10 h-10 text-slate-300 dark:text-slate-600 mb-2" />
                      <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                        {t.chatSelectThreadPrompt}
                      </p>
                    </div>
                  ) : loadingMessages && messages.length === 0 ? (
                    <div className="h-full flex items-center justify-center text-xs text-slate-500">
                      ...
                    </div>
                  ) : messages.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-center px-6">
                      <div className="w-12 h-12 rounded-2xl bg-teal-50 dark:bg-teal-950/40 flex items-center justify-center mb-3">
                        <Lock className="w-5 h-5 text-teal-600 dark:text-teal-400" />
                      </div>
                      <p className="text-xs font-medium text-slate-600 dark:text-slate-300 max-w-sm">
                        {isAdmin ? t.chatEmptyMessagesAdmin : t.chatEmptyMessagesStudent}
                      </p>
                    </div>
                  ) : (
                    messages.map((m) => {
                      const isMine = isAdmin ? m.senderRole === 'admin' : m.senderRole === 'student';
                      return (
                        <div
                          key={m.id}
                          className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                        >
                          <div
                            className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed shadow-sm whitespace-pre-wrap break-words ${
                              isMine
                                ? 'bg-[#081C54] dark:bg-teal-600 text-white rounded-ee-sm'
                                : 'bg-white dark:bg-slate-800 border border-slate-200/80 dark:border-slate-700 text-slate-900 dark:text-slate-100 rounded-es-sm'
                            }`}
                          >
                            <div className="flex items-center gap-1.5 mb-1">
                              <span
                                className={`text-[10px] font-bold ${
                                  isMine
                                    ? 'text-teal-200 dark:text-teal-100'
                                    : 'text-teal-700 dark:text-teal-400'
                                }`}
                              >
                                {m.senderName}
                              </span>
                              {m.senderRole === 'admin' && (
                                <span
                                  className={`text-[9px] font-bold px-1.5 py-0.2 rounded-full ${
                                    isMine
                                      ? 'bg-white/20 text-white'
                                      : 'bg-teal-100 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300'
                                  }`}
                                >
                                  {t.chatAdminBadge}
                                </span>
                              )}
                            </div>
                            <p>{m.body}</p>
                          </div>
                          <span className="text-[10px] text-slate-400 dark:text-slate-500 mt-1 px-1 font-mono-num">
                            {formatDate(m.createdAt, true)}
                          </span>
                        </div>
                      );
                    })
                  )}
                  <div ref={endRef} />
                </div>

                {/* Composer */}
                {(!isAdmin || selectedStudentId) && (
                  <form
                    onSubmit={handleSend}
                    className="p-3 sm:p-4 border-t border-slate-200/80 dark:border-slate-800 bg-white/90 dark:bg-slate-900/90 shrink-0"
                  >
                    {sendError && (
                      <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 mb-2">
                        {sendError}
                      </p>
                    )}
                    <div className="flex items-end gap-2">
                      <textarea
                        rows={1}
                        maxLength={1500}
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            handleSend(e);
                          }
                        }}
                        placeholder={t.chatMessagePlaceholder}
                        className="flex-1 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3.5 py-2.5 text-xs text-slate-900 dark:text-white resize-none focus:outline-none focus:ring-2 focus:ring-teal-500/40"
                      />
                      <button
                        type="submit"
                        disabled={sending || !draft.trim()}
                        aria-label={t.chatSendAria}
                        className="inline-flex items-center justify-center w-10 h-10 rounded-xl bg-[#081C54] dark:bg-teal-600 text-white hover:opacity-95 disabled:opacity-50 cursor-pointer shrink-0 transition"
                      >
                        <Send className="w-4 h-4 rtl:rotate-180" />
                      </button>
                    </div>
                  </form>
                )}
              </section>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
