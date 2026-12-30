import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Award,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  FileText,
  Film,
  FolderOpen,
  KeyRound,
  Lock,
  Mail,
  Pencil,
  Phone,
  Plus,
  Search,
  ShieldAlert,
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
  extractDriveFileIdFromInput,
  getDriveAccessToken,
  googleDriveSignIn,
  grantDriveAccessToUsers,
  revokeDriveAccessFromUsers,
} from '../lib/driveAuth';
import { useLanguage } from '../lib/i18n';
import type { AuthUser, CertificateConfig, Course, CourseModule, DriveFileItem, StudentAccount } from '../types';
import { CertificateRenderer } from './CertificateRenderer';
import { CommunityForum } from './CommunityForum';
import { DriveBrowserModal } from './DriveBrowserModal';
import { ResponsiveDriveFrame } from './ResponsiveDriveFrame';

interface AdminStudioProps {
  user: AuthUser;
  activeTab: 'overview' | 'courses' | 'students' | 'forum';
  onNavigateTab?: (tab: 'overview' | 'courses' | 'students' | 'forum') => void;
}

const COVER_OPTIONS = [
  { label: 'Clinical Medical Nutrition', path: '/src/assets/images/course_medical_nutrition_1796445110340.jpg' },
  { label: 'Sports & Metabolic Lab', path: '/src/assets/images/course_sports_metabolic_1796445110558.jpg' },
  { label: 'Biomarker Research', path: '/src/assets/images/hero_clinical_nutrition_1796445110340.jpg' },
];

const TRACK_OPTIONS = [
  'Clinical & Medical Nutrition',
  'Sports & Metabolic Performance',
  'Pediatric & Maternal Nutrition',
  'Gut Microbiome & Immunology',
  'Renal & Critical Care Dietetics',
];

const CREDENTIAL_TIERS = [
  'Clinical Dietitian (RD)',
  'Sports Nutrition Specialist',
  'Registered Nutritionist',
  'Dietetic Intern / Fellow',
];

const AdminVideoPreview: React.FC<{
  fileId: string;
  title: string;
  localPreviewUrl?: string;
}> = ({ fileId, title, localPreviewUrl }) => {
  const cleanId = extractDriveFileIdFromInput(fileId);
  if (!cleanId && !localPreviewUrl) return null;

  return (
    <div className="relative w-full aspect-video rounded-xl overflow-hidden bg-slate-950 border border-slate-800">
      {localPreviewUrl ? (
        <video
          src={localPreviewUrl}
          controls
          playsInline
          className="absolute inset-0 w-full h-full object-contain bg-slate-950"
        />
      ) : (
        <ResponsiveDriveFrame
          src={`https://drive.google.com/file/d/${encodeURIComponent(cleanId)}/preview`}
          title={title}
        />
      )}
    </div>
  );
};

export const AdminStudio: React.FC<AdminStudioProps> = ({ user, activeTab, onNavigateTab }) => {
  const { t, isRtl, translateTrack, translateCover, translateTier, translateStatus, formatDate } = useLanguage();
  const [courses, setCourses] = useState<Course[]>([]);
  const [students, setStudents] = useState<StudentAccount[]>([]);
  const [overview, setOverview] = useState<{
    metrics: { studentsCount: number; coursesCount: number; certsCount: number; avgScore: number; totalAttempts: number };
    recentCerts: Array<Record<string, any>>;
  } | null>(null);
  const [driveConnected, setDriveConnected] = useState(Boolean(getDriveAccessToken()));
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Course Studio State
  const [selectedCourseId, setSelectedCourseId] = useState<string>('');
  const [studioSubTab, setStudioSubTab] = useState<'modules' | 'quizzes' | 'certificate'>('modules');
  const [showNewCourseForm, setShowNewCourseForm] = useState(false);
  const [courseTitle, setCourseTitle] = useState('');
  const [courseTrack, setCourseTrack] = useState(TRACK_OPTIONS[0]);
  const [courseDesc, setCourseDesc] = useState('');
  const [courseCredits, setCourseCredits] = useState('6.0');
  const [courseCover, setCourseCover] = useState(COVER_OPTIONS[0].path);

  // Module Builder State
  const [modTitle, setModTitle] = useState('');
  const [modSummary, setModSummary] = useState('');
  const [modEvidence, setModEvidence] = useState('');
  const [modDuration, setModDuration] = useState('30');
  const [modVideoId, setModVideoId] = useState('');
  const [modVideoName, setModVideoName] = useState('');
  const [modMatId, setModMatId] = useState('');
  const [modMatName, setModMatName] = useState('');
  const [modMatMime, setModMatMime] = useState('');
  const [showAddVideoPreview, setShowAddVideoPreview] = useState(true);
  const [showEditVideoPreview, setShowEditVideoPreview] = useState(true);
  const [localVideoPreviews, setLocalVideoPreviews] = useState<Record<string, string>>({});
  const [previewModalVideo, setPreviewModalVideo] = useState<{ fileId: string; title: string } | null>(null);
  const [drivePickerState, setDrivePickerState] = useState<{
    kind: 'video' | 'material';
    target: 'add' | 'edit';
  } | null>(null);

  // Module Editor State
  const [editingModuleId, setEditingModuleId] = useState<string | null>(null);
  const [editModTitle, setEditModTitle] = useState('');
  const [editModOrder, setEditModOrder] = useState('1');
  const [editModDuration, setEditModDuration] = useState('30');
  const [editModSummary, setEditModSummary] = useState('');
  const [editModEvidence, setEditModEvidence] = useState('');
  const [editModVideoId, setEditModVideoId] = useState('');
  const [editModVideoName, setEditModVideoName] = useState('');
  const [editModMatId, setEditModMatId] = useState('');
  const [editModMatName, setEditModMatName] = useState('');
  const [editModMatMime, setEditModMatMime] = useState('');
  const [savingModuleEdit, setSavingModuleEdit] = useState(false);

  // Quiz Builder State
  const [quizTitle, setQuizTitle] = useState('');
  const [quizModuleId, setQuizModuleId] = useState<string>('');
  const [quizIsFinal, setQuizIsFinal] = useState(false);
  const [quizPassScore, setQuizPassScore] = useState('80');
  const [qPrompt, setQPrompt] = useState('');
  const [qOpt0, setQOpt0] = useState('');
  const [qOpt1, setQOpt1] = useState('');
  const [qOpt2, setQOpt2] = useState('');
  const [qOpt3, setQOpt3] = useState('');
  const [qCorrect, setQCorrect] = useState(0);
  const [qRationale, setQRationale] = useState('');
  const [draftQuestions, setDraftQuestions] = useState<
    Array<{ id: string; prompt: string; options: string[]; correctIndex: number; rationale: string }>
  >([]);

  // Certificate Designer State
  const [certDraft, setCertDraft] = useState<CertificateConfig | null>(null);

  // Student Directory & Provisioning State
  const [showRegisterForm, setShowRegisterForm] = useState(false);
  const [studentSearch, setStudentSearch] = useState('');
  const [studentStatusFilter, setStudentStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');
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
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [copiedStudentPassId, setCopiedStudentPassId] = useState<string | null>(null);
  const [editStudentEmail, setEditStudentEmail] = useState('');
  const [savingStudentEmail, setSavingStudentEmail] = useState(false);
  const [syncingDriveAcl, setSyncingDriveAcl] = useState(false);

  // Admin Login Credentials State
  const [adminFullName, setAdminFullName] = useState(user.fullName || 'Platform Administrator');
  const [adminEmail, setAdminEmail] = useState(user.username || 'nutritiongate0@gmail.com');
  const [adminPassword, setAdminPassword] = useState('');
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [hasSavedAdminPassword, setHasSavedAdminPassword] = useState(false);
  const [savingAdminAccount, setSavingAdminAccount] = useState(false);

  // Confirm delete dialog
  const [confirmAction, setConfirmAction] = useState<{ label: string; onConfirm: () => Promise<void> } | null>(null);

  useEffect(() => {
    return () => {
      for (const url of Object.values(localVideoPreviews)) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  const loadAll = async () => {
    try {
      const [cRes, sRes, oRes, dRes, aRes] = await Promise.all([
        apiRequest<{ courses: Course[] }>('/api/admin/courses'),
        apiRequest<{ students: StudentAccount[] }>('/api/admin/students'),
        apiRequest('/api/admin/overview'),
        apiRequest<{ connected: boolean }>('/api/admin/drive-status'),
        apiRequest<{ hasSavedPassword: boolean; fullName: string; email: string }>('/api/admin/account'),
      ]);
      setCourses(cRes.courses);
      setStudents(sRes.students);
      setOverview(oRes);
      setDriveConnected(dRes.connected || Boolean(getDriveAccessToken()));
      setHasSavedAdminPassword(aRes.hasSavedPassword);
      setAdminFullName(aRes.fullName);
      setAdminEmail(aRes.email);

      if (cRes.courses.length > 0 && !selectedCourseId) {
        setSelectedCourseId(cRes.courses[0].id);
        setCertDraft(cRes.courses[0].certificateConfig);
      }
      if (sRes.students.length > 0 && !selectedStudentId) {
        setSelectedStudentId(sRes.students[0].id);
      }
    } catch (err: any) {
      setErrorMessage(err.message);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const selectedCourse = courses.find((c) => c.id === selectedCourseId) || courses[0] || null;
  const totalCurriculumModules = useMemo(
    () => courses.reduce((sum, c) => sum + c.modules.length, 0),
    [courses]
  );

  // Filtered students list matching username/fullName, phone (including digit-normalized), or Gmail
  const filteredStudents = useMemo(() => {
    const q = studentSearch.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    return students.filter((s) => {
      if (studentStatusFilter !== 'all' && s.status !== studentStatusFilter) return false;
      if (!q) return true;
      const nameMatch = s.fullName.toLowerCase().includes(q);
      const phoneMatch = s.phone.toLowerCase().includes(q) || (qDigits.length >= 3 && s.phone.replace(/\D/g, '').includes(qDigits));
      const emailMatch = (s.email || '').toLowerCase().includes(q);
      return nameMatch || phoneMatch || emailMatch;
    });
  }, [students, studentSearch, studentStatusFilter]);

  const selectedStudent = useMemo(() => {
    const exact = students.find((s) => s.id === selectedStudentId);
    if (exact) return exact;
    return filteredStudents[0] || students[0] || null;
  }, [students, filteredStudents, selectedStudentId]);

  const studentCounts = useMemo(() => {
    let active = 0;
    let suspended = 0;
    let missingGmail = 0;
    for (const s of students) {
      if (s.status === 'active') active += 1;
      else suspended += 1;
      if (!s.email) missingGmail += 1;
    }
    return { total: students.length, active, suspended, missingGmail };
  }, [students]);

  useEffect(() => {
    if (selectedCourse) {
      setCertDraft(selectedCourse.certificateConfig);
    }
  }, [selectedCourseId]);

  useEffect(() => {
    setEditStudentEmail(selectedStudent?.email || '');
  }, [selectedStudent?.id, selectedStudent?.email]);

  const handleConnectDrive = async () => {
    setErrorMessage(null);
    try {
      const { accessToken } = await googleDriveSignIn();
      await apiRequest('/api/admin/drive-token', {
        method: 'POST',
        body: JSON.stringify({ accessToken }),
      });
      setDriveConnected(true);
      setStatusMessage(t.msgDriveConnected);
    } catch (err: any) {
      setErrorMessage(err.message || t.msgDriveFailed);
    }
  };

  const handleSaveAdminAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSavingAdminAccount(true);
    try {
      await apiRequest('/api/admin/account', {
        method: 'PUT',
        body: JSON.stringify({
          fullName: adminFullName,
          email: adminEmail,
          password: adminPassword,
        }),
      });
      setAdminPassword('');
      setHasSavedAdminPassword(true);
      setStatusMessage(t.msgAdminSaved);
    } catch (err: any) {
      setErrorMessage(err.message || t.msgAdminSaveErr);
    } finally {
      setSavingAdminAccount(false);
    }
  };

  const handleCreateCourse = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    try {
      const res = await apiRequest<{ id: string }>('/api/admin/courses', {
        method: 'POST',
        body: JSON.stringify({
          title: courseTitle,
          track: courseTrack,
          description: courseDesc,
          ceCredits: Number(courseCredits),
          coverImage: courseCover,
        }),
      });
      setCourseTitle('');
      setCourseDesc('');
      setShowNewCourseForm(false);
      await loadAll();
      setSelectedCourseId(res.id);
      setStatusMessage(t.msgCourseCreated);
    } catch (err: any) {
      setErrorMessage(err.message);
    }
  };

  const handleAddModule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCourse) return;
    setErrorMessage(null);
    try {
      await apiRequest(`/api/admin/courses/${selectedCourse.id}/modules`, {
        method: 'POST',
        body: JSON.stringify({
          title: modTitle,
          summary: modSummary,
          evidenceNotes: modEvidence,
          durationMinutes: Number(modDuration),
          driveVideoId: extractDriveFileIdFromInput(modVideoId),
          driveVideoName: modVideoName,
          driveMaterialId: extractDriveFileIdFromInput(modMatId),
          driveMaterialName: modMatName,
          driveMaterialMime: modMatMime,
        }),
      });
      setModTitle('');
      setModSummary('');
      setModEvidence('');
      setModVideoId('');
      setModVideoName('');
      setModMatId('');
      setModMatName('');
      setModMatMime('');
      await loadAll();
      setStatusMessage(t.msgModuleAdded);
    } catch (err: any) {
      setErrorMessage(err.message);
    }
  };

  const startEditingModule = (m: CourseModule) => {
    setErrorMessage(null);
    setEditingModuleId(m.id);
    setEditModTitle(m.title);
    setEditModOrder(String(m.orderIndex));
    setEditModDuration(String(m.durationMinutes));
    setEditModSummary(m.summary || '');
    setEditModEvidence(m.evidenceNotes || '');
    setEditModVideoId(m.driveVideoId || '');
    setEditModVideoName(m.driveVideoName || '');
    setEditModMatId(m.driveMaterialId || '');
    setEditModMatName(m.driveMaterialName || '');
    setEditModMatMime(m.driveMaterialMime || '');
    setShowEditVideoPreview(true);
  };

  const handleSaveModuleEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingModuleId) return;
    setErrorMessage(null);
    setSavingModuleEdit(true);
    try {
      await apiRequest(`/api/admin/modules/${editingModuleId}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: editModTitle,
          orderIndex: Number(editModOrder),
          durationMinutes: Number(editModDuration),
          summary: editModSummary,
          evidenceNotes: editModEvidence,
          driveVideoId: extractDriveFileIdFromInput(editModVideoId),
          driveVideoName: editModVideoName,
          driveMaterialId: extractDriveFileIdFromInput(editModMatId),
          driveMaterialName: editModMatName,
          driveMaterialMime: editModMatMime,
        }),
      });
      setEditingModuleId(null);
      await loadAll();
      setStatusMessage(t.msgModuleUpdated);
    } catch (err: any) {
      setErrorMessage(err.message || t.msgModuleUpdateErr);
    } finally {
      setSavingModuleEdit(false);
    }
  };

  const handleAddDraftQuestion = () => {
    if (!qPrompt.trim() || !qOpt0.trim() || !qOpt1.trim()) return;
    const opts = [qOpt0, qOpt1, qOpt2, qOpt3].map((s) => s.trim()).filter(Boolean);
    setDraftQuestions((prev) => [
      ...prev,
      {
        id: `q_${Date.now()}`,
        prompt: qPrompt.trim(),
        options: opts,
        correctIndex: Math.min(qCorrect, opts.length - 1),
        rationale: qRationale.trim(),
      },
    ]);
    setQPrompt('');
    setQOpt0('');
    setQOpt1('');
    setQOpt2('');
    setQOpt3('');
    setQRationale('');
    setQCorrect(0);
  };

  const handleCreateQuiz = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCourse || draftQuestions.length === 0) return;
    setErrorMessage(null);
    try {
      await apiRequest('/api/admin/quizzes', {
        method: 'POST',
        body: JSON.stringify({
          courseId: selectedCourse.id,
          moduleId: quizIsFinal ? null : quizModuleId || selectedCourse.modules[0]?.id || null,
          isFinalExam: quizIsFinal,
          title: quizTitle,
          passingScore: Number(quizPassScore),
          questions: draftQuestions,
        }),
      });
      setQuizTitle('');
      setDraftQuestions([]);
      await loadAll();
      setStatusMessage(t.msgQuizSaved);
    } catch (err: any) {
      setErrorMessage(err.message);
    }
  };

  const handleSaveCertConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCourse || !certDraft) return;
    setErrorMessage(null);
    try {
      await apiRequest(`/api/admin/courses/${selectedCourse.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: selectedCourse.title,
          track: selectedCourse.track,
          description: selectedCourse.description,
          ceCredits: selectedCourse.ceCredits,
          certificateConfig: certDraft,
        }),
      });
      await loadAll();
      setStatusMessage(t.msgCertSaved);
    } catch (err: any) {
      setErrorMessage(err.message);
    }
  };

  const getDriveFilesForModules = (moduleIds: string[]): string[] => {
    const modSet = new Set(moduleIds);
    const ids: string[] = [];
    for (const c of courses) {
      for (const m of c.modules) {
        if (!modSet.has(m.id)) continue;
        if (m.driveVideoId) ids.push(m.driveVideoId);
        if (m.driveMaterialId) ids.push(m.driveMaterialId);
      }
    }
    return Array.from(new Set(ids));
  };

  const handleCreateStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    const trimmedEmail = stuEmail.trim().toLowerCase();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setErrorMessage(t.msgGmailRequiredAlert);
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
      setShowRegisterForm(false);
      await loadAll();
      setSelectedStudentId(res.student.id);
    } catch (err: any) {
      setErrorMessage(err.message);
    }
  };

  const runUnlockAndDriveSync = async (
    student: StudentAccount | undefined,
    studentId: string,
    moduleIds: string[],
    unlock: boolean,
    fileIds: string[]
  ) => {
    await apiRequest('/api/admin/unlocks', {
      method: 'POST',
      body: JSON.stringify({ studentId, moduleIds, unlock }),
    });
    await loadAll();

    const studentEmail = student?.email?.trim().toLowerCase() || '';
    if (!studentEmail || fileIds.length === 0) return;

    if (!getDriveAccessToken()) {
      setStatusMessage(
        unlock ? t.msgUnlockedConnectDrive(studentEmail) : t.msgLockedDriveReminder(studentEmail)
      );
      return;
    }

    try {
      const syncRes = unlock
        ? await grantDriveAccessToUsers(fileIds, [studentEmail])
        : await revokeDriveAccessFromUsers(fileIds, [studentEmail]);

      const notes: string[] = [];
      if (unlock && syncRes.granted > 0) {
        notes.push(t.msgDriveGranted(studentEmail, syncRes.granted));
      } else if (!unlock && syncRes.revoked > 0) {
        notes.push(t.msgDriveRevoked(studentEmail, syncRes.revoked));
      }
      if (syncRes.skippedExternal.length > 0) {
        notes.push(t.msgDriveExternalNote(studentEmail, syncRes.skippedExternal.length));
      }
      if (syncRes.warnings.length > 0) {
        notes.push(syncRes.warnings[0]);
      }
      if (notes.length > 0) {
        setStatusMessage(notes.join(' '));
      }
    } catch (err: any) {
      if (err instanceof DriveAuthExpiredError) {
        setDriveConnected(false);
        setStatusMessage(
          unlock ? t.msgUnlockedConnectDrive(studentEmail) : t.msgLockedDriveReminder(studentEmail)
        );
      } else {
        setErrorMessage(err.message);
      }
    }
  };

  const handleToggleModuleUnlock = async (studentId: string, moduleIds: string[], unlock: boolean) => {
    setErrorMessage(null);
    const student = students.find((s) => s.id === studentId);
    const fileIds = getDriveFilesForModules(moduleIds);
    const studentEmail = student?.email?.trim().toLowerCase() || '';

    if (!unlock && studentEmail && fileIds.length > 0 && getDriveAccessToken()) {
      setConfirmAction({
        label: t.confirmLockAndRevokeDrive(student?.fullName || studentEmail, studentEmail, moduleIds.length),
        onConfirm: async () => {
          await runUnlockAndDriveSync(student, studentId, moduleIds, false, fileIds);
        },
      });
      return;
    }

    try {
      await runUnlockAndDriveSync(student, studentId, moduleIds, unlock, fileIds);
    } catch (err: any) {
      setErrorMessage(err.message);
    }
  };

  const handleSyncSelectedStudentDrive = async () => {
    if (!selectedStudent) return;
    setErrorMessage(null);
    const studentEmail = selectedStudent.email?.trim().toLowerCase() || '';
    if (!studentEmail) {
      setErrorMessage(t.msgGmailRequiredAlert);
      return;
    }
    const unlockedFileIds = getDriveFilesForModules(selectedStudent.unlockedModuleIds);
    if (unlockedFileIds.length === 0) {
      setStatusMessage(t.msgNoDriveFilesUnlocked);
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
        setDriveConnected(true);
      }
      const syncRes = await grantDriveAccessToUsers(unlockedFileIds, [studentEmail]);
      const notes = [t.msgDriveSyncDone(studentEmail, syncRes.granted)];
      if (syncRes.skippedExternal.length > 0) {
        notes.push(t.msgDriveExternalNote(studentEmail, syncRes.skippedExternal.length));
      }
      if (syncRes.warnings.length > 0) {
        notes.push(syncRes.warnings[0]);
      }
      setStatusMessage(notes.join(' '));
    } catch (err: any) {
      if (err instanceof DriveAuthExpiredError) {
        setDriveConnected(false);
      }
      setErrorMessage(err.message || t.msgDriveFailed);
    } finally {
      setSyncingDriveAcl(false);
    }
  };

  const handleResetStudentCreds = async (studentId: string) => {
    setErrorMessage(null);
    try {
      const res = await apiRequest(`/api/admin/students/${studentId}/reset-credentials`, { method: 'POST' });
      setNewCredentials({
        fullName: res.fullName,
        phone: res.phone,
        generatedPassword: res.generatedPassword,
      });
      await loadAll();
      setStatusMessage(t.msgPassRotated(res.fullName));
    } catch (err: any) {
      setErrorMessage(err.message);
    }
  };

  const handleSaveStudentEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStudent) return;
    setErrorMessage(null);
    const nextEmail = editStudentEmail.trim().toLowerCase();
    if (!nextEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail)) {
      setErrorMessage(t.msgGmailRequiredAlert);
      return;
    }
    const prevEmail = selectedStudent.email?.trim().toLowerCase() || '';
    const unlockedFiles = getDriveFilesForModules(selectedStudent.unlockedModuleIds);

    setSavingStudentEmail(true);
    try {
      await apiRequest(`/api/admin/students/${selectedStudent.id}/email`, {
        method: 'PATCH',
        body: JSON.stringify({ email: nextEmail }),
      });
      await loadAll();
      setStatusMessage(t.msgGmailUpdated);

      if (unlockedFiles.length > 0 && getDriveAccessToken()) {
        try {
          const grantRes = await grantDriveAccessToUsers(unlockedFiles, [nextEmail]);
          if (grantRes.granted > 0) {
            setStatusMessage(`${t.msgGmailUpdated} ${t.msgDriveGranted(nextEmail, grantRes.granted)}`);
          }
          if (prevEmail && prevEmail !== nextEmail) {
            setConfirmAction({
              label: t.confirmRevokeOldGmailDrive(prevEmail),
              onConfirm: async () => {
                try {
                  const revRes = await revokeDriveAccessFromUsers(unlockedFiles, [prevEmail]);
                  if (revRes.revoked > 0) {
                    setStatusMessage(t.msgDriveRevoked(prevEmail, revRes.revoked));
                  }
                } catch (revErr: any) {
                  if (revErr instanceof DriveAuthExpiredError) {
                    setDriveConnected(false);
                  }
                  setErrorMessage(revErr?.message || t.msgDriveFailed);
                }
              },
            });
          }
        } catch (grantErr: any) {
          if (grantErr instanceof DriveAuthExpiredError) {
            setDriveConnected(false);
          }
          setStatusMessage(t.msgUnlockedConnectDrive(nextEmail));
        }
      }
    } catch (err: any) {
      setErrorMessage(err.message);
    } finally {
      setSavingStudentEmail(false);
    }
  };

  const copyCredentials = async () => {
    if (!newCredentials) return;
    const lines = [
      'NuEra Clinical Academy Account',
      `Name: ${newCredentials.fullName}`,
      `Username (Phone): ${newCredentials.phone}`,
    ];
    if (newCredentials.email) {
      lines.push(`Linked Gmail: ${newCredentials.email}`);
    }
    lines.push(`Password: ${newCredentials.generatedPassword}`);
    await navigator.clipboard.writeText(lines.join('\n'));
    setCopiedKey(true);
    setTimeout(() => setCopiedKey(false), 2500);
  };

  const copyStudentPassword = async (studentId: string, passwordValue: string) => {
    await navigator.clipboard.writeText(passwordValue);
    setCopiedStudentPassId(studentId);
    setTimeout(() => setCopiedStudentPassId((curr) => (curr === studentId ? null : curr)), 2500);
  };

  const cleanAddVideoId = extractDriveFileIdFromInput(modVideoId);
  const cleanEditVideoId = extractDriveFileIdFromInput(editModVideoId);

  return (
    <div className="space-y-6">
      {statusMessage && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/50 backdrop-blur-md px-4 py-3 text-xs font-semibold text-emerald-800 dark:text-emerald-200">
          <span className="min-w-0 break-words">{statusMessage}</span>
          <button type="button" onClick={() => setStatusMessage(null)} className="underline shrink-0 cursor-pointer">
            {t.dismissBtn}
          </button>
        </div>
      )}

      {errorMessage && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50/90 dark:bg-rose-950/50 backdrop-blur-md px-4 py-3 text-xs font-semibold text-rose-800 dark:text-rose-200">
          <span className="min-w-0 break-words">{errorMessage}</span>
          <button type="button" onClick={() => setErrorMessage(null)} className="underline shrink-0 cursor-pointer">
            {t.dismissBtn}
          </button>
        </div>
      )}

      {/* ========================================== */}
      {/* TAB 1: ORGANIZED ACADEMY OVERVIEW          */}
      {/* ========================================== */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          {/* Operations Header + Quick Navigation */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white">
                {t.overviewHeaderTitle}
              </h1>
              <p className="text-sm text-slate-600 dark:text-slate-300 mt-0.5">{t.overviewHeaderSubtitle}</p>
            </div>
            {onNavigateTab && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onNavigateTab('courses')}
                  className="inline-flex items-center gap-1.5 rounded-lg border nuera-glass-subtle px-3.5 py-2 min-h-[40px] text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-white/80 dark:hover:bg-slate-800/80 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <BookOpen className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                  <span>{t.openCourseStudioBtn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateTab('students')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#081C54] dark:bg-teal-600 px-3.5 py-2 min-h-[40px] text-xs font-semibold text-white hover:opacity-95 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Users className="w-3.5 h-3.5 shrink-0" />
                  <span>{t.manageStudentsBtn}</span>
                </button>
              </div>
            )}
          </div>

          {/* 4-Column KPI Strip */}
          {overview && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
              <div className="rounded-xl border nuera-glass p-4 sm:p-5">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{t.enrolledPractitioners}</p>
                <p className="mt-1.5 font-mono-num text-2xl font-bold text-slate-900 dark:text-white">
                  {overview.metrics.studentsCount}
                </p>
              </div>
              <div className="rounded-xl border nuera-glass p-4 sm:p-5">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{t.publishedCourses}</p>
                <p className="mt-1.5 font-mono-num text-2xl font-bold text-slate-900 dark:text-white">
                  {overview.metrics.coursesCount}
                </p>
              </div>
              <div className="rounded-xl border nuera-glass p-4 sm:p-5">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{t.certificatesIssued}</p>
                <p className="mt-1.5 font-mono-num text-2xl font-bold text-teal-700 dark:text-teal-400">
                  {overview.metrics.certsCount}
                </p>
              </div>
              <div className="rounded-xl border nuera-glass p-4 sm:p-5">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{t.avgQuizScore}</p>
                <p className="mt-1.5 font-mono-num text-2xl font-bold text-slate-900 dark:text-white">
                  {overview.metrics.avgScore}%
                </p>
              </div>
            </div>
          )}

          {/* 2-Column Workspace Infrastructure: Google Drive Vault + Admin Credentials */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            <div className="lg:col-span-5 rounded-2xl border nuera-glass p-4 sm:p-6 flex flex-col justify-between gap-4">
              <div className="space-y-1.5">
                <h2 className="text-base font-bold text-slate-900 dark:text-white">{t.driveVaultTitle}</h2>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  {driveConnected ? t.driveConnectedDesc : t.driveDisconnectedDesc}
                </p>
              </div>
              <button
                type="button"
                onClick={handleConnectDrive}
                className="w-full inline-flex items-center justify-center gap-3 rounded-lg border nuera-glass-subtle px-4 py-2.5 min-h-[44px] text-sm font-semibold text-slate-800 dark:text-white hover:bg-white/80 dark:hover:bg-slate-800/80 transition whitespace-nowrap cursor-pointer"
              >
                <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true" className="shrink-0">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
                <span>{driveConnected ? t.reconnectDrive : t.signInWithGoogle}</span>
              </button>
            </div>

            <form
              onSubmit={handleSaveAdminAccount}
              className="lg:col-span-7 rounded-2xl border nuera-glass p-4 sm:p-6 flex flex-col justify-between gap-4"
            >
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white">{t.adminPassTitle}</h3>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                  {hasSavedAdminPassword ? t.adminPassSavedDesc : t.adminPassUnsetDesc}
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t.adminNameField}
                  </label>
                  <input
                    type="text"
                    value={adminFullName}
                    onChange={(e) => setAdminFullName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-xs text-slate-900 dark:text-white"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t.adminEmailField}
                  </label>
                  <input
                    type="email"
                    dir="ltr"
                    value={adminEmail}
                    onChange={(e) => setAdminEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-xs text-slate-900 dark:text-white"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {hasSavedAdminPassword ? t.newPasswordField : t.setPasswordField}
                  </label>
                  <div className="relative">
                    <input
                      type={showAdminPassword ? 'text' : 'password'}
                      dir="ltr"
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                      minLength={8}
                      placeholder={t.enterPassPlaceholder}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 ps-3 pe-10 py-2 min-h-[42px] text-base sm:text-xs text-slate-900 dark:text-white"
                      required
                    />
                    <button
                      type="button"
                      onClick={() => setShowAdminPassword((prev) => !prev)}
                      aria-label={showAdminPassword ? 'Hide password' : 'Show password'}
                      className="absolute end-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 cursor-pointer"
                    >
                      {showAdminPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingAdminAccount}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg bg-[#081C54] dark:bg-teal-600 px-4 py-2 min-h-[42px] text-xs font-semibold text-white hover:opacity-95 disabled:opacity-50 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5 shrink-0" />
                  <span>{savingAdminAccount ? t.savingBtn : t.saveAdminCreds}</span>
                </button>
              </div>
            </form>
          </div>

          {/* Curriculum Catalog Snapshot */}
          {courses.length > 0 && (
            <div className="rounded-2xl border nuera-glass overflow-hidden">
              <div className="px-4 sm:px-6 py-4 border-b border-slate-200/70 dark:border-slate-800/70 flex items-center justify-between gap-3">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">{t.curriculumSummaryTitle}</h3>
                {onNavigateTab && (
                  <button
                    type="button"
                    onClick={() => onNavigateTab('courses')}
                    className="text-xs font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                  >
                    {t.openCourseStudioBtn}
                  </button>
                )}
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {courses.map((c) => (
                  <div
                    key={c.id}
                    className="px-4 sm:px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">{c.title}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {translateTrack(c.track)} · <span className="font-mono-num">{c.ceCredits}</span> {t.ceCreditsUnit}
                      </p>
                    </div>
                    <div className="flex items-center gap-4 text-xs text-slate-600 dark:text-slate-300 font-mono-num shrink-0">
                      <span>{t.modulesCountLabel(c.modules.length)}</span>
                      <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                      <span>{t.quizzesCountLabel(c.quizzes.length)}</span>
                      {onNavigateTab && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedCourseId(c.id);
                            onNavigateTab('courses');
                          }}
                          className="text-xs font-sans font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                        >
                          {t.editBtn}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Issued Certificates Ledger */}
          <div className="rounded-2xl border nuera-glass overflow-hidden">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200/70 dark:border-slate-800/70">
              <h3 className="text-base font-bold text-slate-900 dark:text-white">{t.recentCertLedger}</h3>
            </div>
            {!overview || overview.recentCerts.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">{t.noFinalCertsIssued}</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[600px] text-start text-sm">
                  <thead className="bg-slate-50 dark:bg-slate-800/50 text-xs text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="px-4 sm:px-6 py-3 font-semibold text-start">{t.tablePractitioner}</th>
                      <th className="px-4 sm:px-6 py-3 font-semibold text-start">{t.tableCourse}</th>
                      <th className="px-4 sm:px-6 py-3 font-semibold text-end whitespace-nowrap">{t.tableScore}</th>
                      <th className="px-4 sm:px-6 py-3 font-semibold text-start whitespace-nowrap">
                        {t.tableVerificationCode}
                      </th>
                      <th className="px-4 sm:px-6 py-3 font-semibold text-end whitespace-nowrap">{t.tableIssued}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {overview.recentCerts.map((c) => (
                      <tr key={c.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="px-4 sm:px-6 py-3.5 font-medium text-slate-900 dark:text-white">
                          {c.student_name} <span className="text-xs text-slate-400 font-mono-num">· {c.student_phone}</span>
                        </td>
                        <td className="px-4 sm:px-6 py-3.5 text-slate-600 dark:text-slate-300">{c.course_title}</td>
                        <td className="px-4 sm:px-6 py-3.5 text-end font-mono-num font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                          {c.score}%
                        </td>
                        <td className="px-4 sm:px-6 py-3.5 font-mono-num text-xs text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {c.verification_code}
                        </td>
                        <td className="px-4 sm:px-6 py-3.5 text-end font-mono-num text-xs text-slate-500 whitespace-nowrap">
                          {formatDate(c.issued_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================== */}
      {/* TAB 2: ORGANIZED COURSE STUDIO             */}
      {/* ========================================== */}
      {activeTab === 'courses' && (
        <div className="space-y-6">
          {/* Course Selector Bar & Create Course Action */}
          <div className="rounded-2xl border nuera-glass p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 min-w-0 flex-1">
              <div className="min-w-0 flex-1">
                <label className="block text-xs font-medium text-slate-500 dark:text-slate-400 mb-1">
                  {t.selectCourseLabel}
                </label>
                <select
                  value={selectedCourse?.id || ''}
                  onChange={(e) => {
                    setSelectedCourseId(e.target.value);
                    setEditingModuleId(null);
                  }}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-sm font-bold text-slate-900 dark:text-white cursor-pointer"
                >
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title} ({c.modules.length} {t.lessonsSuffix} · {c.ceCredits} {t.ceCreditsUnit})
                    </option>
                  ))}
                </select>
              </div>
              {selectedCourse && (
                <div className="text-xs text-slate-600 dark:text-slate-300 sm:pt-5 shrink-0">
                  <span>{translateTrack(selectedCourse.track)}</span>
                  <span aria-hidden="true"> · </span>
                  <span className="font-mono-num font-semibold">
                    {selectedCourse.ceCredits} {t.ceCreditsUnit}
                  </span>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowNewCourseForm((v) => !v)}
              className="w-full lg:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg bg-teal-600 px-4 py-2.5 min-h-[42px] text-xs font-semibold text-white hover:bg-teal-500 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>{t.createCourse}</span>
            </button>
          </div>

          {showNewCourseForm && (
            <form onSubmit={handleCreateCourse} className="rounded-2xl border nuera-glass p-4 sm:p-6 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">{t.newCourseTitle}</h3>
                <button
                  type="button"
                  onClick={() => setShowNewCourseForm(false)}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  {t.closeBtn}
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t.courseTitleLabel}
                  </label>
                  <input
                    type="text"
                    value={courseTitle}
                    onChange={(e) => setCourseTitle(e.target.value)}
                    placeholder={t.courseTitlePlaceholder}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-sm text-slate-900 dark:text-white"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t.ceCreditsLabel}
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    value={courseCredits}
                    onChange={(e) => setCourseCredits(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-sm text-slate-900 dark:text-white font-mono-num"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t.specialtyTrackLabel}
                  </label>
                  <select
                    value={courseTrack}
                    onChange={(e) => setCourseTrack(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-sm text-slate-900 dark:text-white"
                  >
                    {TRACK_OPTIONS.map((trackOpt) => (
                      <option key={trackOpt} value={trackOpt}>
                        {translateTrack(trackOpt)}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    {t.coverArtworkLabel}
                  </label>
                  <select
                    value={courseCover}
                    onChange={(e) => setCourseCover(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-sm text-slate-900 dark:text-white"
                  >
                    {COVER_OPTIONS.map((c) => (
                      <option key={c.path} value={c.path}>
                        {translateCover(c.label)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  {t.courseDescLabel}
                </label>
                <textarea
                  rows={3}
                  value={courseDesc}
                  onChange={(e) => setCourseDesc(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-base sm:text-sm text-slate-900 dark:text-white"
                  required
                />
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowNewCourseForm(false)}
                  className="px-4 py-2 min-h-[40px] rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  {t.cancelBtn}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 min-h-[40px] rounded-lg bg-[#081C54] dark:bg-teal-600 text-xs font-semibold text-white cursor-pointer"
                >
                  {t.publishCourse}
                </button>
              </div>
            </form>
          )}

          {selectedCourse && (
            <div className="space-y-5">
              {/* Studio Section Switcher */}
              <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl border nuera-glass-subtle">
                <button
                  type="button"
                  onClick={() => setStudioSubTab('modules')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[38px] text-xs font-semibold rounded-lg transition whitespace-nowrap shrink-0 cursor-pointer ${
                    studioSubTab === 'modules'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Film className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {t.studioTabModules} ({selectedCourse.modules.length})
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setStudioSubTab('quizzes')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[38px] text-xs font-semibold rounded-lg transition whitespace-nowrap shrink-0 cursor-pointer ${
                    studioSubTab === 'quizzes'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    {t.studioTabQuizzes} ({selectedCourse.quizzes.length})
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setStudioSubTab('certificate')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[38px] text-xs font-semibold rounded-lg transition whitespace-nowrap shrink-0 cursor-pointer ${
                    studioSubTab === 'certificate'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Award className="w-3.5 h-3.5 shrink-0" />
                  <span>{t.studioTabCertificate}</span>
                </button>
              </div>

              {/* SUB-TAB 1: MODULES & DRIVE MEDIA + VIDEO PREVIEW */}
              {studioSubTab === 'modules' && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  {/* Existing Curriculum Modules List */}
                  <div className="lg:col-span-7 min-w-0 rounded-2xl border nuera-glass p-4 sm:p-6 space-y-4">
                    <h3 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white break-words">
                      {t.modulesHeading(selectedCourse.title, selectedCourse.modules.length)}
                    </h3>

                    <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70 border border-slate-200/70 dark:border-slate-800/70 rounded-xl overflow-hidden nuera-glass-subtle">
                      {selectedCourse.modules.map((m) => {
                        const isEditing = editingModuleId === m.id;
                        return (
                          <div key={m.id} className="p-3.5 sm:p-4 space-y-3">
                            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                              <div className="space-y-1 min-w-0">
                                <p className="text-sm font-bold text-slate-900 dark:text-white break-words">
                                  {m.orderIndex}. {m.title}
                                </p>
                                <p className="text-xs text-slate-500 dark:text-slate-400 break-words">
                                  <span className="font-mono-num">
                                    {m.durationMinutes} {t.minUnit}
                                  </span>{' '}
                                  · {t.videoPrefix} {m.driveVideoName || m.driveVideoId || t.clinicalBriefingStream} ·{' '}
                                  {t.materialPrefix} {m.driveMaterialName || m.driveMaterialId || t.noneLabel}
                                </p>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                {m.driveVideoId && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setPreviewModalVideo({
                                        fileId: m.driveVideoId!,
                                        title: `${m.orderIndex}. ${m.title}`,
                                      })
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 px-2.5 py-1.5 min-h-[36px] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                                  >
                                    <Eye className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                                    <span>{t.previewVideoBtn}</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => (isEditing ? setEditingModuleId(null) : startEditingModule(m))}
                                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 min-h-[36px] text-xs font-semibold transition cursor-pointer ${
                                    isEditing
                                      ? 'bg-slate-200 dark:bg-slate-700 text-slate-800 dark:text-white'
                                      : 'text-teal-700 dark:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/50'
                                  }`}
                                  aria-label={`${t.editBtn} ${m.title}`}
                                >
                                  {isEditing ? <X className="w-3.5 h-3.5" /> : <Pencil className="w-3.5 h-3.5" />}
                                  <span>{isEditing ? t.closeBtn : t.editBtn}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfirmAction({
                                      label: t.confirmDeleteModule(m.title),
                                      onConfirm: async () => {
                                        await apiRequest(`/api/admin/modules/${m.id}`, { method: 'DELETE' });
                                        if (editingModuleId === m.id) setEditingModuleId(null);
                                        await loadAll();
                                      },
                                    })
                                  }
                                  className="p-2 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                                  aria-label={t.deleteModuleAria}
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            </div>

                            {isEditing && (
                              <form
                                onSubmit={handleSaveModuleEdit}
                                className="rounded-xl border border-teal-300/70 dark:border-teal-800/70 bg-white/85 dark:bg-slate-900/80 p-3.5 space-y-3"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs font-bold text-teal-800 dark:text-teal-300">
                                    {t.editingModulePrefix(m.orderIndex)}
                                  </span>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-6 gap-2.5">
                                  <div className="sm:col-span-4">
                                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                      {t.moduleTitleLabel}
                                    </label>
                                    <input
                                      type="text"
                                      value={editModTitle}
                                      onChange={(e) => setEditModTitle(e.target.value)}
                                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-base sm:text-sm text-slate-900 dark:text-white"
                                      required
                                    />
                                  </div>
                                  <div className="sm:col-span-1">
                                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                      {t.orderNumLabel}
                                    </label>
                                    <input
                                      type="number"
                                      min={1}
                                      max={200}
                                      value={editModOrder}
                                      onChange={(e) => setEditModOrder(e.target.value)}
                                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-2 text-base sm:text-sm font-mono-num text-slate-900 dark:text-white"
                                      required
                                    />
                                  </div>
                                  <div className="sm:col-span-1">
                                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                      {t.minutesLabel}
                                    </label>
                                    <input
                                      type="number"
                                      min={5}
                                      max={300}
                                      value={editModDuration}
                                      onChange={(e) => setEditModDuration(e.target.value)}
                                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-2 text-base sm:text-sm font-mono-num text-slate-900 dark:text-white"
                                      required
                                    />
                                  </div>
                                </div>

                                <div>
                                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                    {t.objectivesSummaryLabel}
                                  </label>
                                  <textarea
                                    rows={2}
                                    value={editModSummary}
                                    onChange={(e) => setEditModSummary(e.target.value)}
                                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-base sm:text-xs text-slate-900 dark:text-white"
                                  />
                                </div>

                                <div>
                                  <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                    {t.guidelinesCitationsLabel}
                                  </label>
                                  <textarea
                                    rows={2}
                                    value={editModEvidence}
                                    onChange={(e) => setEditModEvidence(e.target.value)}
                                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-base sm:text-xs text-slate-900 dark:text-white"
                                  />
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                  <div className="rounded-xl border nuera-glass-subtle p-3 space-y-2 min-w-0">
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                                      <span className="inline-flex items-center gap-1.5">
                                        <Film className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                                        <span>{t.driveLectureVideo}</span>
                                      </span>
                                      <div className="flex items-center gap-2">
                                        <button
                                          type="button"
                                          onClick={() => setDrivePickerState({ kind: 'video', target: 'edit' })}
                                          className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer shrink-0"
                                        >
                                          <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                                          <span>{t.browseUpload}</span>
                                        </button>
                                        {editModVideoId && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setEditModVideoId('');
                                              setEditModVideoName('');
                                            }}
                                            className="text-[11px] text-rose-600 hover:underline cursor-pointer"
                                          >
                                            {t.clearBtn}
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                    <input
                                      type="text"
                                      dir="ltr"
                                      value={editModVideoId}
                                      onChange={(e) => setEditModVideoId(extractDriveFileIdFromInput(e.target.value))}
                                      placeholder={t.pasteDrivePlaceholder}
                                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 px-2.5 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white"
                                    />
                                    {editModVideoName && (
                                      <p className="text-[11px] text-teal-700 dark:text-teal-400 truncate">
                                        {editModVideoName}
                                      </p>
                                    )}
                                  </div>

                                  <div className="rounded-xl border nuera-glass-subtle p-3 space-y-2 min-w-0">
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                                      <span className="inline-flex items-center gap-1.5">
                                        <FileText className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                                        <span>{t.driveEvidenceMaterial}</span>
                                      </span>
                                      <div className="flex items-center gap-2">
                                        <button
                                          type="button"
                                          onClick={() => setDrivePickerState({ kind: 'material', target: 'edit' })}
                                          className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer shrink-0"
                                        >
                                          <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                                          <span>{t.browseUpload}</span>
                                        </button>
                                        {editModMatId && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setEditModMatId('');
                                              setEditModMatName('');
                                              setEditModMatMime('');
                                            }}
                                            className="text-[11px] text-rose-600 hover:underline cursor-pointer"
                                          >
                                            {t.clearBtn}
                                          </button>
                                        )}
                                      </div>
                                    </div>
                                    <input
                                      type="text"
                                      dir="ltr"
                                      value={editModMatId}
                                      onChange={(e) => setEditModMatId(extractDriveFileIdFromInput(e.target.value))}
                                      placeholder={t.pasteDrivePlaceholder}
                                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 px-2.5 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white"
                                    />
                                    {editModMatName && (
                                      <p className="text-[11px] text-indigo-700 dark:text-indigo-400 truncate">
                                        {editModMatName}
                                      </p>
                                    )}
                                  </div>
                                </div>

                                {/* Admin Video Preview in Edit Module */}
                                {cleanEditVideoId && (
                                  <div className="space-y-2 pt-1">
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                                        <Eye className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                                        <span>{t.uploadedVideoPreview}</span>
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => setShowEditVideoPreview((v) => !v)}
                                        className="text-xs font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                                      >
                                        {showEditVideoPreview ? t.hidePreviewBtn : t.previewVideoBtn}
                                      </button>
                                    </div>
                                    {showEditVideoPreview && (
                                      <AdminVideoPreview
                                        fileId={cleanEditVideoId}
                                        title={editModVideoName || editModTitle || m.title}
                                        localPreviewUrl={localVideoPreviews[cleanEditVideoId]}
                                      />
                                    )}
                                  </div>
                                )}

                                <div className="flex justify-end gap-2 pt-1">
                                  <button
                                    type="button"
                                    onClick={() => setEditingModuleId(null)}
                                    className="px-3.5 py-1.5 min-h-[38px] rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                                  >
                                    {t.cancelBtn}
                                  </button>
                                  <button
                                    type="submit"
                                    disabled={savingModuleEdit}
                                    className="px-4 py-1.5 min-h-[38px] rounded-lg bg-[#081C54] dark:bg-teal-600 text-xs font-semibold text-white hover:opacity-95 disabled:opacity-50 cursor-pointer"
                                  >
                                    {savingModuleEdit ? t.savingBtn : t.saveModuleChanges}
                                  </button>
                                </div>
                              </form>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Right Column: Add Module & Immediate Uploaded Video Preview */}
                  <form
                    onSubmit={handleAddModule}
                    className="lg:col-span-5 min-w-0 rounded-2xl border nuera-glass p-4 sm:p-6 space-y-3.5"
                  >
                    <h4 className="text-base font-bold text-slate-900 dark:text-white">{t.addModuleHeading}</h4>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        type="text"
                        value={modTitle}
                        onChange={(e) => setModTitle(e.target.value)}
                        placeholder={t.moduleTitlePlaceholder}
                        className="sm:col-span-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-sm text-slate-900 dark:text-white"
                        required
                      />
                      <input
                        type="number"
                        value={modDuration}
                        onChange={(e) => setModDuration(e.target.value)}
                        placeholder={t.minutesPlaceholder}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-sm font-mono-num text-slate-900 dark:text-white"
                        required
                      />
                    </div>
                    <textarea
                      rows={2}
                      value={modSummary}
                      onChange={(e) => setModSummary(e.target.value)}
                      placeholder={t.summaryPlaceholder}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-base sm:text-sm text-slate-900 dark:text-white"
                    />
                    <textarea
                      rows={2}
                      value={modEvidence}
                      onChange={(e) => setModEvidence(e.target.value)}
                      placeholder={t.evidencePlaceholder}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-base sm:text-sm text-slate-900 dark:text-white"
                    />

                    <div className="space-y-3">
                      <div className="rounded-xl border nuera-glass-subtle p-3 space-y-2 min-w-0">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                          <span className="inline-flex items-center gap-1.5">
                            <Film className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                            <span>{t.driveLectureVideo}</span>
                          </span>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setDrivePickerState({ kind: 'video', target: 'add' })}
                              className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer shrink-0"
                            >
                              <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                              <span>{t.browseUpload}</span>
                            </button>
                            {modVideoId && (
                              <button
                                type="button"
                                onClick={() => {
                                  setModVideoId('');
                                  setModVideoName('');
                                }}
                                className="text-[11px] text-rose-600 hover:underline cursor-pointer"
                              >
                                {t.clearBtn}
                              </button>
                            )}
                          </div>
                        </div>
                        <input
                          type="text"
                          dir="ltr"
                          value={modVideoId}
                          onChange={(e) => setModVideoId(extractDriveFileIdFromInput(e.target.value))}
                          placeholder={t.driveIdSharePlaceholder}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 px-2.5 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white"
                        />
                        {modVideoName && (
                          <p className="text-[11px] text-teal-700 dark:text-teal-400 truncate">{modVideoName}</p>
                        )}
                      </div>

                      {/* Live Uploaded Video Preview inside Add Module */}
                      {cleanAddVideoId ? (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                              <Eye className="w-3.5 h-3.5 text-teal-600 shrink-0" />
                              <span>{t.uploadedVideoPreview}</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => setShowAddVideoPreview((v) => !v)}
                              className="text-xs font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                            >
                              {showAddVideoPreview ? t.hidePreviewBtn : t.previewVideoBtn}
                            </button>
                          </div>
                          {showAddVideoPreview && (
                            <AdminVideoPreview
                              fileId={cleanAddVideoId}
                              title={modVideoName || modTitle || t.uploadedVideoPreview}
                              localPreviewUrl={localVideoPreviews[cleanAddVideoId]}
                            />
                          )}
                        </div>
                      ) : (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 px-1">{t.noVideoAttachedHint}</p>
                      )}

                      <div className="rounded-xl border nuera-glass-subtle p-3 space-y-2 min-w-0">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                          <span className="inline-flex items-center gap-1.5">
                            <FileText className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                            <span>{t.driveEvidenceMaterial}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => setDrivePickerState({ kind: 'material', target: 'add' })}
                            className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline cursor-pointer shrink-0"
                          >
                            <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                            <span>{t.browseUpload}</span>
                          </button>
                        </div>
                        <input
                          type="text"
                          dir="ltr"
                          value={modMatId}
                          onChange={(e) => setModMatId(extractDriveFileIdFromInput(e.target.value))}
                          placeholder={t.driveIdShareOptPlaceholder}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 px-2.5 py-1.5 text-xs font-mono-num text-slate-900 dark:text-white"
                        />
                        {modMatName && (
                          <p className="text-[11px] text-indigo-700 dark:text-indigo-400 truncate">{modMatName}</p>
                        )}
                      </div>
                    </div>

                    <button
                      type="submit"
                      className="w-full rounded-lg bg-[#081C54] dark:bg-teal-600 px-4 py-2.5 min-h-[42px] text-xs font-semibold text-white hover:opacity-95 cursor-pointer"
                    >
                      {t.addModuleToCourse}
                    </button>
                  </form>
                </div>
              )}

              {/* SUB-TAB 2: QUIZZES & FINAL EXAMS */}
              {studioSubTab === 'quizzes' && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  <div className="lg:col-span-5 min-w-0 rounded-2xl border nuera-glass p-4 sm:p-6 space-y-4">
                    <h3 className="text-base font-bold text-slate-900 dark:text-white">
                      {t.quizzesAndExamsHeading(selectedCourse.quizzes.length)}
                    </h3>
                    <div className="space-y-2">
                      {selectedCourse.quizzes.map((q) => (
                        <div
                          key={q.id}
                          className="flex items-center justify-between gap-3 rounded-xl border nuera-glass-subtle px-4 py-3 text-sm"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-900 dark:text-white break-words">{q.title}</p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">
                              {q.isFinalExam ? t.finalCertificationExam : t.moduleQuiz} · {t.passThresholdPrefix}{' '}
                              {q.passingScore}% · <span className="font-mono-num">{q.questions.length}</span>{' '}
                              {t.questionsLower}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setConfirmAction({
                                label: t.confirmDeleteAssessment(q.title),
                                onConfirm: async () => {
                                  await apiRequest(`/api/admin/quizzes/${q.id}`, { method: 'DELETE' });
                                  await loadAll();
                                },
                              })
                            }
                            className="p-2 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-rose-600 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  <form
                    onSubmit={handleCreateQuiz}
                    className="lg:col-span-7 min-w-0 rounded-2xl border nuera-glass p-4 sm:p-6 space-y-3.5"
                  >
                    <h4 className="text-base font-bold text-slate-900 dark:text-white">{t.buildNewQuizHeading}</h4>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        type="text"
                        value={quizTitle}
                        onChange={(e) => setQuizTitle(e.target.value)}
                        placeholder={t.quizTitlePlaceholder}
                        className="sm:col-span-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-sm text-slate-900 dark:text-white"
                        required
                      />
                      <input
                        type="number"
                        min={50}
                        max={100}
                        value={quizPassScore}
                        onChange={(e) => setQuizPassScore(e.target.value)}
                        placeholder={t.passPercentPlaceholder}
                        className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-sm font-mono-num text-slate-900 dark:text-white"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-4">
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={quizIsFinal}
                          onChange={(e) => setQuizIsFinal(e.target.checked)}
                          className="accent-teal-600"
                        />
                        <span>{t.finalExamCheckbox}</span>
                      </label>
                      {!quizIsFinal && selectedCourse.modules.length > 0 && (
                        <select
                          value={quizModuleId || selectedCourse.modules[0].id}
                          onChange={(e) => setQuizModuleId(e.target.value)}
                          className="w-full sm:w-auto max-w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 px-3 py-1.5 min-h-[38px] text-xs text-slate-900 dark:text-white"
                        >
                          {selectedCourse.modules.map((m) => (
                            <option key={m.id} value={m.id}>
                              {t.moduleSelectOption(m.orderIndex, m.title)}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="rounded-xl border nuera-glass-subtle p-3.5 sm:p-4 space-y-2.5">
                      <input
                        type="text"
                        value={qPrompt}
                        onChange={(e) => setQPrompt(e.target.value)}
                        placeholder={t.questionPromptPlaceholder}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-900/85 px-3 py-2 min-h-[40px] text-base sm:text-xs text-slate-900 dark:text-white"
                      />
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {[
                          { val: qOpt0, set: setQOpt0, idx: 0, label: t.optA },
                          { val: qOpt1, set: setQOpt1, idx: 1, label: t.optB },
                          { val: qOpt2, set: setQOpt2, idx: 2, label: t.optC },
                          { val: qOpt3, set: setQOpt3, idx: 3, label: t.optD },
                        ].map((o) => (
                          <div key={o.idx} className="flex items-center gap-2 min-w-0">
                            <input
                              type="radio"
                              name="correctOption"
                              checked={qCorrect === o.idx}
                              onChange={() => setQCorrect(o.idx)}
                              title={t.markCorrectTitle}
                              className="accent-teal-600 shrink-0"
                            />
                            <input
                              type="text"
                              value={o.val}
                              onChange={(e) => o.set(e.target.value)}
                              placeholder={o.label}
                              className="flex-1 min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-900/85 px-2.5 py-1.5 min-h-[38px] text-base sm:text-xs text-slate-900 dark:text-white"
                            />
                          </div>
                        ))}
                      </div>
                      <input
                        type="text"
                        value={qRationale}
                        onChange={(e) => setQRationale(e.target.value)}
                        placeholder={t.rationalePlaceholder}
                        className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-900/85 px-3 py-2 min-h-[40px] text-base sm:text-xs text-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        onClick={handleAddDraftQuestion}
                        className="w-full sm:w-auto rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-900/85 px-3 py-2 min-h-[40px] text-xs font-semibold text-slate-800 dark:text-slate-100 cursor-pointer"
                      >
                        {t.addQuestionQueued(draftQuestions.length)}
                      </button>
                    </div>

                    <button
                      type="submit"
                      disabled={draftQuestions.length === 0}
                      className="w-full sm:w-auto rounded-lg bg-[#081C54] dark:bg-teal-600 px-4 py-2.5 min-h-[42px] text-xs font-semibold text-white disabled:opacity-50 cursor-pointer"
                    >
                      {t.saveAssessment(draftQuestions.length)}
                    </button>
                  </form>
                </div>
              )}

              {/* SUB-TAB 3: CERTIFICATE DESIGN */}
              {studioSubTab === 'certificate' && certDraft && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  <div className="lg:col-span-5 min-w-0 rounded-2xl border nuera-glass p-4 sm:p-6 space-y-4">
                    <div className="flex items-center gap-2">
                      <Award className="w-5 h-5 text-teal-600 shrink-0" />
                      <h3 className="text-base font-bold text-slate-900 dark:text-white">{t.customCertDesigner}</h3>
                    </div>

                    <form onSubmit={handleSaveCertConfig} className="space-y-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          {t.certTitleLabel}
                        </label>
                        <input
                          type="text"
                          value={certDraft.title}
                          onChange={(e) => setCertDraft({ ...certDraft, title: e.target.value })}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[40px] text-base sm:text-xs text-slate-900 dark:text-white"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                          {t.certSubtitleLabel}
                        </label>
                        <input
                          type="text"
                          value={certDraft.subtitle}
                          onChange={(e) => setCertDraft({ ...certDraft, subtitle: e.target.value })}
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[40px] text-base sm:text-xs text-slate-900 dark:text-white"
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            {t.signatoryNameLabel}
                          </label>
                          <input
                            type="text"
                            value={certDraft.signatoryName}
                            onChange={(e) => setCertDraft({ ...certDraft, signatoryName: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 px-3 py-2 min-h-[40px] text-base sm:text-xs text-slate-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            {t.accreditationCodeLabel}
                          </label>
                          <input
                            type="text"
                            dir="ltr"
                            value={certDraft.accreditationCode}
                            onChange={(e) => setCertDraft({ ...certDraft, accreditationCode: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 px-3 py-2 min-h-[40px] text-base sm:text-xs font-mono-num text-slate-900 dark:text-white"
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            {t.templateLabel}
                          </label>
                          <select
                            value={certDraft.templateStyle}
                            onChange={(e) =>
                              setCertDraft({
                                ...certDraft,
                                templateStyle: e.target.value as CertificateConfig['templateStyle'],
                              })
                            }
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 px-2.5 py-2 min-h-[40px] text-xs text-slate-900 dark:text-white"
                          >
                            <option value="clinical-classic">{t.templateClassic}</option>
                            <option value="modern-ribbon">{t.templateRibbon}</option>
                            <option value="executive-dark">{t.templateExecutive}</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            {t.sealTextLabel}
                          </label>
                          <input
                            type="text"
                            value={certDraft.sealText}
                            onChange={(e) => setCertDraft({ ...certDraft, sealText: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/85 dark:bg-slate-800/85 px-2.5 py-2 min-h-[40px] text-base sm:text-xs text-slate-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                            {t.accentColorLabel}
                          </label>
                          <input
                            type="color"
                            value={certDraft.accentColor}
                            onChange={(e) => setCertDraft({ ...certDraft, accentColor: e.target.value })}
                            className="h-10 w-full rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                          />
                        </div>
                      </div>
                      <button
                        type="submit"
                        className="w-full rounded-lg bg-[#081C54] dark:bg-teal-600 py-2.5 min-h-[42px] text-xs font-semibold text-white cursor-pointer"
                      >
                        {t.saveCertDesign}
                      </button>
                    </form>
                  </div>

                  <div className="lg:col-span-7 min-w-0 rounded-2xl border nuera-glass p-4 sm:p-6 space-y-3">
                    <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">{t.liveGradPreview}</p>
                    <div className="w-full overflow-hidden">
                      <CertificateRenderer
                        config={certDraft}
                        studentName="Dr. Maya Lin, RD"
                        credentialTier="Clinical Dietitian (RD)"
                        courseTitle={selectedCourse.title}
                        track={selectedCourse.track}
                        ceCredits={selectedCourse.ceCredits}
                        score={96}
                        issuedAt={new Date().toISOString()}
                        verificationCode="NUERA-SAMPLE-8F29A1"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ========================================== */}
      {/* TAB 3: ORGANIZED STUDENTS & SEARCH         */}
      {/* ========================================== */}
      {activeTab === 'students' && (
        <div className="space-y-6">
          {/* Students Summary Header + Register New Student Toggle */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 flex-1">
              <div className="rounded-xl border nuera-glass px-3.5 py-2.5">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{t.totalRegisteredLabel}</p>
                <p className="font-mono-num text-lg font-bold text-slate-900 dark:text-white">{studentCounts.total}</p>
              </div>
              <div className="rounded-xl border nuera-glass px-3.5 py-2.5">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">{t.activeStudentsLabel}</p>
                <p className="font-mono-num text-lg font-bold text-emerald-700 dark:text-emerald-400">
                  {studentCounts.active}
                </p>
              </div>
              <div className="rounded-xl border nuera-glass px-3.5 py-2.5">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {t.suspendedStudentsLabel}
                </p>
                <p className="font-mono-num text-lg font-bold text-rose-700 dark:text-rose-400">
                  {studentCounts.suspended}
                </p>
              </div>
              <div className="rounded-xl border nuera-glass px-3.5 py-2.5">
                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {t.missingGmailCountLabel}
                </p>
                <p className="font-mono-num text-lg font-bold text-amber-700 dark:text-amber-400">
                  {studentCounts.missingGmail}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowRegisterForm((v) => !v)}
              className="w-full md:w-auto inline-flex items-center justify-center gap-2 rounded-lg bg-[#081C54] dark:bg-teal-600 px-4 py-2.5 min-h-[44px] text-xs font-semibold text-white hover:opacity-95 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {showRegisterForm ? <X className="w-4 h-4 shrink-0" /> : <UserPlus className="w-4 h-4 shrink-0" />}
              <span>{showRegisterForm ? t.hideRegisterFormBtn : t.registerStudentToggleBtn}</span>
            </button>
          </div>

          {/* Collapsible Register New Student Form */}
          {(showRegisterForm || students.length === 0) && (
            <form onSubmit={handleCreateStudent} className="rounded-2xl border nuera-glass p-4 sm:p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <UserPlus className="w-5 h-5 text-teal-600 shrink-0" />
                  <div>
                    <h3 className="text-base font-bold text-slate-900 dark:text-white">{t.registerNewStudent}</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{t.registerNewStudentDesc}</p>
                  </div>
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
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-sm text-slate-900 dark:text-white"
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
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-sm font-mono-num text-slate-900 dark:text-white"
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
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-sm text-slate-900 dark:text-white"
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
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[42px] text-base sm:text-sm text-slate-900 dark:text-white"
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
                {students.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowRegisterForm(false)}
                    className="px-4 py-2 min-h-[40px] rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                  >
                    {t.cancelBtn}
                  </button>
                )}
                <button
                  type="submit"
                  className="rounded-lg bg-[#081C54] dark:bg-teal-600 px-5 py-2 min-h-[40px] text-xs font-semibold text-white hover:opacity-95 cursor-pointer"
                >
                  {t.createStudentAccount}
                </button>
              </div>
            </form>
          )}

          {/* Newly Generated Credentials Callout */}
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

          {/* Master-Detail Directory + Permissions Workspace */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left: Searchable Registered Students Directory */}
            <div className="lg:col-span-5 min-w-0 rounded-2xl border nuera-glass overflow-hidden">
              <div className="p-4 border-b border-slate-200/70 dark:border-slate-800/70 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Users className="w-4 h-4 text-teal-600 shrink-0" />
                    <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">
                      {t.studentDirectoryHeading(filteredStudents.length)}
                    </h3>
                  </div>
                </div>

                {/* Live Search Box: Name/Username, Phone, or Gmail */}
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={studentSearch}
                    onChange={(e) => setStudentSearch(e.target.value)}
                    placeholder={t.studentSearchPlaceholder}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white/90 dark:bg-slate-800/90 ps-9 pe-14 py-2 min-h-[42px] text-base sm:text-xs text-slate-900 dark:text-white"
                  />
                  {studentSearch && (
                    <button
                      type="button"
                      onClick={() => setStudentSearch('')}
                      className="absolute end-2 top-1/2 -translate-y-1/2 px-2 py-1 text-[11px] font-semibold text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                    >
                      {t.clearSearchBtn}
                    </button>
                  )}
                </div>

                {/* Status Filter Segmented Bar */}
                <div className="grid grid-cols-3 gap-1 p-1 rounded-lg border nuera-glass-subtle">
                  {(
                    [
                      { id: 'all', label: `${t.filterAll} (${studentCounts.total})` },
                      { id: 'active', label: `${t.statusActive} (${studentCounts.active})` },
                      { id: 'suspended', label: `${t.statusSuspended} (${studentCounts.suspended})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setStudentStatusFilter(tab.id)}
                      className={`py-1.5 px-2 min-h-[34px] text-[11px] font-semibold rounded-md transition truncate cursor-pointer ${
                        studentStatusFilter === tab.id
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              {students.length === 0 ? (
                <p className="text-sm text-slate-500 py-10 px-4 text-center">{t.noStudentsYet}</p>
              ) : filteredStudents.length === 0 ? (
                <div className="py-10 px-4 text-center space-y-3">
                  <p className="text-sm text-slate-600 dark:text-slate-300">{t.noMatchingStudents}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setStudentSearch('');
                      setStudentStatusFilter('all');
                    }}
                    className="rounded-lg border nuera-glass-subtle px-3 py-1.5 text-xs font-semibold text-teal-700 dark:text-teal-400 cursor-pointer"
                  >
                    {t.clearSearchBtn}
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-200/70 dark:divide-slate-800/70 max-h-[620px] overflow-y-auto">
                  {filteredStudents.map((s) => {
                    const isSelected = selectedStudent?.id === s.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSelectedStudentId(s.id)}
                        className={`w-full text-start px-4 py-3.5 transition flex items-start justify-between gap-3 cursor-pointer ${
                          isSelected
                            ? 'bg-teal-500/12 dark:bg-teal-500/18'
                            : 'hover:bg-white/60 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <p className="text-sm font-bold text-slate-900 dark:text-white truncate">{s.fullName}</p>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-slate-600 dark:text-slate-400">
                            <span className="inline-flex items-center gap-1 font-mono-num" dir="ltr">
                              <Phone className="w-3 h-3 shrink-0" />
                              {s.phone}
                            </span>
                            <span className="inline-flex items-center gap-1 min-w-0 truncate" dir="ltr">
                              <Mail className="w-3 h-3 shrink-0" />
                              <span className={s.email ? 'truncate' : 'text-amber-700 dark:text-amber-400'}>
                                {s.email || t.missingGmailShort}
                              </span>
                            </span>
                          </div>
                        </div>

                        <div className="text-end shrink-0 space-y-1">
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                              s.status === 'active'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-rose-700 dark:text-rose-400'
                            }`}
                          >
                            {s.status === 'active' ? (
                              <UserCheck className="w-3 h-3 shrink-0" />
                            ) : (
                              <UserX className="w-3 h-3 shrink-0" />
                            )}
                            <span>{translateStatus(s.status)}</span>
                          </span>
                          <p className="text-[11px] font-mono-num text-slate-500 dark:text-slate-400">
                            {t.modulesUnlockedShort(s.unlockedModuleIds.length, totalCurriculumModules)}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Right: Selected Student Profile, Credentials & Module Access Matrix */}
            <div className="lg:col-span-7 min-w-0">
              {selectedStudent ? (
                <div className="rounded-2xl border nuera-glass p-4 sm:p-6 space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200/70 dark:border-slate-800/70">
                    <div className="min-w-0 space-y-1">
                      <h4 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white break-words">
                        {selectedStudent.fullName}
                      </h4>
                      <p className="text-xs text-slate-500 dark:text-slate-400 break-words">
                        {t.usernamePrefix} <span className="font-mono-num">{selectedStudent.phone}</span>
                        {selectedStudent.email ? ` · ${t.gmailPrefix} ${selectedStudent.email}` : ''} ·{' '}
                        {translateTier(selectedStudent.credentialTier)} · {t.statusPrefix}{' '}
                        <span
                          className={
                            selectedStudent.status === 'active'
                              ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                              : 'font-semibold text-rose-700 dark:text-rose-400'
                          }
                        >
                          {translateStatus(selectedStudent.status)}
                        </span>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleResetStudentCreds(selectedStudent.id)}
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 min-h-[38px] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-white/80 dark:hover:bg-slate-800/80 cursor-pointer"
                      >
                        <KeyRound className="w-3.5 h-3.5 shrink-0" />
                        <span>{t.rotatePassword}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmAction({
                            label:
                              selectedStudent.status === 'active'
                                ? t.confirmSuspendStudent(selectedStudent.fullName)
                                : t.confirmReactivateStudent(selectedStudent.fullName),
                            onConfirm: async () => {
                              await apiRequest(`/api/admin/students/${selectedStudent.id}/status`, {
                                method: 'PATCH',
                                body: JSON.stringify({
                                  status: selectedStudent.status === 'active' ? 'suspended' : 'active',
                                }),
                              });
                              await loadAll();
                            },
                          })
                        }
                        className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-200 dark:border-rose-900 px-3 py-2 min-h-[38px] text-xs font-semibold text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 cursor-pointer"
                      >
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                        <span>{selectedStudent.status === 'active' ? t.suspendBtn : t.activateBtn}</span>
                      </button>
                    </div>
                  </div>

                  {/* Credentials + Linked Gmail Side-by-Side */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="rounded-xl border border-slate-200/80 dark:border-slate-800/80 bg-white/60 dark:bg-slate-900/50 p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                          {t.assignedSecurityPass}
                        </p>
                        {selectedStudent.assignedPassword ? (
                          <div className="space-y-0.5">
                            <p
                              dir="ltr"
                              className="font-mono-num text-sm font-bold text-slate-900 dark:text-teal-300 break-all select-all text-start"
                            >
                              {selectedStudent.assignedPassword}
                            </p>
                            {selectedStudent.passwordUpdatedAt && (
                              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                {t.pwUpdatedAtPrefix}: {formatDate(selectedStudent.passwordUpdatedAt)}
                              </p>
                            )}
                          </div>
                        ) : (
                          <p className="text-xs text-slate-500 dark:text-slate-400">{t.legacyPassHint}</p>
                        )}
                      </div>

                      {selectedStudent.assignedPassword && (
                        <button
                          type="button"
                          onClick={() =>
                            copyStudentPassword(selectedStudent.id, selectedStudent.assignedPassword!)
                          }
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 px-3 py-2 min-h-[38px] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 shrink-0 cursor-pointer"
                        >
                          {copiedStudentPassId === selectedStudent.id ? (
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
                      onSubmit={handleSaveStudentEmail}
                      className="rounded-xl border border-slate-200/80 dark:border-slate-800/80 bg-white/60 dark:bg-slate-900/50 p-3.5 space-y-2"
                    >
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300">
                        {t.linkedGmailHeader}
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="email"
                          dir="ltr"
                          value={editStudentEmail}
                          onChange={(e) => setEditStudentEmail(e.target.value)}
                          placeholder={t.gmailOptPlaceholder}
                          className="flex-1 min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 min-h-[38px] text-base sm:text-xs text-slate-900 dark:text-white"
                          required
                        />
                        <button
                          type="submit"
                          disabled={savingStudentEmail}
                          className="inline-flex items-center justify-center rounded-lg border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 px-3 py-2 min-h-[38px] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 disabled:opacity-50 shrink-0 cursor-pointer"
                        >
                          {savingStudentEmail ? t.savingBtn : t.saveGmailBtn}
                        </button>
                      </div>
                      {!selectedStudent.email && (
                        <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                          {t.missingGmailWarning}
                        </p>
                      )}
                    </form>
                  </div>

                  {/* Module-by-Module Unlock Matrix */}
                  <div className="space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-bold text-slate-700 dark:text-slate-200">{t.explicitModulePerms}</p>
                      <button
                        type="button"
                        onClick={handleSyncSelectedStudentDrive}
                        disabled={syncingDriveAcl || !selectedStudent.email}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-teal-300 dark:border-teal-700 bg-teal-50/70 dark:bg-teal-950/40 px-3 py-1.5 min-h-[34px] text-xs font-semibold text-teal-800 dark:text-teal-300 hover:bg-teal-100/80 dark:hover:bg-teal-900/50 disabled:opacity-50 cursor-pointer"
                      >
                        <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                        <span>{syncingDriveAcl ? t.syncingDriveBtn : t.syncDriveSharingBtn}</span>
                      </button>
                    </div>
                    {courses.map((course) => {
                      const allIds = course.modules.map((m) => m.id);
                      const unlockedInCourse = allIds.filter((id) =>
                        selectedStudent.unlockedModuleIds.includes(id)
                      ).length;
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
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleToggleModuleUnlock(selectedStudent.id, allIds, true)}
                                className="text-xs font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                              >
                                {t.unlockAll}
                              </button>
                              <span className="text-slate-300">|</span>
                              <button
                                type="button"
                                onClick={() => handleToggleModuleUnlock(selectedStudent.id, allIds, false)}
                                className="text-xs font-semibold text-slate-500 hover:underline cursor-pointer"
                              >
                                {t.lockAll}
                              </button>
                            </div>
                          </div>

                          <div className="divide-y divide-slate-200/60 dark:divide-slate-800/70">
                            {course.modules.map((mod) => {
                              const isUnlocked = selectedStudent.unlockedModuleIds.includes(mod.id);
                              return (
                                <div key={mod.id} className="flex items-center justify-between gap-3 px-3.5 sm:px-4 py-2.5">
                                  <span className="text-xs text-slate-800 dark:text-slate-200 min-w-0 break-words">
                                    {mod.orderIndex}. {mod.title}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleToggleModuleUnlock(selectedStudent.id, [mod.id], !isUnlocked)
                                    }
                                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 min-h-[36px] text-xs font-semibold transition shrink-0 cursor-pointer ${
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
              ) : (
                <div className="rounded-2xl border nuera-glass p-10 text-center text-sm text-slate-500">
                  {t.noStudentsYet}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'forum' && <CommunityForum user={user} />}

      <DriveBrowserModal
        isOpen={drivePickerState !== null}
        onClose={() => setDrivePickerState(null)}
        filterKind={drivePickerState?.kind || 'video'}
        onSelectFile={(file: DriveFileItem, localPreviewUrl?: string) => {
          if (!drivePickerState) return;
          if (localPreviewUrl) {
            setLocalVideoPreviews((prev) => ({ ...prev, [file.id]: localPreviewUrl }));
          }
          if (drivePickerState.target === 'edit') {
            if (drivePickerState.kind === 'video') {
              setEditModVideoId(file.id);
              setEditModVideoName(file.name);
              setShowEditVideoPreview(true);
            } else {
              setEditModMatId(file.id);
              setEditModMatName(file.name);
              setEditModMatMime(file.mimeType);
            }
          } else {
            if (drivePickerState.kind === 'video') {
              setModVideoId(file.id);
              setModVideoName(file.name);
              setShowAddVideoPreview(true);
            } else {
              setModMatId(file.id);
              setModMatName(file.name);
              setModMatMime(file.mimeType);
            }
          }
        }}
      />

      {/* Admin Module Video Preview Modal */}
      {previewModalVideo &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            dir={isRtl ? 'rtl' : 'ltr'}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/70 backdrop-blur-md p-3 sm:p-6"
          >
            <div className="w-full max-w-3xl rounded-2xl border nuera-glass shadow-2xl overflow-hidden">
              <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3.5 border-b border-slate-200/70 dark:border-slate-800/70">
                <div className="min-w-0">
                  <p className="text-[11px] font-semibold text-teal-700 dark:text-teal-400">
                    {t.videoPreviewModalTitle}
                  </p>
                  <h4 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white truncate">
                    {previewModalVideo.title}
                  </h4>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewModalVideo(null)}
                  className="flex items-center justify-center min-h-[38px] min-w-[38px] p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  aria-label={t.closePreviewBtn}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-3 sm:p-5 bg-slate-950/90">
                <AdminVideoPreview
                  fileId={previewModalVideo.fileId}
                  title={previewModalVideo.title}
                  localPreviewUrl={localVideoPreviews[previewModalVideo.fileId]}
                />
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Explicit Confirmation Modal */}
      {confirmAction &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            dir={isRtl ? 'rtl' : 'ltr'}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/60 backdrop-blur-md p-4"
          >
            <div className="w-full max-w-sm max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-2xl border nuera-glass p-6 space-y-4 shadow-2xl">
              <h4 className="text-base font-bold text-slate-900 dark:text-white">{t.confirmActionTitle}</h4>
              <p className="text-sm text-slate-600 dark:text-slate-300">{confirmAction.label}</p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="px-4 py-2 min-h-[42px] rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold cursor-pointer"
                >
                  {t.cancelBtn}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const fn = confirmAction.onConfirm;
                    setConfirmAction(null);
                    await fn();
                  }}
                  className="px-4 py-2 min-h-[42px] rounded-lg bg-rose-600 text-xs font-semibold text-white hover:bg-rose-500 cursor-pointer"
                >
                  {t.confirmBtn}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
