import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  KeyRound,
  Lock,
  Mail,
  MessageCircle,
  Phone,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Unlock,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  DriveAuthExpiredError,
  getDriveAccessToken,
  googleDriveSignIn,
  grantDriveAccessToUsers,
  revokeDriveAccessFromUsers,
} from '../lib/driveAuth';
import { useLanguage } from '../lib/i18n';
import type {
  AdminPermissions,
  AuthUser,
  Course,
  StudentAccount,
  StudentPageKey,
} from '../types';

export interface CombinedUserItem {
  kind: 'student' | 'admin';
  id: string;
  fullName: string;
  phone?: string;
  username?: string;
  email: string | null;
  credentialTier: string;
  status: 'active' | 'suspended';
  createdAt: string;
  assignedPassword?: string | null;
  passwordUpdatedAt?: string | null;
  unlockedModuleIds?: string[];
  lockedPages?: StudentPageKey[];
  isOwner?: boolean;
  permissions?: AdminPermissions;
}

interface UsersPagination {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

interface UsersCounts {
  totalStudents: number;
  activeStudents: number;
  suspendedStudents: number;
  missingGmail: number;
  totalAdmins: number;
}

interface AdminUsersPanelProps {
  user: AuthUser;
  courses: Course[];
  onStatus: (msg: string | null) => void;
  onError: (msg: string | null) => void;
  onConfirm: (label: string, onConfirm: () => Promise<void>) => void;
  onDriveConnectedChange: (connected: boolean) => void;
  onOverviewRefresh: () => void;
}

const CREDENTIAL_TIERS = [
  'Clinical Dietitian (RD)',
  'Sports Nutrition Specialist',
  'Registered Nutritionist',
  'Dietetic Intern / Fellow',
];

const DEFAULT_ADMIN_PERMISSIONS: AdminPermissions = {
  manageCourses: true,
  manageStudents: true,
  manageAnnouncements: false,
  manageForum: false,
  viewChat: true,
};

const STUDENT_PAGES: StudentPageKey[] = ['courses', 'certifications', 'forum', 'profile'];

function generateStrongPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%';
  const arr = new Uint8Array(12);
  window.crypto.getRandomValues(arr);
  return Array.from(arr, (b) => chars[b % chars.length]).join('');
}

export const AdminUsersPanel: React.FC<AdminUsersPanelProps> = ({
  user,
  courses,
  onStatus,
  onError,
  onConfirm,
  onDriveConnectedChange,
  onOverviewRefresh,
}) => {
  const { t, translateTier, translateStatus, formatDate } = useLanguage();
  const isOwner = Boolean(user.isOwner);
  const canManageStudents = isOwner || Boolean(user.permissions?.manageStudents);

  // Server-side paginated state (strictly 10 users per page)
  const [items, setItems] = useState<CombinedUserItem[]>([]);
  const [pagination, setPagination] = useState<UsersPagination>({
    page: 1,
    pageSize: 10,
    total: 0,
    totalPages: 1,
  });
  const [counts, setCounts] = useState<UsersCounts>({
    totalStudents: 0,
    activeStudents: 0,
    suspendedStudents: 0,
    missingGmail: 0,
    totalAdmins: 0,
  });
  const [loading, setLoading] = useState(true);

  // Server-side filters
  const [page, setPage] = useState(1);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | 'student' | 'admin'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');
  const [gmailFilter, setGmailFilter] = useState<'all' | 'missing' | 'linked'>('all');

  // Selection state
  const [selectedKey, setSelectedKey] = useState<string>(''); // `${kind}:${id}`

  // Student provisioning form
  const [showRegisterStudent, setShowRegisterStudent] = useState(false);
  const [stuName, setStuName] = useState('');
  const [stuPhone, setStuPhone] = useState('');
  const [stuEmail, setStuEmail] = useState('');
  const [stuTier, setStuTier] = useState(CREDENTIAL_TIERS[0]);
  const [newCredentials, setNewCredentials] = useState<{
    fullName: string;
    phone: string;
    email?: string | null;
    generatedPassword: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedStudentPassId, setCopiedStudentPassId] = useState<string | null>(null);

  // Student detail edit states
  const [editStudentEmail, setEditStudentEmail] = useState('');
  const [savingStudentEmail, setSavingStudentEmail] = useState(false);
  const [syncingDriveAcl, setSyncingDriveAcl] = useState(false);
  const [savingPageLocks, setSavingPageLocks] = useState<string | null>(null);

  // Owner-only Admin creation form
  const [showCreateAdmin, setShowCreateAdmin] = useState(false);
  const [admName, setAdmName] = useState('');
  const [admUsername, setAdmUsername] = useState('');
  const [admEmail, setAdmEmail] = useState('');
  const [admPassword, setAdmPassword] = useState('');
  const [admShowPassword, setAdmShowPassword] = useState(false);
  const [admPerms, setAdmPerms] = useState<AdminPermissions>(DEFAULT_ADMIN_PERMISSIONS);
  const [creatingAdmin, setCreatingAdmin] = useState(false);

  // Delegated Admin detail editing
  const [editAdminPerms, setEditAdminPerms] = useState<AdminPermissions>(DEFAULT_ADMIN_PERMISSIONS);
  const [savingAdminPerms, setSavingAdminPerms] = useState(false);
  const [resetAdminPassValue, setResetAdminPassValue] = useState('');
  const [resettingAdminPass, setResettingAdminPass] = useState(false);

  // Debounce search so server-side query runs efficiently
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const fetchUsers = useCallback(
    async (targetPage = page) => {
      setLoading(true);
      try {
        const params = new URLSearchParams({
          page: String(targetPage),
          pageSize: '10',
          roleFilter,
          statusFilter,
          gmailFilter,
        });
        if (debouncedSearch) params.set('search', debouncedSearch);

        const res = await apiRequest<{
          items: CombinedUserItem[];
          pagination: UsersPagination;
          counts: UsersCounts;
        }>(`/api/admin/users?${params.toString()}`);

        setItems(res.items);
        setPagination(res.pagination);
        setCounts(res.counts);
        if (res.pagination.page !== page) {
          setPage(res.pagination.page);
        }
        setSelectedKey((prev) => {
          if (prev && res.items.some((u) => `${u.kind}:${u.id}` === prev)) {
            return prev;
          }
          return res.items[0] ? `${res.items[0].kind}:${res.items[0].id}` : '';
        });
      } catch (err: any) {
        onError(err?.message || 'Unable to load users.');
      } finally {
        setLoading(false);
      }
    },
    [page, roleFilter, statusFilter, gmailFilter, debouncedSearch, onError]
  );

  useEffect(() => {
    void fetchUsers(page);
  }, [fetchUsers, page]);

  const selectedUser = useMemo(() => {
    return items.find((u) => `${u.kind}:${u.id}` === selectedKey) || items[0] || null;
  }, [items, selectedKey]);

  const totalCurriculumModules = useMemo(
    () => courses.reduce((sum, c) => sum + c.modules.length, 0),
    [courses]
  );

  useEffect(() => {
    if (selectedUser?.kind === 'student') {
      setEditStudentEmail(selectedUser.email || '');
    } else if (selectedUser?.kind === 'admin') {
      setEditAdminPerms({
        manageCourses: Boolean(selectedUser.permissions?.manageCourses),
        manageStudents: Boolean(selectedUser.permissions?.manageStudents),
        manageAnnouncements: Boolean(selectedUser.permissions?.manageAnnouncements),
        manageForum: Boolean(selectedUser.permissions?.manageForum),
        viewChat: true,
      });
      setResetAdminPassValue('');
    }
  }, [selectedUser?.kind, selectedUser?.id, selectedUser?.email]);

  const getDriveFilesForModules = (moduleIds: string[]): string[] => {
    const set = new Set(moduleIds);
    const ids: string[] = [];
    for (const c of courses) {
      for (const m of c.modules) {
        if (!set.has(m.id)) continue;
        if (m.driveVideoId) ids.push(m.driveVideoId);
        if (m.driveMaterialId) ids.push(m.driveMaterialId);
      }
    }
    return Array.from(new Set(ids));
  };

  const getPageLabel = (key: StudentPageKey): string => {
    switch (key) {
      case 'courses':
        return t.pageCoursesLabel;
      case 'certifications':
        return t.pageCertificationsLabel;
      case 'forum':
        return t.pageForumLabel;
      case 'profile':
        return t.pageProfileLabel;
    }
  };

  const copyCredentials = async () => {
    if (!newCredentials) return;
    const text = `NuEra Portal Login\nUsername (Phone): ${newCredentials.phone}${
      newCredentials.email ? `\nLinked Gmail: ${newCredentials.email}` : ''
    }\nPassword: ${newCredentials.generatedPassword}`;
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(true);
    window.setTimeout(() => setCopiedKey(false), 2000);
  };

  const copyStudentPassword = async (studentId: string, password: string) => {
    await navigator.clipboard.writeText(password).catch(() => {});
    setCopiedStudentPassId(studentId);
    window.setTimeout(() => setCopiedStudentPassId(null), 2000);
  };

  const handleCreateStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    onError(null);
    const trimmedEmail = stuEmail.trim().toLowerCase();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      onError(t.msgGmailRequiredAlert);
      return;
    }
    try {
      const res = await apiRequest<{
        student: StudentAccount;
        generatedPassword: string;
      }>('/api/admin/students', {
        method: 'POST',
        body: JSON.stringify({
          fullName: stuName,
          phone: stuPhone,
          email: trimmedEmail,
          credentialTier: stuTier,
        }),
      });
      setNewCredentials({
        fullName: res.student.fullName,
        phone: res.student.phone,
        email: res.student.email,
        generatedPassword: res.generatedPassword,
      });
      setStuName('');
      setStuPhone('');
      setStuEmail('');
      setShowRegisterStudent(false);
      setPage(1);
      await fetchUsers(1);
      setSelectedKey(`student:${res.student.id}`);
      onOverviewRefresh();
    } catch (err: any) {
      onError(err?.message || 'Unable to create student account.');
    }
  };

  const handleCreateAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    onError(null);
    setCreatingAdmin(true);
    try {
      const res = await apiRequest<{ admin: { id: string } }>('/api/admin/admins', {
        method: 'POST',
        body: JSON.stringify({
          fullName: admName.trim(),
          username: admUsername.trim() || undefined,
          email: admEmail.trim().toLowerCase(),
          password: admPassword,
          permissions: { ...admPerms, viewChat: true },
        }),
      });
      setAdmName('');
      setAdmUsername('');
      setAdmEmail('');
      setAdmPassword('');
      setAdmPerms(DEFAULT_ADMIN_PERMISSIONS);
      setShowCreateAdmin(false);
      onStatus(t.adminCreatedMsg);
      setPage(1);
      await fetchUsers(1);
      if (res.admin?.id) setSelectedKey(`admin:${res.admin.id}`);
    } catch (err: any) {
      onError(err?.message || 'Unable to create Admin account.');
    } finally {
      setCreatingAdmin(false);
    }
  };

  const handleSaveAdminPermissions = async () => {
    if (!isOwner || selectedUser?.kind !== 'admin') return;
    setSavingAdminPerms(true);
    onError(null);
    try {
      await apiRequest(`/api/admin/admins/${selectedUser.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          permissions: { ...editAdminPerms, viewChat: true },
        }),
      });
      onStatus(t.permissionsSavedMsg);
      await fetchUsers(page);
    } catch (err: any) {
      onError(err?.message || 'Unable to update permissions.');
    } finally {
      setSavingAdminPerms(false);
    }
  };

  const handleResetAdminPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner || selectedUser?.kind !== 'admin' || resetAdminPassValue.length < 8) return;
    setResettingAdminPass(true);
    onError(null);
    try {
      await apiRequest(`/api/admin/admins/${selectedUser.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword: resetAdminPassValue }),
      });
      onStatus(t.adminPassResetMsg(selectedUser.fullName));
      setResetAdminPassValue('');
    } catch (err: any) {
      onError(err?.message || 'Unable to reset Admin password.');
    } finally {
      setResettingAdminPass(false);
    }
  };

  const handleToggleStudentPageLock = async (student: CombinedUserItem, pageKey: StudentPageKey) => {
    if (!canManageStudents) return;
    const current = student.lockedPages || [];
    const isLocked = current.includes(pageKey);
    const nextLocked = isLocked ? current.filter((p) => p !== pageKey) : [...current, pageKey];
    setSavingPageLocks(pageKey);
    onError(null);
    try {
      await apiRequest(`/api/admin/students/${student.id}/pages`, {
        method: 'PATCH',
        body: JSON.stringify({ lockedPages: nextLocked }),
      });
      setItems((prev) =>
        prev.map((u) =>
          u.kind === 'student' && u.id === student.id ? { ...u, lockedPages: nextLocked } : u
        )
      );
      onStatus(t.pageLockedUpdatedMsg);
    } catch (err: any) {
      onError(err?.message || 'Unable to update page lock.');
    } finally {
      setSavingPageLocks(null);
    }
  };

  const runUnlockAndDriveSync = async (
    student: CombinedUserItem,
    moduleIds: string[],
    unlock: boolean,
    fileIds: string[]
  ) => {
    await apiRequest('/api/admin/unlocks', {
      method: 'POST',
      body: JSON.stringify({ studentId: student.id, moduleIds, unlock }),
    });
    await fetchUsers(page);

    const studentEmail = student.email?.trim().toLowerCase() || '';
    if (!studentEmail || fileIds.length === 0) return;

    if (!getDriveAccessToken()) {
      onStatus(
        unlock ? t.msgUnlockedConnectDrive(studentEmail) : t.msgLockedDriveReminder(studentEmail)
      );
      return;
    }

    try {
      const syncRes = unlock
        ? await grantDriveAccessToUsers(fileIds, [studentEmail])
        : await revokeDriveAccessFromUsers(fileIds, [studentEmail]);

      const notes: string[] = [];
      if (unlock && syncRes.granted > 0) notes.push(t.msgDriveGranted(studentEmail, syncRes.granted));
      else if (!unlock && syncRes.revoked > 0) notes.push(t.msgDriveRevoked(studentEmail, syncRes.revoked));
      if (syncRes.skippedExternal.length > 0) {
        notes.push(t.msgDriveExternalNote(studentEmail, syncRes.skippedExternal.length));
      }
      if (syncRes.warnings.length > 0) notes.push(syncRes.warnings[0]);
      if (notes.length > 0) onStatus(notes.join(' '));
    } catch (err: any) {
      if (err instanceof DriveAuthExpiredError) {
        onDriveConnectedChange(false);
        onStatus(
          unlock ? t.msgUnlockedConnectDrive(studentEmail) : t.msgLockedDriveReminder(studentEmail)
        );
      } else {
        onError(err?.message || 'Drive sync warning.');
      }
    }
  };

  const handleToggleModuleUnlock = async (student: CombinedUserItem, moduleIds: string[], unlock: boolean) => {
    if (!canManageStudents) return;
    onError(null);
    const fileIds = getDriveFilesForModules(moduleIds);
    const studentEmail = student.email?.trim().toLowerCase() || '';

    if (!unlock && studentEmail && fileIds.length > 0 && getDriveAccessToken()) {
      onConfirm(
        t.confirmLockAndRevokeDrive(student.fullName || studentEmail, studentEmail, moduleIds.length),
        async () => {
          await runUnlockAndDriveSync(student, moduleIds, false, fileIds);
        }
      );
      return;
    }

    try {
      await runUnlockAndDriveSync(student, moduleIds, unlock, fileIds);
    } catch (err: any) {
      onError(err?.message || 'Unable to update module unlock.');
    }
  };

  const handleSyncSelectedStudentDrive = async (student: CombinedUserItem) => {
    onError(null);
    const studentEmail = student.email?.trim().toLowerCase() || '';
    if (!studentEmail) {
      onError(t.msgGmailRequiredAlert);
      return;
    }
    const unlockedFileIds = getDriveFilesForModules(student.unlockedModuleIds || []);
    if (unlockedFileIds.length === 0) {
      onStatus(t.msgNoDriveFilesUnlocked);
      return;
    }

    setSyncingDriveAcl(true);
    try {
      if (!getDriveAccessToken()) {
        const { accessToken } = await googleDriveSignIn();
        await apiRequest('/api/admin/drive-token', {
          method: 'POST',
          body: JSON.stringify({ accessToken }),
        });
        onDriveConnectedChange(true);
      }
      const syncRes = await grantDriveAccessToUsers(unlockedFileIds, [studentEmail]);
      const notes = [t.msgDriveSyncDone(studentEmail, syncRes.granted)];
      if (syncRes.skippedExternal.length > 0) {
        notes.push(t.msgDriveExternalNote(studentEmail, syncRes.skippedExternal.length));
      }
      if (syncRes.warnings.length > 0) notes.push(syncRes.warnings[0]);
      onStatus(notes.join(' '));
    } catch (err: any) {
      if (err instanceof DriveAuthExpiredError) onDriveConnectedChange(false);
      onError(err?.message || t.msgDriveFailed);
    } finally {
      setSyncingDriveAcl(false);
    }
  };

  const handleResetStudentCreds = async (studentId: string) => {
    if (!canManageStudents) return;
    onError(null);
    try {
      const res = await apiRequest<{ fullName: string; phone: string; generatedPassword: string }>(
        `/api/admin/students/${studentId}/reset-credentials`,
        { method: 'POST' }
      );
      setNewCredentials({
        fullName: res.fullName,
        phone: res.phone,
        generatedPassword: res.generatedPassword,
      });
      await fetchUsers(page);
      onStatus(t.msgPassRotated(res.fullName));
    } catch (err: any) {
      onError(err?.message || 'Unable to rotate password.');
    }
  };

  const handleSaveStudentEmail = async (e: React.FormEvent, student: CombinedUserItem) => {
    e.preventDefault();
    if (!canManageStudents) return;
    onError(null);
    const nextEmail = editStudentEmail.trim().toLowerCase();
    if (!nextEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
      onError(t.msgGmailRequiredAlert);
      return;
    }
    const prevEmail = student.email?.trim().toLowerCase() || '';
    const unlockedFiles = getDriveFilesForModules(student.unlockedModuleIds || []);

    setSavingStudentEmail(true);
    try {
      await apiRequest(`/api/admin/students/${student.id}/email`, {
        method: 'PATCH',
        body: JSON.stringify({ email: nextEmail }),
      });
      await fetchUsers(page);
      onStatus(t.msgGmailUpdated);

      if (unlockedFiles.length > 0 && getDriveAccessToken()) {
        try {
          const grantRes = await grantDriveAccessToUsers(unlockedFiles, [nextEmail]);
          if (grantRes.granted > 0) {
            onStatus(`${t.msgGmailUpdated} ${t.msgDriveGranted(nextEmail, grantRes.granted)}`);
          }
          if (prevEmail && prevEmail !== nextEmail) {
            onConfirm(t.confirmRevokeOldGmailDrive(prevEmail), async () => {
              const revRes = await revokeDriveAccessFromUsers(unlockedFiles, [prevEmail]);
              if (revRes.revoked > 0) onStatus(t.msgDriveRevoked(prevEmail, revRes.revoked));
            });
          }
        } catch (err: any) {
          if (err instanceof DriveAuthExpiredError) onDriveConnectedChange(false);
        }
      }
    } catch (err: any) {
      onError(err?.message || 'Unable to update Gmail.');
    } finally {
      setSavingStudentEmail(false);
    }
  };

  const rangeStart = pagination.total === 0 ? 0 : (pagination.page - 1) * pagination.pageSize + 1;
  const rangeEnd = Math.min(pagination.total, pagination.page * pagination.pageSize);

  return (
    <div className="space-y-6">
      {/* Summary Header & Action Toggles */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 flex-1">
          <div className="rounded-xl border nuera-glass px-3.5 py-2.5">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{t.totalRegisteredLabel}</p>
            <p className="font-mono-num text-lg font-bold text-slate-900 dark:text-white">{counts.totalStudents}</p>
          </div>
          <div className="rounded-xl border nuera-glass px-3.5 py-2.5">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{t.activeStudentsLabel}</p>
            <p className="font-mono-num text-lg font-bold text-emerald-700 dark:text-emerald-400">{counts.activeStudents}</p>
          </div>
          <div className="rounded-xl border nuera-glass px-3.5 py-2.5">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{t.suspendedStudentsLabel}</p>
            <p className="font-mono-num text-lg font-bold text-rose-700 dark:text-rose-400">{counts.suspendedStudents}</p>
          </div>
          <div className="rounded-xl border nuera-glass px-3.5 py-2.5">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{t.missingGmailCountLabel}</p>
            <p className="font-mono-num text-lg font-bold text-amber-700 dark:text-amber-400">{counts.missingGmail}</p>
          </div>
          <div className="rounded-xl border nuera-glass px-3.5 py-2.5 col-span-2 sm:col-span-1">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{t.adminsCountLabel}</p>
            <p className="font-mono-num text-lg font-bold text-indigo-700 dark:text-indigo-400">{counts.totalAdmins}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isOwner && (
            <button
              type="button"
              onClick={() => {
                setShowCreateAdmin((v) => !v);
                setShowRegisterStudent(false);
              }}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-indigo-300 dark:border-indigo-700 bg-indigo-50/90 dark:bg-indigo-950/50 px-4 py-2.5 min-h-[42px] text-xs font-semibold text-indigo-800 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/50 whitespace-nowrap cursor-pointer"
            >
              {showCreateAdmin ? <X className="w-4 h-4 shrink-0" /> : <ShieldCheck className="w-4 h-4 shrink-0" />}
              <span>{showCreateAdmin ? t.cancelBtn : t.createAdminToggleBtn}</span>
            </button>
          )}
          {canManageStudents && (
            <button
              type="button"
              onClick={() => {
                setShowRegisterStudent((v) => !v);
                setShowCreateAdmin(false);
              }}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#081C54] dark:bg-teal-600 px-4 py-2.5 min-h-[42px] text-xs font-semibold text-white hover:opacity-95 whitespace-nowrap cursor-pointer"
            >
              {showRegisterStudent ? <X className="w-4 h-4 shrink-0" /> : <UserPlus className="w-4 h-4 shrink-0" />}
              <span>{showRegisterStudent ? t.hideRegisterFormBtn : t.registerStudentToggleBtn}</span>
            </button>
          )}
        </div>
      </div>

      {!isOwner && (
        <div className="rounded-xl border border-indigo-200/80 dark:border-indigo-900/70 bg-indigo-50/60 dark:bg-indigo-950/30 px-4 py-2.5 flex items-center gap-2 text-xs text-indigo-800 dark:text-indigo-300">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>{t.adminOwnerOnlyNotice}</span>
        </div>
      )}

      {/* Owner-Only: Create Delegated Admin Form */}
      {isOwner && showCreateAdmin && (
        <form onSubmit={handleCreateAdmin} className="rounded-2xl border border-indigo-300/70 dark:border-indigo-800 nuera-glass p-4 sm:p-6 space-y-4">
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="w-5 h-5 text-indigo-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">{t.createAdminTitle}</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.createAdminDesc}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {t.fullNameLabel}
              </label>
              <input
                type="text"
                required
                minLength={2}
                value={admName}
                onChange={(e) => setAdmName(e.target.value)}
                placeholder="Dr. Sara Mansour"
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-sm text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {t.adminUsernameCreateLabel}
              </label>
              <input
                type="text"
                dir="ltr"
                value={admUsername}
                onChange={(e) => setAdmUsername(e.target.value)}
                placeholder={t.adminUsernameCreatePlaceholder}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-sm text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {t.adminEmailCreateLabel}
              </label>
              <input
                type="email"
                dir="ltr"
                required
                value={admEmail}
                onChange={(e) => setAdmEmail(e.target.value)}
                placeholder={t.adminEmailCreatePlaceholder}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-sm text-slate-900 dark:text-white"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {t.adminPasswordCreateLabel}
              </label>
              <div className="relative">
                <input
                  type={admShowPassword ? 'text' : 'password'}
                  dir="ltr"
                  required
                  minLength={8}
                  value={admPassword}
                  onChange={(e) => setAdmPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 ps-3 pe-10 py-2 min-h-[42px] text-sm text-slate-900 dark:text-white"
                />
                <button
                  type="button"
                  onClick={() => setAdmShowPassword((v) => !v)}
                  className="absolute end-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  {admShowPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-bold text-slate-700 dark:text-slate-200">{t.adminPermissionsTitle}</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {(
                [
                  { key: 'manageCourses', label: t.permManageCourses },
                  { key: 'manageStudents', label: t.permManageStudents },
                  { key: 'manageAnnouncements', label: t.permManageAnnouncements },
                  { key: 'manageForum', label: t.permManageForum },
                ] as const
              ).map(({ key, label }) => (
                <label
                  key={key}
                  className="flex items-center gap-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white/70 dark:bg-slate-800/60 px-3 py-2 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={admPerms[key]}
                    onChange={(e) => setAdmPerms((p) => ({ ...p, [key]: e.target.checked }))}
                    className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                  />
                  <span>{label}</span>
                </label>
              ))}
              <div className="flex items-center gap-2 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 px-3 py-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                <MessageCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{t.permViewChatAlways}</span>
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setAdmPassword(generateStrongPassword())}
              className="px-3.5 py-2 min-h-[40px] rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              Generate Strong Password
            </button>
            <button
              type="submit"
              disabled={creatingAdmin}
              className="rounded-lg bg-indigo-700 hover:bg-indigo-600 px-5 py-2 min-h-[40px] text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
            >
              {creatingAdmin ? t.creatingAdminBtn : t.createAdminSubmitBtn}
            </button>
          </div>
        </form>
      )}

      {/* Collapsible Register New Student Form */}
      {canManageStudents && showRegisterStudent && (
        <form onSubmit={handleCreateStudent} className="rounded-2xl border nuera-glass p-4 sm:p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <UserPlus className="w-5 h-5 text-teal-600 shrink-0" />
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">{t.registerNewStudent}</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">{t.registerNewStudentDesc}</p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {t.fullNameLabel}
              </label>
              <input
                type="text"
                value={stuName}
                onChange={(e) => setStuName(e.target.value)}
                placeholder={t.fullNamePlaceholder}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-sm text-slate-900 dark:text-white"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {t.phoneUsernameLabel}
              </label>
              <input
                type="tel"
                dir="ltr"
                value={stuPhone}
                onChange={(e) => setStuPhone(e.target.value)}
                placeholder={t.phonePlaceholder}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-sm font-mono-num text-slate-900 dark:text-white"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {t.linkedGmailOptLabel}
              </label>
              <input
                type="email"
                dir="ltr"
                value={stuEmail}
                onChange={(e) => setStuEmail(e.target.value)}
                placeholder={t.gmailPlaceholder}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-sm text-slate-900 dark:text-white"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                {t.credentialTierLabel}
              </label>
              <select
                value={stuTier}
                onChange={(e) => setStuTier(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-sm text-slate-900 dark:text-white"
              >
                {CREDENTIAL_TIERS.map((tier) => (
                  <option key={tier} value={tier}>
                    {translateTier(tier)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowRegisterStudent(false)}
              className="px-4 py-2 min-h-[40px] rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
            >
              {t.cancelBtn}
            </button>
            <button
              type="submit"
              className="rounded-lg bg-[#081C54] dark:bg-teal-600 px-5 py-2 min-h-[40px] text-xs font-semibold text-white hover:opacity-95 cursor-pointer"
            >
              {t.createStudentAccount}
            </button>
          </div>
        </form>
      )}

      {/* Newly Generated Student Credentials Callout */}
      {newCredentials && (
        <div className="rounded-2xl border border-teal-400/60 dark:border-teal-700/70 nuera-glass p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-bold text-teal-800 dark:text-teal-300">{t.studentCredsReady}</p>
              <h4 className="text-base font-bold text-slate-900 dark:text-white break-words">
                {newCredentials.fullName}
              </h4>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={copyCredentials}
                className="inline-flex items-center gap-1.5 rounded-lg nuera-glass-subtle border px-3 py-1.5 min-h-[36px] text-xs font-semibold text-slate-800 dark:text-white cursor-pointer"
              >
                {copiedKey ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedKey ? t.copiedBtn : t.copyBtn}</span>
              </button>
              <button
                type="button"
                onClick={() => setNewCredentials(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                aria-label={t.dismissBtn}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs text-slate-800 dark:text-slate-200 nuera-glass-subtle rounded-xl p-3.5 border break-all">
            <p>
              <strong>{t.usernamePhoneBold}</strong>{' '}
              <code className="font-mono-num" dir="ltr">
                {newCredentials.phone}
              </code>
            </p>
            {newCredentials.email && (
              <p>
                <strong>{t.linkedGmailBold}</strong>{' '}
                <code className="font-mono-num" dir="ltr">
                  {newCredentials.email}
                </code>
              </p>
            )}
            <p>
              <strong>{t.passwordBold}</strong>{' '}
              <code className="font-mono-num font-bold text-teal-700 dark:text-teal-300" dir="ltr">
                {newCredentials.generatedPassword}
              </code>
            </p>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-300">{t.shareCredsHint}</p>
        </div>
      )}

      {/* Master-Detail Directory (10/page server-side paginated) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 min-w-0 rounded-2xl border nuera-glass overflow-hidden">
          <div className="p-4 border-b border-slate-200/70 dark:border-slate-800/70 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Users className="w-4 h-4 text-teal-600 shrink-0" />
                <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">
                  {t.navStudentsUnlocks} ({pagination.total})
                </h3>
              </div>
              <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400 shrink-0">
                {t.paginationPageOf(pagination.page, pagination.totalPages)}
              </span>
            </div>

            {/* Server-side Search */}
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={t.studentSearchPlaceholder}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/90 dark:bg-slate-800/90 ps-9 pe-14 py-2 min-h-[42px] text-sm sm:text-xs text-slate-900 dark:text-white"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  className="absolute end-2 top-1/2 -translate-y-1/2 px-2 py-1 text-[11px] font-semibold text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  {t.clearSearchBtn}
                </button>
              )}
            </div>

            {/* Role Filter */}
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg border nuera-glass-subtle">
              {(
                [
                  { id: 'all', label: t.roleAll },
                  { id: 'student', label: `${t.roleStudentsOnly} (${counts.totalStudents})` },
                  { id: 'admin', label: `${t.roleAdminsOnly} (${counts.totalAdmins})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setRoleFilter(tab.id);
                    setPage(1);
                  }}
                  className={`py-1.5 px-2 min-h-[34px] text-[11px] font-semibold rounded-md transition truncate cursor-pointer ${
                    roleFilter === tab.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* Status & Gmail Filters */}
            <div className="grid grid-cols-2 gap-2">
              <select
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value as 'all' | 'active' | 'suspended');
                  setPage(1);
                }}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-2 text-xs text-slate-900 dark:text-white"
              >
                <option value="all">{t.statusPrefix} {t.filterAll}</option>
                <option value="active">{t.statusActive}</option>
                <option value="suspended">{t.statusSuspended}</option>
              </select>
              <select
                value={gmailFilter}
                onChange={(e) => {
                  setGmailFilter(e.target.value as 'all' | 'missing' | 'linked');
                  setPage(1);
                }}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-2 text-xs text-slate-900 dark:text-white"
              >
                <option value="all">Gmail: {t.filterAll}</option>
                <option value="linked">Gmail Linked</option>
                <option value="missing">{t.missingGmailShort}</option>
              </select>
            </div>
          </div>

          {loading ? (
            <div className="py-12 text-center text-xs text-slate-500">...</div>
          ) : items.length === 0 ? (
            <div className="py-10 px-4 text-center space-y-3">
              <p className="text-sm text-slate-600 dark:text-slate-300">{t.noUsersMatchingFilters}</p>
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setRoleFilter('all');
                  setStatusFilter('all');
                  setGmailFilter('all');
                  setPage(1);
                }}
                className="rounded-lg border nuera-glass-subtle px-3 py-1.5 text-xs font-semibold text-teal-700 dark:text-teal-400 cursor-pointer"
              >
                {t.clearSearchBtn}
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
              {items.map((u) => {
                const key = `${u.kind}:${u.id}`;
                const isSelected = selectedUser ? `${selectedUser.kind}:${selectedUser.id}` === key : false;
                const isAdm = u.kind === 'admin';
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setSelectedKey(key)}
                    className={`w-full text-start px-4 py-3.5 transition flex items-start justify-between gap-3 cursor-pointer ${
                      isSelected
                        ? 'bg-teal-500/12 dark:bg-teal-500/18'
                        : 'hover:bg-white/60 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 min-w-0 flex-wrap">
                        <p className="text-sm font-bold text-slate-900 dark:text-white truncate">{u.fullName}</p>
                        <span
                          className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                            isAdm
                              ? 'bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300'
                              : 'bg-teal-100 dark:bg-teal-950/60 text-teal-700 dark:text-teal-300'
                          }`}
                        >
                          {isAdm ? t.adminBadgeLabel : t.studentBadgeLabel}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-slate-600 dark:text-slate-400">
                        {u.kind === 'student' && u.phone && (
                          <span className="inline-flex items-center gap-1 font-mono-num" dir="ltr">
                            <Phone className="w-3 h-3 shrink-0" />
                            {u.phone}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 min-w-0 truncate" dir="ltr">
                          <Mail className="w-3 h-3 shrink-0" />
                          <span className={u.email ? 'truncate' : 'text-amber-700 dark:text-amber-400'}>
                            {u.email || t.missingGmailShort}
                          </span>
                        </span>
                      </div>
                    </div>

                    <div className="text-end shrink-0 space-y-1">
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                          u.status === 'active'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-700 dark:text-rose-400'
                        }`}
                      >
                        {u.status === 'active' ? (
                          <UserCheck className="w-3 h-3 shrink-0" />
                        ) : (
                          <UserX className="w-3 h-3 shrink-0" />
                        )}
                        <span>{translateStatus(u.status)}</span>
                      </span>
                      {u.kind === 'student' ? (
                        <p className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                          {t.modulesUnlockedShort((u.unlockedModuleIds || []).length, totalCurriculumModules)}
                        </p>
                      ) : (
                        <p className="text-[11px] text-indigo-600 dark:text-indigo-400 font-semibold">
                          {Object.values(u.permissions || {}).filter(Boolean).length}/5 perms
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Server-Side Pagination Footer */}
          <div className="px-4 py-3 border-t border-slate-200/70 dark:border-slate-800/70 bg-slate-50/70 dark:bg-slate-900/50 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
              {t.paginationShowingRange(rangeStart, rangeEnd, pagination.total)}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={pagination.page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5 rtl:rotate-180" />
                <span>{t.paginationPrev}</span>
              </button>
              <button
                type="button"
                disabled={pagination.page >= pagination.totalPages || loading}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-40 cursor-pointer"
              >
                <span>{t.paginationNext}</span>
                <ChevronRight className="w-3.5 h-3.5 rtl:rotate-180" />
              </button>
            </div>
          </div>
        </div>

        {/* Right Detail Pane */}
        <div className="lg:col-span-7 min-w-0">
          {!selectedUser ? (
            <div className="rounded-2xl border nuera-glass p-10 text-center text-sm text-slate-500">
              {t.noUsersMatchingFilters}
            </div>
          ) : selectedUser.kind === 'admin' ? (
            /* Delegated Admin Detail Card */
            <div className="rounded-2xl border nuera-glass p-4 sm:p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200/70 dark:border-slate-800/70">
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <ShieldCheck className="w-5 h-5 text-indigo-600 shrink-0" />
                    <h4 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white break-words">
                      {selectedUser.fullName}
                    </h4>
                    <span className="px-2 py-0.5 rounded-full bg-indigo-100 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold">
                      {t.adminBadgeLabel}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 break-all" dir="ltr">
                    {selectedUser.username} · {selectedUser.email}
                  </p>
                </div>

                {isOwner && (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        onConfirm(
                          selectedUser.status === 'active'
                            ? t.confirmSuspendStudent(selectedUser.fullName)
                            : t.confirmReactivateStudent(selectedUser.fullName),
                          async () => {
                            await apiRequest(`/api/admin/admins/${selectedUser.id}`, {
                              method: 'PATCH',
                              body: JSON.stringify({
                                status: selectedUser.status === 'active' ? 'suspended' : 'active',
                              }),
                            });
                            await fetchUsers(page);
                          }
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 dark:border-amber-800 px-3 py-2 text-xs font-semibold text-amber-800 dark:text-amber-300 cursor-pointer"
                    >
                      <ShieldAlert className="w-3.5 h-3.5" />
                      <span>{selectedUser.status === 'active' ? t.suspendBtn : t.activateBtn}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onConfirm(t.confirmDeleteAdmin(selectedUser.fullName), async () => {
                          await apiRequest(`/api/admin/admins/${selectedUser.id}`, {
                            method: 'DELETE',
                          });
                          onStatus(t.adminDeletedMsg);
                          await fetchUsers(page);
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-900 px-3 py-2 text-xs font-semibold text-rose-700 dark:text-rose-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{t.deleteAdminBtn}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Permissions Matrix */}
              <div className="space-y-3">
                <p className="text-xs font-bold text-slate-700 dark:text-slate-200">{t.adminPermissionsTitle}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {(
                    [
                      { key: 'manageCourses', label: t.permManageCourses },
                      { key: 'manageStudents', label: t.permManageStudents },
                      { key: 'manageAnnouncements', label: t.permManageAnnouncements },
                      { key: 'manageForum', label: t.permManageForum },
                    ] as const
                  ).map(({ key, label }) => (
                    <label
                      key={key}
                      className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
                        editAdminPerms[key]
                          ? 'border-teal-300 dark:border-teal-700 bg-teal-50/60 dark:bg-teal-950/30 text-slate-900 dark:text-white'
                          : 'border-slate-200 dark:border-slate-700 bg-white/50 dark:bg-slate-800/40 text-slate-600 dark:text-slate-400'
                      } ${isOwner ? 'cursor-pointer' : 'opacity-80'}`}
                    >
                      <input
                        type="checkbox"
                        disabled={!isOwner}
                        checked={editAdminPerms[key]}
                        onChange={(e) => setEditAdminPerms((p) => ({ ...p, [key]: e.target.checked }))}
                        className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                  <div className="sm:col-span-2 flex items-center gap-2 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 px-3.5 py-2.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                    <MessageCircle className="w-4 h-4 shrink-0" />
                    <span>{t.permViewChatAlways}</span>
                  </div>
                </div>

                {isOwner && (
                  <button
                    type="button"
                    disabled={savingAdminPerms}
                    onClick={handleSaveAdminPermissions}
                    className="rounded-lg bg-[#081C54] dark:bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:opacity-95 cursor-pointer disabled:opacity-60"
                  >
                    {savingAdminPerms ? t.savingPermissionsBtn : t.savePermissionsBtn}
                  </button>
                )}
              </div>

              {/* Owner-Only Reset Delegated Admin Password */}
              {isOwner && (
                <form
                  onSubmit={handleResetAdminPassword}
                  className="pt-4 border-t border-slate-200/70 dark:border-slate-800/70 space-y-2"
                >
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
                    {t.resetAdminPassBtn}
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      dir="ltr"
                      minLength={8}
                      required
                      value={resetAdminPassValue}
                      onChange={(e) => setResetAdminPassValue(e.target.value)}
                      placeholder={t.newPasswordField}
                      className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-xs font-mono-num text-slate-900 dark:text-white"
                    />
                    <button
                      type="button"
                      onClick={() => setResetAdminPassValue(generateStrongPassword())}
                      className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      Generate
                    </button>
                    <button
                      type="submit"
                      disabled={resettingAdminPass || resetAdminPassValue.length < 8}
                      className="px-4 py-2 rounded-lg bg-indigo-700 hover:bg-indigo-600 text-xs font-semibold text-white disabled:opacity-50 cursor-pointer"
                    >
                      {resettingAdminPass ? t.savingBtn : t.resetAdminPassBtn}
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : (
            /* Student Detail Card (with Page Access Locks + Module Unlocks) */
            <div className="rounded-2xl border nuera-glass p-4 sm:p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200/70 dark:border-slate-800/70">
                <div className="min-w-0 space-y-1">
                  <h4 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white break-words">
                    {selectedUser.fullName}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 break-words">
                    {t.usernamePrefix} <span className="font-mono-num" dir="ltr">{selectedUser.phone}</span>
                    {selectedUser.email ? ` · ${t.gmailPrefix} ${selectedUser.email}` : ''} ·{' '}
                    {translateTier(selectedUser.credentialTier)} · {t.statusPrefix}{' '}
                    <span
                      className={
                        selectedUser.status === 'active'
                          ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                          : 'font-semibold text-rose-700 dark:text-rose-400'
                      }
                    >
                      {translateStatus(selectedUser.status)}
                    </span>
                  </p>
                </div>

                {canManageStudents && (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleResetStudentCreds(selectedUser.id)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 min-h-[38px] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-slate-800/80 cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5 shrink-0" />
                      <span>{t.rotatePassword}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onConfirm(
                          selectedUser.status === 'active'
                            ? t.confirmSuspendStudent(selectedUser.fullName)
                            : t.confirmReactivateStudent(selectedUser.fullName),
                          async () => {
                            await apiRequest(`/api/admin/students/${selectedUser.id}/status`, {
                              method: 'PATCH',
                              body: JSON.stringify({
                                status: selectedUser.status === 'active' ? 'suspended' : 'active',
                              }),
                            });
                            await fetchUsers(page);
                          }
                        )
                      }
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-900 px-3 py-2 min-h-[38px] text-xs font-semibold text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                    >
                      <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                      <span>{selectedUser.status === 'active' ? t.suspendBtn : t.activateBtn}</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Credentials + Linked Gmail */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-200/80 dark:border-slate-800/80 bg-white/60 dark:bg-slate-900/50 p-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                      {t.assignedSecurityPass}
                    </p>
                    {selectedUser.assignedPassword ? (
                      <div className="space-y-0.5">
                        <p
                          dir="ltr"
                          className="font-mono-num text-sm font-bold text-slate-900 dark:text-teal-300 break-all select-all text-start"
                        >
                          {selectedUser.assignedPassword}
                        </p>
                        {selectedUser.passwordUpdatedAt && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {t.pwUpdatedAtPrefix}: {formatDate(selectedUser.passwordUpdatedAt)}
                          </p>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500 dark:text-slate-400">{t.legacyPassHint}</p>
                    )}
                  </div>

                  {selectedUser.assignedPassword && (
                    <button
                      type="button"
                      onClick={() => copyStudentPassword(selectedUser.id, selectedUser.assignedPassword!)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 px-3 py-2 min-h-[38px] text-xs font-semibold text-slate-700 dark:text-slate-200 shrink-0 cursor-pointer"
                    >
                      {copiedStudentPassId === selectedUser.id ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          <span>{t.copiedBtn}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 shrink-0" />
                          <span>{t.copyBtn}</span>
                        </>
                      )}
                    </button>
                  )}
                </div>

                <form
                  onSubmit={(e) => handleSaveStudentEmail(e, selectedUser)}
                  className="rounded-xl border border-slate-200/80 dark:border-slate-800/80 bg-white/60 dark:bg-slate-900/50 p-3.5 space-y-2"
                >
                  <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                    {t.linkedGmailHeader}
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="email"
                      dir="ltr"
                      disabled={!canManageStudents}
                      value={editStudentEmail}
                      onChange={(e) => setEditStudentEmail(e.target.value)}
                      placeholder={t.gmailOptPlaceholder}
                      className="flex-1 min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[38px] text-xs text-slate-900 dark:text-white disabled:opacity-60"
                      required
                    />
                    {canManageStudents && (
                      <button
                        type="submit"
                        disabled={savingStudentEmail}
                        className="inline-flex items-center justify-center rounded-lg border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 px-3 py-2 min-h-[38px] text-xs font-semibold text-slate-700 dark:text-slate-200 shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        {savingStudentEmail ? t.savingBtn : t.saveGmailBtn}
                      </button>
                    )}
                  </div>
                  {!selectedUser.email && (
                    <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                      {t.missingGmailWarning}
                    </p>
                  )}
                </form>
              </div>

              {/* Per-Student Page Access Locks */}
              <div className="rounded-xl border border-slate-200/80 dark:border-slate-800/80 bg-white/50 dark:bg-slate-900/40 p-4 space-y-3">
                <div>
                  <p className="text-xs font-bold text-slate-800 dark:text-slate-100">
                    {t.pageAccessLocksTitle}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {t.pageAccessLocksDesc}
                  </p>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {STUDENT_PAGES.map((pageKey) => {
                    const isLocked = (selectedUser.lockedPages || []).includes(pageKey);
                    return (
                      <button
                        key={pageKey}
                        type="button"
                        disabled={!canManageStudents || savingPageLocks === pageKey}
                        onClick={() => handleToggleStudentPageLock(selectedUser, pageKey)}
                        className={`flex flex-col items-start gap-1.5 rounded-xl border px-3 py-2.5 text-start transition cursor-pointer disabled:opacity-60 ${
                          isLocked
                            ? 'bg-rose-50/80 dark:bg-rose-950/35 border-rose-300 dark:border-rose-800 text-rose-800 dark:text-rose-300'
                            : 'bg-emerald-50/70 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                        }`}
                      >
                        <span className="text-xs font-bold">{getPageLabel(pageKey)}</span>
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold">
                          {isLocked ? (
                            <>
                              <Lock className="w-3 h-3 shrink-0" />
                              <span>{t.pageLockedBtn}</span>
                            </>
                          ) : (
                            <>
                              <Unlock className="w-3 h-3 shrink-0" />
                              <span>{t.pageVisibleBtn}</span>
                            </>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Module-by-Module Unlock Matrix */}
              <div className="space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold text-slate-700 dark:text-slate-200">{t.explicitModulePerms}</p>
                  {canManageStudents && (
                    <button
                      type="button"
                      onClick={() => handleSyncSelectedStudentDrive(selectedUser)}
                      disabled={syncingDriveAcl || !selectedUser.email}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 dark:border-teal-700 bg-teal-50/70 dark:bg-teal-950/40 px-3 py-1.5 min-h-[34px] text-xs font-semibold text-teal-800 dark:text-teal-300 disabled:opacity-50 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                      <span>{syncingDriveAcl ? t.syncingDriveBtn : t.syncDriveSharingBtn}</span>
                    </button>
                  )}
                </div>

                {courses.map((course) => {
                  const allIds = course.modules.map((m) => m.id);
                  const unlockedList = selectedUser.unlockedModuleIds || [];
                  const unlockedInCourse = allIds.filter((id) => unlockedList.includes(id)).length;
                  return (
                    <div
                      key={course.id}
                      className="rounded-xl border border-slate-200/80 dark:border-slate-800/80 overflow-hidden"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 bg-white/50 dark:bg-slate-800/50 px-3.5 sm:px-4 py-3">
                        <div className="flex items-center gap-2 min-w-0">
                          <BookOpen className="w-4 h-4 text-teal-600 shrink-0" />
                          <span className="text-xs font-bold text-slate-900 dark:text-white truncate">
                            {course.title}
                          </span>
                          <span className="font-mono-num text-xs text-slate-500 shrink-0">
                            {t.unlockedCountLabel(unlockedInCourse, allIds.length)}
                          </span>
                        </div>
                        {canManageStudents && (
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleToggleModuleUnlock(selectedUser, allIds, true)}
                              className="text-xs font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              {t.unlockAll}
                            </button>
                            <span className="text-slate-300">|</span>
                            <button
                              type="button"
                              onClick={() => handleToggleModuleUnlock(selectedUser, allIds, false)}
                              className="text-xs font-semibold text-slate-500 hover:underline cursor-pointer"
                            >
                              {t.lockAll}
                            </button>
                          </div>
                        )}
                      </div>

                      <div className="divide-y divide-slate-200/60 dark:divide-slate-800/70">
                        {course.modules.map((mod) => {
                          const isUnlocked = unlockedList.includes(mod.id);
                          return (
                            <div key={mod.id} className="flex items-center justify-between gap-3 px-3.5 sm:px-4 py-2.5">
                              <span className="text-xs text-slate-800 dark:text-slate-200 min-w-0 break-words">
                                {mod.orderIndex}. {mod.title}
                              </span>
                              <button
                                type="button"
                                disabled={!canManageStudents}
                                onClick={() => handleToggleModuleUnlock(selectedUser, [mod.id], !isUnlocked)}
                                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 min-h-[36px] text-xs font-semibold transition shrink-0 cursor-pointer disabled:opacity-60 ${
                                  isUnlocked
                                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700'
                                }`}
                              >
                                {isUnlocked ? (
                                  <>
                                    <Unlock className="w-3.5 h-3.5 shrink-0" />
                                    <span>{t.unlockedBtn}</span>
                                  </>
                                ) : (
                                  <>
                                    <Lock className="w-3.5 h-3.5 shrink-0" />
                                    <span>{t.lockedBtn}</span>
                                  </>
                                )}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
