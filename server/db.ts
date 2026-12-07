import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseAppletConfig;

export const adminApp = getApps().length
  ? getApp()
  : initializeApp({
      projectId: firebaseConfig.projectId,
    });

export const firestore =
  firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
    ? getFirestore(adminApp, firebaseConfig.firestoreDatabaseId)
    : getFirestore(adminApp);

export const COLLECTIONS = {
  adminAuth: 'admin_auth',
  serverConfig: 'server_config',
  admins: 'admins',
  students: 'students',
  sessions: 'sessions',
  courses: 'courses',
  modules: 'modules',
  studentModuleUnlocks: 'student_module_unlocks',
  moduleCompletions: 'module_completions',
  quizzes: 'quizzes',
  quizAttempts: 'quiz_attempts',
  certificates: 'certificates',
  forumPosts: 'forum_posts',
  forumReplies: 'forum_replies',
} as const;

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

let cachedVaultKey: Buffer | null = null;

export async function getCredentialVaultKey(): Promise<Buffer> {
  if (cachedVaultKey) return cachedVaultKey;
  const envSecret = process.env.CREDENTIAL_VAULT_SECRET?.trim();
  if (envSecret) {
    cachedVaultKey = crypto.createHash('sha256').update(envSecret).digest();
    return cachedVaultKey;
  }

  const docRef = firestore.collection(COLLECTIONS.serverConfig).doc('credential_vault_key');
  const snap = await docRef.get();
  const existing = snap.exists ? (snap.data()?.value as string | undefined) : undefined;
  if (existing && /^[0-9a-f]{64}$/i.test(existing)) {
    cachedVaultKey = Buffer.from(existing, 'hex');
    return cachedVaultKey;
  }

  const generated = crypto.randomBytes(32).toString('hex');
  await docRef.set({ value: generated });
  cachedVaultKey = Buffer.from(generated, 'hex');
  return cachedVaultKey;
}

export function isFirestorePermissionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  const msg = String((err as { message?: unknown }).message || '');
  return code === 7 || msg.includes('PERMISSION_DENIED') || msg.includes('Missing or insufficient permissions');
}
