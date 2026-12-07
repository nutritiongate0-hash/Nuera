import React, { useEffect, useState } from 'react';
import { MessageSquare, Pin, Plus, Send, Trash2 } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useLanguage } from '../lib/i18n';
import type { AuthUser, ForumPost } from '../types';

const CATEGORIES = [
  'All Discussions',
  'Clinical Case Study',
  'Evidence & Research',
  'Dietary Protocols',
  'Certification Q&A',
];

export const CommunityForum: React.FC<{ user: AuthUser }> = ({ user }) => {
  const { t, translateCategory, formatDate } = useLanguage();
  const [posts, setPosts] = useState<ForumPost[]>([]);
  const [activeCategory, setActiveCategory] = useState('All Discussions');
  const [loading, setLoading] = useState(true);
  const [showComposer, setShowComposer] = useState(false);

  const [newCategory, setNewCategory] = useState('Clinical Case Study');
  const [newTitle, setNewTitle] = useState('');
  const [newBody, setNewBody] = useState('');
  const [isPinned, setIsPinned] = useState(false);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const loadPosts = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ posts: ForumPost[] }>('/api/forum/posts');
      setPosts(res.posts);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadPosts();
  }, []);

  const handleCreatePost = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/forum/posts', {
        method: 'POST',
        body: JSON.stringify({
          category: newCategory,
          title: newTitle,
          body: newBody,
          isPinned: user.role === 'admin' ? isPinned : false,
        }),
      });
      setNewTitle('');
      setNewBody('');
      setIsPinned(false);
      setShowComposer(false);
      await loadPosts();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleReply = async (postId: string) => {
    const body = (replyDrafts[postId] || '').trim();
    if (!body) return;
    try {
      await apiRequest(`/api/forum/posts/${postId}/replies`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      });
      setReplyDrafts((prev) => ({ ...prev, [postId]: '' }));
      await loadPosts();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleDelete = async (postId: string) => {
    try {
      await apiRequest(`/api/forum/posts/${postId}`, { method: 'DELETE' });
      await loadPosts();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const filtered = activeCategory === 'All Discussions' ? posts : posts.filter((p) => p.category === activeCategory);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">{t.forumTitle}</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">{t.forumSubtitle}</p>
        </div>

        <button
          type="button"
          onClick={() => setShowComposer((s) => !s)}
          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg bg-[#081C54] dark:bg-teal-600 px-4 py-2.5 min-h-[44px] text-sm font-semibold text-white hover:opacity-95 transition whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4 shrink-0" />
          <span>{t.newDiscussion}</span>
        </button>
      </div>

      {/* Category Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1.5 nuera-glass-subtle rounded-xl border">
        {CATEGORIES.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setActiveCategory(cat)}
            className={`px-2.5 sm:px-3 py-2 min-h-[38px] text-xs font-semibold rounded-lg transition whitespace-nowrap shrink-0 cursor-pointer ${
              activeCategory === cat
                ? 'bg-white/95 dark:bg-slate-800/95 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {translateCategory(cat)}
          </button>
        ))}
      </div>

      {error && (
        <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {showComposer && (
        <form onSubmit={handleCreatePost} className="rounded-2xl border nuera-glass p-4 sm:p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {t.discussionTopic}
              </label>
              <select
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-sm text-slate-900 dark:text-white"
              >
                {CATEGORIES.slice(1).map((c) => (
                  <option key={c} value={c}>
                    {translateCategory(c)}
                  </option>
                ))}
              </select>
            </div>
            {user.role === 'admin' && (
              <label className="flex items-center gap-2 sm:pt-5 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isPinned}
                  onChange={(e) => setIsPinned(e.target.checked)}
                  className="accent-teal-600"
                />
                <span>{t.pinFacultyThread}</span>
              </label>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {t.threadTitle}
            </label>
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder={t.threadTitlePlaceholder}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 min-h-[44px] text-base sm:text-sm text-slate-900 dark:text-white"
              required
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
              {t.clinicalContextLabel}
            </label>
            <textarea
              rows={4}
              value={newBody}
              onChange={(e) => setNewBody(e.target.value)}
              placeholder={t.clinicalContextPlaceholder}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3.5 py-2.5 text-base sm:text-sm text-slate-900 dark:text-white"
              required
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowComposer(false)}
              className="px-4 py-2 min-h-[40px] rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              {t.cancelBtn}
            </button>
            <button
              type="submit"
              className="px-4 py-2 min-h-[40px] rounded-lg bg-[#081C54] dark:bg-teal-600 text-xs font-semibold text-white hover:opacity-95 cursor-pointer"
            >
              {t.publishDiscussion}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="py-12 text-center text-sm text-slate-500">{t.loadingDiscussions}</div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border nuera-glass p-8 sm:p-10 text-center space-y-2">
          <MessageSquare className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-900 dark:text-white">{t.noDiscussionsTitle}</p>
          <p className="text-xs text-slate-500">{t.noDiscussionsDesc}</p>
        </div>
      ) : (
        <div className="space-y-4">
          {filtered.map((post) => (
            <article key={post.id} className="rounded-2xl border nuera-glass p-4 sm:p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    {post.isPinned && (
                      <span className="inline-flex items-center gap-1 font-semibold text-teal-700 dark:text-teal-400">
                        <Pin className="w-3 h-3 shrink-0" />
                        <span>{t.facultyPinned}</span>
                        <span aria-hidden="true">·</span>
                      </span>
                    )}
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      {translateCategory(post.category)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{post.authorName}</span>
                    <span aria-hidden="true">·</span>
                    <span>{post.authorCredential}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatDate(post.createdAt)}</span>
                  </div>
                  <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white break-words">
                    {post.title}
                  </h3>
                </div>

                {(user.role === 'admin' || post.authorId === user.id) && (
                  <button
                    type="button"
                    onClick={() => handleDelete(post.id)}
                    className="p-2 text-slate-400 hover:text-rose-600 transition shrink-0 cursor-pointer"
                    aria-label={t.deleteDiscussionAria}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>

              <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line break-words">
                {post.body}
              </p>

              {/* Replies */}
              <div className="pt-3 border-t border-slate-200/70 dark:border-slate-800/70 space-y-3">
                {post.replies.map((rep) => (
                  <div key={rep.id} className="rounded-xl border nuera-glass-subtle px-3.5 sm:px-4 py-3 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">{rep.authorName}</span>
                      <span aria-hidden="true">·</span>
                      <span>{rep.authorCredential}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDate(rep.createdAt)}</span>
                    </div>
                    <p className="text-sm text-slate-700 dark:text-slate-300 break-words">{rep.body}</p>
                  </div>
                ))}

                <div className="flex items-center gap-2 pt-1 min-w-0">
                  <input
                    type="text"
                    value={replyDrafts[post.id] || ''}
                    onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [post.id]: e.target.value }))}
                    onKeyDown={(e) => e.key === 'Enter' && handleReply(post.id)}
                    placeholder={t.replyPlaceholder}
                    className="flex-1 min-w-0 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 px-3 sm:px-3.5 py-2 min-h-[42px] text-base sm:text-sm text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => handleReply(post.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#081C54] dark:bg-teal-600 px-3 sm:px-3.5 py-2 min-h-[42px] text-xs font-semibold text-white hover:opacity-95 shrink-0 cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5 shrink-0 rtl:rotate-180" />
                    <span>{t.replyBtn}</span>
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
};
