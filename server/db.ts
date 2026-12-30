import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cert, getApp, getApps, initializeApp, type App, type ServiceAccount } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

export type FirebaseCredentialMode = 'service-account-json' | 'env-fields' | 'adc-fallback' | 'error';

function stripOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function normalizePrivateKey(raw: string): string {
  return stripOuterQuotes(raw).replace(/\\n/g, '\n').replace(/\r\n/g, '\n').trim();
}

function loadFileFirebaseConfig(): Partial<FirebaseAppletConfig> {
  const candidates = [path.resolve(process.cwd(), 'firebase-applet-config.json')];
  try {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(path.resolve(moduleDir, '../firebase-applet-config.json'));
  } catch {
    // Ignore if import.meta.url is unavailable
  }

  for (const configPath of candidates) {
    try {
      if (fs.existsSync(configPath)) {
        return JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseAppletConfig;
      }
    } catch {
      // Continue trying remaining candidates
    }
  }
  return {};
}

function parseServiceAccountJson(rawJsonEnv: string): ServiceAccount {
  const unwrapped = stripOuterQuotes(rawJsonEnv);
  let candidate = unwrapped.startsWith('{')
    ? unwrapped
    : Buffer.from(unwrapped, 'base64').toString('utf8').trim();

  // Handle accidental double-encoded JSON string or literal newlines inside JSON values
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(candidate) as Record<string, unknown>;
  } catch {
    const repaired = candidate.replace(/\r?\n/g, '\\n');
    try {
      parsed = JSON.parse(repaired) as Record<string, unknown>;
    } catch {
      throw new Error(
        'FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON or base64-encoded JSON. Copy the entire downloaded Firebase service account JSON file (from { to }) without extra quotes.'
      );
    }
  }

  const projectId =
    typeof parsed.project_id === 'string'
      ? parsed.project_id
      : typeof parsed.projectId === 'string'
        ? parsed.projectId
        : '';
  const clientEmail =
    typeof parsed.client_email === 'string'
      ? parsed.client_email
      : typeof parsed.clientEmail === 'string'
        ? parsed.clientEmail
        : '';
  const rawPrivateKey =
    typeof parsed.private_key === 'string'
      ? parsed.private_key
      : typeof parsed.privateKey === 'string'
        ? parsed.privateKey
        : '';

  if (!projectId || !clientEmail || !rawPrivateKey) {
    throw new Error(
      'FIREBASE_SERVICE_ACCOUNT_JSON is missing required fields (project_id, client_email, or private_key).'
    );
  }

  return {
    projectId: projectId.trim(),
    clientEmail: clientEmail.trim(),
    privateKey: normalizePrivateKey(rawPrivateKey),
  };
}

function initializeFirebaseAdmin(): {
  app: App | null;
  db: Firestore | null;
  mode: FirebaseCredentialMode;
  error: string | null;
} {
  try {
    const fileConfig = loadFileFirebaseConfig();
    let serviceAccount: ServiceAccount | null = null;
    let mode: FirebaseCredentialMode = 'adc-fallback';

    const rawJsonEnv = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
    const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
    const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY?.trim();

    if (rawJsonEnv) {
      serviceAccount = parseServiceAccountJson(rawJsonEnv);
      mode = 'service-account-json';
    } else if (clientEmail && rawPrivateKey) {
      const projectId = process.env.FIREBASE_PROJECT_ID?.trim() || fileConfig.projectId || '';
      if (!projectId) {
        throw new Error(
          'FIREBASE_PROJECT_ID is required when using FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY.'
        );
      }
      serviceAccount = {
        projectId: stripOuterQuotes(projectId),
        clientEmail: stripOuterQuotes(clientEmail),
        privateKey: normalizePrivateKey(rawPrivateKey),
      };
      mode = 'env-fields';
    }

    const resolvedProjectId =
      process.env.FIREBASE_PROJECT_ID?.trim() ||
      serviceAccount?.projectId ||
      fileConfig.projectId ||
      '';

    const resolvedDatabaseId =
      process.env.FIRESTORE_DATABASE_ID?.trim() || fileConfig.firestoreDatabaseId || '(default)';

    if (!resolvedProjectId) {
      throw new Error(
        'Missing Firebase project ID. Include firebase-applet-config.json or set FIREBASE_PROJECT_ID.'
      );
    }

    const app = getApps().length
      ? getApp()
      : initializeApp(
          serviceAccount
            ? {
                credential: cert(serviceAccount),
                projectId: resolvedProjectId,
              }
            : {
                projectId: resolvedProjectId,
              }
        );

    const db =
      resolvedDatabaseId && resolvedDatabaseId !== '(default)'
        ? getFirestore(app, resolvedDatabaseId)
        : getFirestore(app);

    return { app, db, mode, error: null };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg =
      rawMsg.includes('FIREBASE_') || rawMsg.includes('Missing Firebase')
        ? rawMsg
        : `Firebase Admin initialization failed: ${rawMsg}`;
    console.error('[firebase-admin init error]', safeMsg);
    return { app: null, db: null, mode: 'error', error: safeMsg };
  }
}

const initResult = initializeFirebaseAdmin();

export const firebaseCredentialMode: FirebaseCredentialMode = initResult.mode;
export const firebaseInitError: string | null = initResult.error;
export const firebaseReady: boolean = Boolean(initResult.app && initResult.db && !initResult.error);

export const adminApp = initResult.app as App;
export const firestore = initResult.db as Firestore;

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
  notifications: 'notifications',
  pushSubscriptions: 'push_subscriptions',
  chatThreads: 'chat_threads',
  chatMessages: 'chat_messages',
} as const;

export interface AdminPermissions {
  manageCourses: boolean;
  manageStudents: boolean;
  manageAnnouncements: boolean;
  manageForum: boolean;
  viewChat: boolean;
}

export const ALL_ADMIN_PERMISSIONS: AdminPermissions = {
  manageCourses: true,
  manageStudents: true,
  manageAnnouncements: true,
  manageForum: true,
  viewChat: true,
};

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
  return (
    code === 7 ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('Missing or insufficient permissions')
  );
}

export function isFirestoreCredentialError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const msg = String((err as { message?: unknown }).message || '');
  return (
    msg.includes('Could not load the default credentials') ||
    msg.includes('Unable to detect a Project Id') ||
    msg.includes('DECODER routines') ||
    msg.includes('PEM routines') ||
    msg.includes('invalid_grant') ||
    msg.includes('Failed to parse private key') ||
    msg.includes('FIREBASE_SERVICE_ACCOUNT_JSON') ||
    msg.includes('FIREBASE_PROJECT_ID')
  );
}
