import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cert, getApp, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

interface FirebaseAppletConfig {
  projectId: string;
  firestoreDatabaseId?: string;
}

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

function loadFileFirebaseConfig(): Partial<FirebaseAppletConfig> {
  const candidates = [path.resolve(process.cwd(), 'firebase-applet-config.json')];
  try {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(path.resolve(moduleDir, '../firebase-applet-config.json'));
  } catch {
    // Ignore if import.meta.url is unavailable
  }

  for (const configPath of candidates) {
    if (fs.existsSync(configPath)) {
      return JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseAppletConfig;
    }
  }
  return {};
}

function loadServiceAccountFromEnv(): ServiceAccount | null {
  const rawJsonEnv = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJsonEnv) {
    const unwrapped = stripOuterQuotes(rawJsonEnv);
    let parsed: Record<string, unknown>;
    try {
      const candidate = unwrapped.startsWith('{')
        ? unwrapped
        : Buffer.from(unwrapped, 'base64').toString('utf8');
      parsed = JSON.parse(candidate) as Record<string, unknown>;
    } catch {
      throw new Error(
        'FIREBASE_SERVICE_ACCOUNT_JSON is not valid JSON or base64-encoded JSON. Paste the exact contents of your Firebase service account JSON file.'
      );
    }

    const projectId = typeof parsed.project_id === 'string' ? parsed.project_id : typeof parsed.projectId === 'string' ? parsed.projectId : '';
    const clientEmail = typeof parsed.client_email === 'string' ? parsed.client_email : typeof parsed.clientEmail === 'string' ? parsed.clientEmail : '';
    const rawPrivateKey = typeof parsed.private_key === 'string' ? parsed.private_key : typeof parsed.privateKey === 'string' ? parsed.privateKey : '';

    if (!projectId || !clientEmail || !rawPrivateKey) {
      throw new Error(
        'FIREBASE_SERVICE_ACCOUNT_JSON is missing required fields (project_id, client_email, or private_key).'
      );
    }

    return {
      projectId,
      clientEmail,
      privateKey: rawPrivateKey.replace(/\\n/g, '\n'),
    };
  }

  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY?.trim();
  if (clientEmail && rawPrivateKey) {
    const projectId =
      process.env.FIREBASE_PROJECT_ID?.trim() || loadFileFirebaseConfig().projectId || '';
    if (!projectId) {
      throw new Error(
        'FIREBASE_PROJECT_ID is required when using FIREBASE_CLIENT_EMAIL and FIREBASE_PRIVATE_KEY.'
      );
    }
    return {
      projectId: stripOuterQuotes(projectId),
      clientEmail: stripOuterQuotes(clientEmail),
      privateKey: stripOuterQuotes(rawPrivateKey).replace(/\\n/g, '\n'),
    };
  }

  return null;
}

const fileConfig = loadFileFirebaseConfig();
const serviceAccount = loadServiceAccountFromEnv();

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

export const adminApp = getApps().length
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

export const firestore =
  resolvedDatabaseId && resolvedDatabaseId !== '(default)'
    ? getFirestore(adminApp, resolvedDatabaseId)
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
    msg.includes('FIREBASE_SERVICE_ACCOUNT_JSON') ||
    msg.includes('FIREBASE_PROJECT_ID')
  );
}
