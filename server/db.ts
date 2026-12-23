import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cert, getApp, getApps, initializeApp, type AppOptions } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

function loadFirebaseConfig(): FirebaseAppletConfig {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(moduleDir, '../firebase-applet-config.json'),
    path.resolve(moduleDir, './firebase-applet-config.json'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return JSON.parse(fs.readFileSync(candidate, 'utf8')) as FirebaseAppletConfig;
    }
  }
  return {
    projectId: process.env.FIREBASE_PROJECT_ID?.trim() || 'gen-lang-client-0581803929',
    firestoreDatabaseId:
      process.env.FIRESTORE_DATABASE_ID?.trim() || 'ai-studio-nuera-60cb236b-9755-40cf-9a72-8648408962a6',
  };
}

const firebaseConfig = loadFirebaseConfig();

function buildAdminOptions(): AppOptions {
  const options: AppOptions = {
    projectId: firebaseConfig.projectId,
  };

  const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim();
  if (rawServiceAccount) {
    try {
      const parsed = JSON.parse(rawServiceAccount) as {
        project_id?: string;
        client_email?: string;
        private_key?: string;
      };
      if (parsed.client_email && parsed.private_key) {
        options.credential = cert({
          projectId: parsed.project_id || firebaseConfig.projectId,
          clientEmail: parsed.client_email,
          privateKey: parsed.private_key.replace(/\\n/g, '\n'),
        });
      }
    } catch {
      console.warn('Invalid FIREBASE_SERVICE_ACCOUNT_KEY JSON; falling back to default credentials.');
    }
  }

  return options;
}

export const adminApp = getApps().length ? getApp() : initializeApp(buildAdminOptions());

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

export function isMissingCredentialsError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const msg = String((err as { message?: unknown }).message || '');
  return (
    msg.includes('Could not load the default credentials') ||
    msg.includes('Unable to detect a Project Id') ||
    msg.includes('UNAUTHENTICATED')
  );
}
