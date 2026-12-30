export type UserRole = 'admin' | 'student';

export type StudentPageKey = 'courses' | 'certifications' | 'forum' | 'profile';

export interface AdminPermissions {
  manageCourses: boolean;
  manageStudents: boolean;
  manageAnnouncements: boolean;
  manageForum: boolean;
  viewChat: boolean;
}

export interface AuthUser {
  id: string;
  role: UserRole;
  fullName: string;
  username: string; // email for Admin, phone number for Student
  credentialTier: string;
  isOwner?: boolean;
  permissions?: AdminPermissions;
  lockedPages?: StudentPageKey[];
}

export interface CertificateConfig {
  title: string;
  subtitle: string;
  signatoryName: string;
  signatoryTitle: string;
  accreditationCode: string;
  accentColor: string;
  sealText: string;
  templateStyle: 'clinical-classic' | 'modern-ribbon' | 'executive-dark';
}

export interface CourseModule {
  id: string;
  courseId: string;
  orderIndex: number;
  title: string;
  summary?: string;
  evidenceNotes?: string;
  hasVideo?: boolean;
  driveVideoId?: string;
  driveVideoName?: string;
  hasMaterial?: boolean;
  driveMaterialId?: string;
  driveMaterialName?: string;
  driveMaterialMime?: string;
  durationMinutes: number;
  locked?: boolean;
  completed?: boolean;
}

export interface QuizQuestion {
  id: string;
  prompt: string;
  options: string[];
  correctIndex?: number;
  rationale?: string;
}

export interface CourseQuiz {
  id: string;
  courseId: string;
  moduleId: string | null;
  isFinalExam: boolean;
  title: string;
  passingScore: number;
  locked?: boolean;
  questionCount?: number;
  questions: QuizQuestion[];
  bestScore?: number | null;
  passed?: boolean;
}

export interface Course {
  id: string;
  title: string;
  track: string;
  description: string;
  ceCredits: number;
  coverImage: string;
  certificateConfig: CertificateConfig;
  isPublished?: boolean;
  totalModules?: number;
  unlockedModules?: number;
  completedModules?: number;
  modules: CourseModule[];
  quizzes: CourseQuiz[];
}

export interface StudentAccount {
  id: string;
  fullName: string;
  phone: string;
  email?: string | null;
  credentialTier: string;
  assignedPassword?: string | null;
  passwordUpdatedAt?: string | null;
  status: 'active' | 'suspended';
  createdAt: string;
  unlockedModuleIds: string[];
  lockedPages?: StudentPageKey[];
}

export interface StudentProfileData {
  id: string;
  fullName: string;
  phone: string;
  email: string | null;
  credentialTier: string;
  status: 'active' | 'suspended';
  createdAt: string | null;
  passwordUpdatedAt: string | null;
  role: UserRole;
}

export interface ModuleCompletionRecord {
  moduleId: string;
  completedAt: string;
}

export interface QuizAttemptSummary {
  quizId: string;
  courseId: string;
  score: number;
  passed: boolean;
  submittedAt: string;
}

export interface CertificateRecord {
  id: string;
  verificationCode: string;
  courseId: string;
  courseTitle: string;
  track: string;
  ceCredits: number;
  score: number;
  issuedAt: string;
  studentName: string;
  studentUsername: string;
  credentialTier: string;
  certificateConfig: CertificateConfig;
}

export interface ForumReply {
  id: string;
  postId: string;
  authorId: string;
  authorName: string;
  authorRole: UserRole;
  authorCredential: string;
  body: string;
  createdAt: string;
}

export interface ForumPost {
  id: string;
  authorId: string;
  authorName: string;
  authorRole: UserRole;
  authorCredential: string;
  category: string;
  title: string;
  body: string;
  isPinned: boolean;
  createdAt: string;
  replies: ForumReply[];
}

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
}

export interface ManagedAdminAccount {
  id: string;
  fullName: string;
  username: string;
  email: string;
  credentialTier: string;
  status: 'active' | 'suspended';
  isOwner: boolean;
  permissions: AdminPermissions;
  createdAt: string;
}

export interface AppNotification {
  id: string;
  type: 'course' | 'module_unlock' | 'offer' | 'announcement' | 'chat' | 'achievement' | 'system';
  title: string;
  body: string;
  linkTab: string | null;
  read: boolean;
  createdAt: string;
}

export interface ChatThread {
  id: string;
  studentId: string;
  studentName: string;
  studentPhone: string;
  studentTier: string;
  lastMessage: string;
  lastSenderRole: UserRole;
  lastMessageAt: string;
  unreadForAdmin: number;
  unreadForStudent: number;
}

export interface ChatMessage {
  id: string;
  threadId: string;
  senderId: string;
  senderRole: UserRole;
  senderName: string;
  body: string;
  createdAt: string;
}
