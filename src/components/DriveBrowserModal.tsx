import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, FileText, Film, FolderOpen, RefreshCw, Search, Upload, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  DriveAuthExpiredError,
  disconnectGoogleDrive,
  getDriveAccessToken,
  googleDriveSignIn,
  listDriveFiles,
  uploadFileToDrive,
} from '../lib/driveAuth';
import { useLanguage } from '../lib/i18n';
import type { DriveFileItem } from '../types';

interface DriveBrowserModalProps {
  isOpen: boolean;
  onClose: () => void;
  filterKind: 'video' | 'material';
  onSelectFile: (file: DriveFileItem, localPreviewUrl?: string) => void;
}

function formatBytes(sizeStr?: string): string {
  const bytes = Number(sizeStr);
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const DriveBrowserModal: React.FC<DriveBrowserModalProps> = ({
  isOpen,
  onClose,
  filterKind,
  onSelectFile,
}) => {
  const { t, isRtl } = useLanguage();
  const [driveConnected, setDriveConnected] = useState(Boolean(getDriveAccessToken()));
  const [files, setFiles] = useState<DriveFileItem[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [previewFile, setPreviewFile] = useState<DriveFileItem | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadFiles = async (q = '') => {
    setLoading(true);
    setError(null);
    try {
      const list = await listDriveFiles(q, filterKind);
      setFiles(list);
    } catch (err: any) {
      if (err instanceof DriveAuthExpiredError) {
        setDriveConnected(false);
      }
      setError(err.message || t.errLoadDrive);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setPreviewFile(null);
    const token = getDriveAccessToken();
    setDriveConnected(Boolean(token));
    if (token) {
      loadFiles(search);
    }
  }, [isOpen, filterKind]);

  if (!isOpen || typeof document === 'undefined') return null;

  const handleGoogleConnect = async () => {
    setError(null);
    setLoading(true);
    try {
      const { accessToken } = await googleDriveSignIn();
      await apiRequest('/api/admin/drive-token', {
        method: 'POST',
        body: JSON.stringify({ accessToken }),
      });
      setDriveConnected(true);
      await loadFiles(search);
    } catch (err: any) {
      setError(err.message || t.errDriveCancel);
    } finally {
      setLoading(false);
    }
  };

  const handleDisconnect = async () => {
    await disconnectGoogleDrive();
    await apiRequest('/api/admin/drive-token', { method: 'DELETE' }).catch(() => {});
    setDriveConnected(false);
    setFiles([]);
    setPreviewFile(null);
    setError(null);
  };

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const localPreviewUrl =
      filterKind === 'video' || file.type.startsWith('video/') ? URL.createObjectURL(file) : undefined;
    setUploading(true);
    setUploadProgress(0);
    setError(null);
    try {
      const created = await uploadFileToDrive(file, (pct) => setUploadProgress(pct));
      setFiles((prev) => [created, ...prev]);
      onSelectFile(created, localPreviewUrl);
      onClose();
    } catch (err: any) {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
      if (err instanceof DriveAuthExpiredError) {
        setDriveConnected(false);
      }
      setError(err.message || t.errUploadDrive);
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  };

  const filtered = files.filter((f) => {
    if (filterKind === 'video') {
      return f.mimeType.startsWith('video/') || /\.(mp4|webm|mov|m4v|mkv|avi)$/i.test(f.name);
    }
    return !f.mimeType.startsWith('application/vnd.google-apps.folder');
  });

  return createPortal(
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-3 sm:p-4"
    >
      <div className="w-full max-w-2xl rounded-2xl border nuera-glass shadow-2xl overflow-hidden flex flex-col max-h-[calc(100dvh-1.5rem)]">
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-200/70 dark:border-slate-800/70">
          <div className="flex items-center gap-2.5 min-w-0">
            <FolderOpen className="w-5 h-5 text-teal-600 dark:text-teal-400 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">
                {filterKind === 'video' ? t.driveAttachVideo : t.driveAttachMaterial}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{t.driveModalSubtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex items-center justify-center min-h-[40px] min-w-[40px] p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 shrink-0 cursor-pointer"
            aria-label={t.closeDrivePickerAria}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 sm:p-6 overflow-y-auto space-y-4 flex-1">
          {error && (
            <div className="rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 px-3 py-2 text-xs text-rose-700 dark:text-rose-300 break-words">
              {error}
            </div>
          )}

          {!driveConnected ? (
            <div className="rounded-xl border nuera-glass-subtle p-6 sm:p-8 text-center space-y-4">
              <p className="text-sm text-slate-700 dark:text-slate-200 max-w-md mx-auto">{t.driveConnectPrompt}</p>

              <button
                type="button"
                onClick={handleGoogleConnect}
                disabled={loading}
                className="inline-flex items-center justify-center gap-3 rounded-lg border border-slate-300 bg-white px-5 py-2.5 min-h-[44px] text-sm font-semibold text-slate-800 shadow-sm hover:bg-slate-50 transition cursor-pointer"
              >
                <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true" className="shrink-0">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
                <span>{loading ? t.connectingDrive : t.signInWithGoogle}</span>
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-0 basis-full sm:basis-auto">
                  <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && loadFiles(search)}
                    placeholder={filterKind === 'video' ? t.searchVideoPlaceholder : t.searchFilesPlaceholder}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 ps-9 pe-3 py-2 min-h-[42px] text-base sm:text-sm text-slate-900 dark:text-white"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => loadFiles(search)}
                  className="inline-flex items-center gap-1.5 rounded-lg border nuera-glass-subtle px-3 py-2 min-h-[42px] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-slate-800/80 shrink-0 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                  <span>{t.searchBtn}</span>
                </button>
                <label className="inline-flex items-center gap-1.5 rounded-lg bg-[#081C54] dark:bg-teal-600 px-3.5 py-2 min-h-[42px] text-xs font-semibold text-white hover:opacity-95 shrink-0 cursor-pointer">
                  <Upload className="w-3.5 h-3.5 shrink-0" />
                  <span>{uploading ? t.uploadingPct(uploadProgress) : t.uploadToDrive}</span>
                  <input
                    type="file"
                    accept={
                      filterKind === 'video'
                        ? 'video/*,.mp4,.mov,.webm,.m4v,.mkv,.avi'
                        : '.pdf,.doc,.docx,.ppt,.pptx,.txt,application/pdf'
                    }
                    onChange={handleUpload}
                    disabled={uploading}
                    className="hidden"
                  />
                </label>
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="text-xs font-medium text-rose-600 dark:text-rose-400 hover:underline px-2 py-2 shrink-0 cursor-pointer"
                >
                  {t.disconnectDrive}
                </button>
              </div>

              {uploading && (
                <div className="space-y-1.5 rounded-xl border nuera-glass-subtle p-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-700 dark:text-slate-200">
                    <span>{t.uploadingProgressTitle}</span>
                    <span className="font-mono-num">{uploadProgress}%</span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                    <div
                      className="h-full bg-teal-600 transition-all duration-150"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                </div>
              )}

              {previewFile && (
                <div className="rounded-xl border border-teal-300/80 dark:border-teal-700/80 bg-slate-950 overflow-hidden">
                  <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 bg-slate-900 border-b border-slate-800">
                    <p className="text-xs font-semibold text-white truncate">{previewFile.name}</p>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectFile(previewFile);
                          onClose();
                        }}
                        className="rounded-lg bg-teal-600 px-3 py-1.5 min-h-[32px] text-xs font-semibold text-white hover:bg-teal-500 cursor-pointer"
                      >
                        {t.useThisVideoBtn}
                      </button>
                      <button
                        type="button"
                        onClick={() => setPreviewFile(null)}
                        className="rounded-lg border border-slate-700 px-2.5 py-1.5 min-h-[32px] text-xs font-semibold text-slate-300 hover:text-white cursor-pointer"
                      >
                        {t.closePreviewBtn}
                      </button>
                    </div>
                  </div>
                  <div className="relative w-full aspect-video bg-slate-950 overflow-hidden">
                    <iframe
                      src={`https://drive.google.com/file/d/${encodeURIComponent(previewFile.id)}/preview`}
                      title={previewFile.name}
                      style={{ width: '100%', height: '100%', maxWidth: '100%', minWidth: 0 }}
                      className="absolute inset-0 w-full h-full border-0 block"
                      allow="autoplay; encrypted-media"
                    />
                  </div>
                </div>
              )}

              <div className="rounded-lg bg-teal-50/70 dark:bg-teal-950/30 border border-teal-200/80 dark:border-teal-800/70 px-3 py-2 text-[11px] text-teal-900 dark:text-teal-200">
                {t.driveSharingTip}
              </div>

              {loading ? (
                <div className="py-10 text-center text-sm text-slate-500">{t.loadingDriveFiles}</div>
              ) : filtered.length === 0 ? (
                <div className="py-10 text-center text-sm text-slate-500">{t.noDriveFiles}</div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  {filtered.map((f) => {
                    const sizeText = formatBytes(f.size);
                    const isVideo = f.mimeType.startsWith('video/') || /\.(mp4|webm|mov|m4v|mkv|avi)$/i.test(f.name);
                    return (
                      <div
                        key={f.id}
                        className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/60"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {isVideo ? (
                            <Film className="w-4 h-4 text-teal-600 shrink-0" />
                          ) : (
                            <FileText className="w-4 h-4 text-indigo-600 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-slate-900 dark:text-white truncate">{f.name}</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              {f.mimeType}
                              {sizeText ? ` · ${sizeText}` : ''}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {isVideo && (
                            <button
                              type="button"
                              onClick={() => setPreviewFile(f)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 min-h-[36px] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5 shrink-0" />
                              <span>{t.previewFileBtn}</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              onSelectFile(f);
                              onClose();
                            }}
                            className="rounded-lg bg-teal-600 px-3 py-1.5 min-h-[36px] text-xs font-semibold text-white hover:bg-teal-500 shrink-0 cursor-pointer"
                          >
                            {t.selectBtn}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
