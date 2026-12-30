import 'dotenv/config';
import crypto from 'node:crypto';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { getAuth as getFirebaseAdminAuth } from 'firebase-admin/auth';
import {
  adminApp,
  COLLECTIONS,
  firebaseCredentialMode,
  firebaseInitError,
  firebaseReady,
  firestore,
  getCredentialVaultKey,
  isFirestoreCredentialError,
  isFirestorePermissionError,
  type CertificateConfig,
} from './db.ts';
import { seedInitialCurriculum } from './seed.ts';
import {
  decryptCredential,
  encryptCredential,
  extractDriveFileId,
  generateCertificateCode,
  generateSecureStudentPassword,
  generateSessionToken,
  hashPassword,
  hashToken,
  isValidDriveFileId,
  isValidEmail,
  isValidPhone,
  normalizePhone,
  verifyPassword,
} from './security.ts';

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));

const ACADEMY_OWNER_EMAIL = (process.env.ADMIN_EMAIL?.trim() || 'nutritiongate0@gmail.com').toLowerCase();

// In-memory Admin Google Drive connection status (never persisted to disk, never exposed to students)
let activeAdminDriveAccessToken: string | null = null;
let activeAdminDriveConnectedBy: string | null = null;
let activeAdminDriveUpdatedAt: number = 0;

// Simple sliding-window rate limiter for auth endpoints
const authRateMap = new Map<string, { count: number; resetAt: number }>();
function checkRateLimit(key: string, maxRequests = 20, windowMs = 15 * 60 * 1000): boolean {
  const now = Date.now();
  const entry = authRateMap.get(key);
  if (!entry || now > entry.resetAt) {
    authRateMap.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}

// Express 4 async route wrapper
const asyncHandler =
  (fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as AuthenticatedRequest, res, next)).catch(next);
  };

// Security headers middleware
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

interface SessionContext {
  tokenHash: string;
  userId: string;
  role: 'admin' | 'student';
  fullName: string;
  username: string;
  credentialTier: string;
}

interface AuthenticatedRequest extends Request {
  sessionCtx?: SessionContext;
}

const SESSION_COOKIE_NAME = 'nuera_session';
const SHORT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const STAY_LOGGED_IN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function parseCookieHeader(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      cookies[name] = decodeURIComponent(rawVal);
    } catch {
      cookies[name] = rawVal;
    }
  }
  return cookies;
}

function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (proto === 'https') return true;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(':')[0].toLowerCase();
  return host !== 'localhost' && host !== '127.0.0.1';
}

function setSessionCookie(req: Request, res: Response, rawToken: string, maxAgeMs: number): void {
  const maxAgeSeconds = Math.max(0, Math.floor(maxAgeMs / 1000));
  const secure = isSecureRequest(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
    ...(secure ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
  ];
  res.append('Set-Cookie', attrs.join('; '));
}

function clearSessionCookie(req: Request, res: Response): void {
  const secure = isSecureRequest(req);
  const attrs = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    ...(secure ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax']),
  ];
  res.append('Set-Cookie', attrs.join('; '));
}

function getBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token || null;
}

function getCookieToken(req: Request): string | null {
  const cookies = parseCookieHeader(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  return token && token.length >= 16 ? token : null;
}

function getSessionToken(req: Request): { token: string; source: 'bearer' | 'cookie' } | null {
  const bearer = getBearerToken(req);
  if (bearer) return { token: bearer, source: 'bearer' };
  const cookie = getCookieToken(req);
  if (cookie) return { token: cookie, source: 'cookie' };
  return null;
}

function isOriginAllowedForCookie(req: Request): boolean {
  const originHeader = req.get('origin');
  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();

  if (originHeader) {
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      if (expectedHost && originHost === expectedHost) return true;
      return false;
    } catch {
      return false;
    }
  }
  return req.get('x-requested-with') === 'NuEra';
}

function resolveSessionTtlMs(stayLoggedIn: unknown): { ttlMs: number; persistent: boolean } {
  if (stayLoggedIn === true) {
    return { ttlMs: STAY_LOGGED_IN_TTL_MS, persistent: true };
  }
  return { ttlMs: SHORT_SESSION_TTL_MS, persistent: false };
}

async function bumpStudentUnlockVersion(studentId: string): Promise<number> {
  const version = Date.now();
  await firestore
    .collection(COLLECTIONS.students)
    .doc(studentId)
    .set({ unlockVersion: version }, { merge: true });
  return version;
}

async function bumpCurriculumVersion(): Promise<number> {
  const version = Date.now();
  await firestore
    .collection(COLLECTIONS.serverConfig)
    .doc('curriculum_meta')
    .set({ curriculumVersion: version }, { merge: true });
  return version;
}

async function loadSession(rawToken: string): Promise<SessionContext | null> {
  const tHash = hashToken(rawToken);
  const now = Date.now();
  const sessRef = firestore.collection(COLLECTIONS.sessions).doc(tHash);
  const sessSnap = await sessRef.get();
  if (!sessSnap.exists) return null;

  const sess = sessSnap.data() as {
    userId: string;
    role: 'admin' | 'student';
    email?: string;
    expiresAt: number;
  };

  if (!sess || sess.expiresAt < now) {
    await sessRef.delete().catch(() => {});
    return null;
  }

  if (sess.role === 'admin') {
    const adminSnap = await firestore.collection(COLLECTIONS.adminAuth).doc('admin_1').get();
    const admin = adminSnap.exists
      ? (adminSnap.data() as { fullName?: string; email?: string })
      : undefined;
    return {
      tokenHash: tHash,
      userId: sess.userId,
      role: 'admin',
      fullName: admin?.fullName || 'Platform Administrator',
      username: admin?.email || sess.email || ACADEMY_OWNER_EMAIL,
      credentialTier: 'Academy Director & Admin',
    };
  }

  const studentSnap = await firestore.collection(COLLECTIONS.students).doc(sess.userId).get();
  if (!studentSnap.exists) return null;
  const student = studentSnap.data() as {
    fullName: string;
    phone: string;
    credentialTier: string;
    status: string;
  };
  if (student.status !== 'active') return null;

  return {
    tokenHash: tHash,
    userId: studentSnap.id,
    role: 'student',
    fullName: student.fullName,
    username: student.phone,
    credentialTier: student.credentialTier,
  };
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const auth = getSessionToken(req);
  if (!auth) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  // Enforce CSRF protection on state-changing requests authenticated via cookie
  if (
    auth.source === 'cookie' &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase()) &&
    !isOriginAllowedForCookie(req)
  ) {
    res.status(403).json({ error: 'Cross-origin request blocked.' });
    return;
  }

  loadSession(auth.token)
    .then((ctx) => {
      if (!ctx) {
        if (auth.source === 'cookie') clearSessionCookie(req, res);
        res.status(401).json({ error: 'Session expired. Please sign in again.' });
        return;
      }
      req.sessionCtx = ctx;
      next();
    })
    .catch(next);
}

function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  requireAuth(req, res, () => {
    if (req.sessionCtx?.role !== 'admin') {
      res.status(403).json({ error: 'Administrator privileges required.' });
      return;
    }
    next();
  });
}

async function deleteCollectionMatches(collectionName: string, field: string, value: string): Promise<void> {
  const snap = await firestore.collection(collectionName).where(field, '==', value).get();
  if (snap.empty) return;
  const batch = firestore.batch();
  for (const docSnap of snap.docs) {
    batch.delete(docSnap.ref);
  }
  await batch.commit();
}

// ==========================================
// AUTHENTICATION ROUTES (PASSWORD & GMAIL)
// ==========================================

// Health check endpoint for deployment verification
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    firebaseReady,
    credentialMode: firebaseCredentialMode,
    ...(firebaseInitError ? { error: firebaseInitError } : {}),
  });
});

// Return a clear JSON error instead of a generic 500 crash if Firebase Admin failed to initialize
app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  if (req.path === '/health') {
    next();
    return;
  }
  if (!firebaseReady || firebaseInitError) {
    res.status(503).json({
      error:
        firebaseInitError ||
        'Firebase Admin is not configured on this server. Set FIREBASE_SERVICE_ACCOUNT_JSON in Vercel Environment Variables and redeploy.',
    });
    return;
  }
  next();
});

function getConfiguredAdminPasscode(): string | null {
  const val = process.env.ADMIN_PASSCODE?.trim();
  if (!val || val === 'MY_ADMIN_PASSCODE') return null;
  return val;
}

app.get(
  '/api/auth/bootstrap-status',
  asyncHandler(async (_req, res) => {
    await seedInitialCurriculum().catch(() => {});
    const adminSnap = await firestore.collection(COLLECTIONS.adminAuth).doc('admin_1').get();
    const envPasscodeActive = Boolean(getConfiguredAdminPasscode());
    const adminData = adminSnap.exists ? (adminSnap.data() as { email?: string }) : undefined;
    res.json({
      needsAdminSetup: !adminSnap.exists && !envPasscodeActive,
      envPasscodeActive,
      adminEmailHint: adminData?.email,
    });
  })
);

app.post(
  '/api/auth/admin-setup',
  asyncHandler(async (req, res) => {
    const adminRef = firestore.collection(COLLECTIONS.adminAuth).doc('admin_1');
    const adminSnap = await adminRef.get();
    const envPasscodeActive = Boolean(getConfiguredAdminPasscode());
    if (adminSnap.exists || envPasscodeActive) {
      res.status(403).json({ error: 'Administrator account is already configured.' });
      return;
    }

    const { fullName, email, password, stayLoggedIn } = req.body ?? {};
    if (
      typeof fullName !== 'string' ||
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      fullName.trim().length < 2 ||
      fullName.trim().length > 80 ||
      !email.includes('@') ||
      password.length < 8
    ) {
      res.status(400).json({ error: 'Provide a valid full name, email address, and password (minimum 8 characters).' });
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    const passwordHash = hashPassword(password);
    const nowIso = new Date().toISOString();

    await adminRef.set({
      username: 'Admin',
      fullName: fullName.trim(),
      email: normalizedEmail,
      passwordHash,
      createdAt: nowIso,
    });

    const { rawToken, tokenHash } = generateSessionToken();
    const now = Date.now();
    const { ttlMs, persistent } = resolveSessionTtlMs(stayLoggedIn);
    await firestore.collection(COLLECTIONS.sessions).doc(tokenHash).set({
      userId: 'admin_1',
      role: 'admin',
      email: normalizedEmail,
      expiresAt: now + ttlMs,
      createdAt: now,
    });
    if (persistent) {
      setSessionCookie(req, res, rawToken, ttlMs);
    } else {
      clearSessionCookie(req, res);
    }

    res.json({
      token: rawToken,
      user: {
        id: 'admin_1',
        role: 'admin',
        fullName: fullName.trim(),
        username: normalizedEmail,
        credentialTier: 'Academy Director & Admin',
      },
    });
  })
);

app.post(
  '/api/auth/login',
  asyncHandler(async (req, res) => {
    const clientIp = req.ip || 'unknown';
    const { role, username, password, stayLoggedIn } = req.body ?? {};
    const { ttlMs, persistent } = resolveSessionTtlMs(stayLoggedIn);
    if (
      (role !== 'admin' && role !== 'student') ||
      typeof username !== 'string' ||
      typeof password !== 'string' ||
      !username.trim() ||
      !password
    ) {
      res.status(400).json({ error: 'Role, username, and password are required.' });
      return;
    }

    if (!checkRateLimit(`login:${clientIp}:${username.trim()}`)) {
      res.status(429).json({ error: 'Too many authentication attempts. Please wait 15 minutes.' });
      return;
    }

    if (role === 'admin') {
      const envPasscode = getConfiguredAdminPasscode();
      const adminRef = firestore.collection(COLLECTIONS.adminAuth).doc('admin_1');
      const adminSnap = await adminRef.get();
      const adminRow = adminSnap.exists
        ? (adminSnap.data() as {
            username: string;
            fullName: string;
            email: string;
            passwordHash: string;
          })
        : undefined;

      let authenticated = false;
      const normalizedInput = username.trim().toLowerCase();
      const storedEmail = typeof adminRow?.email === 'string' ? adminRow.email.trim().toLowerCase() : '';
      const storedUsername = typeof adminRow?.username === 'string' ? adminRow.username.trim().toLowerCase() : '';
      if (adminRow) {
        const matchesIdentity =
          (Boolean(storedEmail) && storedEmail === normalizedInput) ||
          (Boolean(storedUsername) && storedUsername === normalizedInput) ||
          normalizedInput === 'admin';
        if (matchesIdentity && typeof adminRow.passwordHash === 'string' && verifyPassword(password, adminRow.passwordHash)) {
          authenticated = true;
        }
      }
      if (!authenticated && envPasscode) {
        const matchesIdentity = adminRow
          ? (Boolean(storedEmail) && storedEmail === normalizedInput) ||
            (Boolean(storedUsername) && storedUsername === normalizedInput) ||
            normalizedInput === 'admin' ||
            normalizedInput === ACADEMY_OWNER_EMAIL
          : normalizedInput === 'admin' || normalizedInput === ACADEMY_OWNER_EMAIL;
        const a = Buffer.from(password);
        const b = Buffer.from(envPasscode);
        if (matchesIdentity && a.length === b.length && crypto.timingSafeEqual(a, b)) {
          authenticated = true;
        }
      }

      if (!authenticated) {
        res.status(401).json({
          error: !adminRow
            ? 'No custom Admin password is saved in Firestore yet. Click "Sign in with Google (Gmail)" below or enter your configured ADMIN_PASSCODE secret, then set your Admin password in Overview.'
            : 'Invalid administrator credentials.',
        });
        return;
      }

      const resolvedEmail = adminRow?.email || (normalizedInput.includes('@') ? normalizedInput : ACADEMY_OWNER_EMAIL);
      const resolvedName = adminRow?.fullName || 'Platform Administrator';
      const { rawToken, tokenHash } = generateSessionToken();
      const now = Date.now();
      await firestore.collection(COLLECTIONS.sessions).doc(tokenHash).set({
        userId: 'admin_1',
        role: 'admin',
        email: resolvedEmail,
        expiresAt: now + ttlMs,
        createdAt: now,
      });
      if (persistent) {
        setSessionCookie(req, res, rawToken, ttlMs);
      } else {
        clearSessionCookie(req, res);
      }

      res.json({
        token: rawToken,
        user: {
          id: 'admin_1',
          role: 'admin',
          fullName: resolvedName,
          username: resolvedEmail,
          credentialTier: 'Academy Director & Admin',
        },
      });
      return;
    }

    // Student login (phone number or linked email + password)
    const trimmedUsername = username.trim();
    const studentSnap = trimmedUsername.includes('@')
      ? await firestore
          .collection(COLLECTIONS.students)
          .where('email', '==', trimmedUsername.toLowerCase())
          .limit(1)
          .get()
      : await firestore
          .collection(COLLECTIONS.students)
          .where('phone', '==', normalizePhone(trimmedUsername))
          .limit(1)
          .get();

    const studentDoc = studentSnap.docs[0];
    const student = studentDoc
      ? (studentDoc.data() as {
          fullName: string;
          phone: string;
          credentialTier: string;
          passwordHash: string;
          status: string;
        })
      : undefined;

    if (!studentDoc || !student || student.status !== 'active' || !verifyPassword(password, student.passwordHash)) {
      res.status(401).json({ error: 'Invalid phone number/email or password.' });
      return;
    }

    const { rawToken, tokenHash } = generateSessionToken();
    const now = Date.now();
    await firestore.collection(COLLECTIONS.sessions).doc(tokenHash).set({
      userId: studentDoc.id,
      role: 'student',
      expiresAt: now + ttlMs,
      createdAt: now,
    });
    if (persistent) {
      setSessionCookie(req, res, rawToken, ttlMs);
    } else {
      clearSessionCookie(req, res);
    }

    res.json({
      token: rawToken,
      user: {
        id: studentDoc.id,
        role: 'student',
        fullName: student.fullName,
        username: student.phone,
        credentialTier: student.credentialTier,
      },
    });
  })
);

app.post(
  '/api/auth/google',
  asyncHandler(async (req, res) => {
    const clientIp = req.ip || 'unknown';
    const { idToken, role, stayLoggedIn } = req.body ?? {};
    const { ttlMs, persistent } = resolveSessionTtlMs(stayLoggedIn);
    if ((role !== 'admin' && role !== 'student') || typeof idToken !== 'string' || idToken.length < 20) {
      res.status(400).json({ error: 'Valid Google sign-in token and portal role are required.' });
      return;
    }

    if (!checkRateLimit(`google:${clientIp}`, 30, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many Google sign-in attempts. Please wait 15 minutes.' });
      return;
    }

    let decoded: { email?: string; email_verified?: boolean; name?: string };
    try {
      decoded = await getFirebaseAdminAuth(adminApp).verifyIdToken(idToken);
    } catch {
      res.status(401).json({ error: 'Google sign-in verification failed. Please try again.' });
      return;
    }

    if (!decoded.email || decoded.email_verified !== true) {
      res.status(401).json({ error: 'Your Google account must have a verified email address.' });
      return;
    }

    const googleEmail = decoded.email.trim().toLowerCase();
    const adminSnap = await firestore.collection(COLLECTIONS.adminAuth).doc('admin_1').get();
    const adminRow = adminSnap.exists
      ? (adminSnap.data() as { fullName?: string; email?: string })
      : undefined;
    const isAuthorizedAdmin =
      googleEmail === ACADEMY_OWNER_EMAIL ||
      Boolean(adminRow?.email && adminRow.email.toLowerCase() === googleEmail);

    const signInAsAdmin = async () => {
      const resolvedName = adminRow?.fullName || decoded.name || 'Platform Administrator';
      const { rawToken, tokenHash } = generateSessionToken();
      const now = Date.now();
      await firestore.collection(COLLECTIONS.sessions).doc(tokenHash).set({
        userId: 'admin_1',
        role: 'admin',
        email: googleEmail,
        expiresAt: now + ttlMs,
        createdAt: now,
      });
      if (persistent) {
        setSessionCookie(req, res, rawToken, ttlMs);
      } else {
        clearSessionCookie(req, res);
      }

      res.json({
        token: rawToken,
        user: {
          id: 'admin_1',
          role: 'admin',
          fullName: resolvedName,
          username: googleEmail,
          credentialTier: 'Academy Director & Admin',
        },
      });
    };

    if (role === 'admin') {
      if (!isAuthorizedAdmin) {
        res.status(401).json({
          error: `The Google account (${googleEmail}) is not authorized as an Academy Administrator.`,
        });
        return;
      }
      await signInAsAdmin();
      return;
    }

    // Student Google Sign-In
    const studentSnap = await firestore
      .collection(COLLECTIONS.students)
      .where('email', '==', googleEmail)
      .limit(1)
      .get();

    const studentDoc = studentSnap.docs[0];
    const student = studentDoc
      ? (studentDoc.data() as {
          fullName: string;
          phone: string;
          credentialTier: string;
          status: string;
        })
      : undefined;

    if (!studentDoc || !student) {
      if (isAuthorizedAdmin) {
        await signInAsAdmin();
        return;
      }
      res.status(401).json({
        error: `No student profile is linked to ${googleEmail}. Sign in with your phone number and password, or ask your Admin to link your Gmail.`,
      });
      return;
    }

    if (student.status !== 'active') {
      res.status(401).json({ error: 'This student account is currently suspended.' });
      return;
    }

    const { rawToken, tokenHash } = generateSessionToken();
    const now = Date.now();
    await firestore.collection(COLLECTIONS.sessions).doc(tokenHash).set({
      userId: studentDoc.id,
      role: 'student',
      expiresAt: now + ttlMs,
      createdAt: now,
    });
    if (persistent) {
      setSessionCookie(req, res, rawToken, ttlMs);
    } else {
      clearSessionCookie(req, res);
    }

    res.json({
      token: rawToken,
      user: {
        id: studentDoc.id,
        role: 'student',
        fullName: student.fullName,
        username: student.phone,
        credentialTier: student.credentialTier,
      },
    });
  })
);

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const ctx = req.sessionCtx!;
  res.json({
    user: {
      id: ctx.userId,
      role: ctx.role,
      fullName: ctx.fullName,
      username: ctx.username,
      credentialTier: ctx.credentialTier,
    },
  });
});

app.post(
  '/api/auth/logout',
  asyncHandler(async (req, res) => {
    const bearer = getBearerToken(req);
    const cookie = getCookieToken(req);
    if (cookie && !bearer && !isOriginAllowedForCookie(req)) {
      res.status(403).json({ error: 'Cross-origin request blocked.' });
      return;
    }
    const tokens = new Set<string>();
    if (bearer) tokens.add(bearer);
    if (cookie) tokens.add(cookie);
    for (const token of tokens) {
      await firestore.collection(COLLECTIONS.sessions).doc(hashToken(token)).delete().catch(() => {});
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  })
);

// ==========================================
// ADMIN: GOOGLE DRIVE SESSION & MEDIA RELAY
// ==========================================

app.post('/api/admin/drive-token', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
  const { accessToken } = req.body ?? {};
  if (typeof accessToken !== 'string' || accessToken.length < 20 || accessToken.length > 4096) {
    res.status(400).json({ error: 'Invalid Google Drive access token.' });
    return;
  }
  activeAdminDriveAccessToken = accessToken;
  activeAdminDriveConnectedBy = req.sessionCtx!.username;
  activeAdminDriveUpdatedAt = Date.now();
  res.json({ connected: true, connectedBy: activeAdminDriveConnectedBy });
});

app.delete('/api/admin/drive-token', requireAdmin, (_req: Request, res: Response) => {
  activeAdminDriveAccessToken = null;
  activeAdminDriveConnectedBy = null;
  activeAdminDriveUpdatedAt = 0;
  res.json({ connected: false });
});

app.get('/api/admin/drive-status', requireAdmin, (_req: Request, res: Response) => {
  const fresh = Boolean(activeAdminDriveAccessToken && Date.now() - activeAdminDriveUpdatedAt < 55 * 60 * 1000);
  res.json({
    connected: fresh,
    connectedBy: fresh ? activeAdminDriveConnectedBy : null,
  });
});

app.get(
  '/api/admin/account',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const adminSnap = await firestore.collection(COLLECTIONS.adminAuth).doc('admin_1').get();
    const data = adminSnap.exists
      ? (adminSnap.data() as { fullName?: string; email?: string; username?: string })
      : undefined;
    res.json({
      hasSavedPassword: adminSnap.exists,
      fullName: data?.fullName || req.sessionCtx!.fullName,
      email: data?.email || req.sessionCtx!.username,
      username: data?.username || 'Admin',
    });
  })
);

app.put(
  '/api/admin/account',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { fullName, email, password } = req.body ?? {};
    if (
      typeof fullName !== 'string' ||
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      fullName.trim().length < 2 ||
      fullName.trim().length > 80 ||
      !email.includes('@') ||
      password.length < 8 ||
      password.length > 200
    ) {
      res.status(400).json({ error: 'Provide a valid full name, email address, and password (minimum 8 characters).' });
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    const passwordHash = hashPassword(password);
    const adminRef = firestore.collection(COLLECTIONS.adminAuth).doc('admin_1');
    const existing = await adminRef.get();
    const createdAt = existing.exists
      ? ((existing.data()?.createdAt as string | undefined) || new Date().toISOString())
      : new Date().toISOString();

    await adminRef.set({
      username: 'Admin',
      fullName: fullName.trim(),
      email: normalizedEmail,
      passwordHash,
      createdAt,
    });

    res.json({
      ok: true,
      hasSavedPassword: true,
      fullName: fullName.trim(),
      email: normalizedEmail,
    });
  })
);

// ==========================================
// ADMIN: STUDENT ACCOUNT PROVISIONING
// ==========================================

app.get(
  '/api/admin/students',
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const vaultKey = await getCredentialVaultKey();
    const [studentsSnap, unlocksSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.students).orderBy('createdAt', 'desc').limit(200).get(),
      firestore.collection(COLLECTIONS.studentModuleUnlocks).get(),
    ]);

    const unlockMap = new Map<string, string[]>();
    for (const uDoc of unlocksSnap.docs) {
      const u = uDoc.data() as { studentId: string; moduleId: string };
      const arr = unlockMap.get(u.studentId) || [];
      arr.push(u.moduleId);
      unlockMap.set(u.studentId, arr);
    }

    res.json({
      students: studentsSnap.docs.map((docSnap) => {
        const s = docSnap.data() as {
          fullName: string;
          phone: string;
          email?: string;
          credentialTier: string;
          assignedPassword?: string | null;
          passwordEncrypted?: string;
          passwordUpdatedAt?: string;
          status: 'active' | 'suspended';
          createdAt: string;
        };
        return {
          id: docSnap.id,
          fullName: s.fullName,
          phone: s.phone,
          email: s.email || null,
          credentialTier: s.credentialTier,
          assignedPassword: s.passwordEncrypted ? decryptCredential(s.passwordEncrypted, vaultKey) : null,
          passwordUpdatedAt: s.passwordUpdatedAt || null,
          status: s.status,
          createdAt: s.createdAt,
          unlockedModuleIds: unlockMap.get(docSnap.id) || [],
        };
      }),
    });
  })
);

app.post(
  '/api/admin/students',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { fullName, phone, email, credentialTier, initialModuleIds } = req.body ?? {};
    if (
      typeof fullName !== 'string' ||
      typeof phone !== 'string' ||
      fullName.trim().length < 2 ||
      fullName.trim().length > 100 ||
      !isValidPhone(phone)
    ) {
      res.status(400).json({ error: 'Valid full name and phone number (7–15 digits) are required.' });
      return;
    }

    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!normalizedEmail || !isValidEmail(normalizedEmail)) {
      res.status(400).json({ error: 'A valid student Gmail address is required.' });
      return;
    }

    const normalizedPhone = normalizePhone(phone);
    const existingSnap = await firestore
      .collection(COLLECTIONS.students)
      .where('phone', '==', normalizedPhone)
      .limit(1)
      .get();
    if (!existingSnap.empty) {
      res.status(409).json({ error: 'A student account with this phone number already exists.' });
      return;
    }

    const existingEmailSnap = await firestore
      .collection(COLLECTIONS.students)
      .where('email', '==', normalizedEmail)
      .limit(1)
      .get();
    if (!existingEmailSnap.empty) {
      res.status(409).json({ error: 'A student account with this Gmail address already exists.' });
      return;
    }

    const tier =
      typeof credentialTier === 'string' && credentialTier.trim().length > 0
        ? credentialTier.trim().slice(0, 80)
        : 'Clinical Dietitian (RD)';

    const vaultKey = await getCredentialVaultKey();
    const generatedPassword = generateSecureStudentPassword();
    const passwordHash = hashPassword(generatedPassword);
    const passwordEncrypted = encryptCredential(generatedPassword, vaultKey);

    const id = `stu_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();

    const batch = firestore.batch();
    const studentPayload: Record<string, unknown> = {
      fullName: fullName.trim(),
      phone: normalizedPhone,
      credentialTier: tier,
      passwordHash,
      passwordEncrypted,
      status: 'active',
      unlockVersion: Date.now(),
      createdAt: nowIso,
    };
    if (normalizedEmail) {
      studentPayload.email = normalizedEmail;
    }
    batch.set(firestore.collection(COLLECTIONS.students).doc(id), studentPayload);

    const unlockedModuleIds: string[] = [];
    if (Array.isArray(initialModuleIds)) {
      for (const modId of initialModuleIds) {
        if (typeof modId === 'string') {
          const modSnap = await firestore.collection(COLLECTIONS.modules).doc(modId).get();
          if (modSnap.exists) {
            batch.set(firestore.collection(COLLECTIONS.studentModuleUnlocks).doc(`${id}_${modId}`), {
              studentId: id,
              moduleId: modId,
              unlockedBy: 'admin_1',
              unlockedAt: nowIso,
            });
            unlockedModuleIds.push(modId);
          }
        }
      }
    }

    await batch.commit();

    res.status(201).json({
      student: {
        id,
        fullName: fullName.trim(),
        phone: normalizedPhone,
        email: normalizedEmail,
        credentialTier: tier,
        assignedPassword: generatedPassword,
        status: 'active',
        createdAt: nowIso,
        unlockedModuleIds,
      },
      generatedPassword,
    });
  })
);

app.patch(
  '/api/admin/students/:studentId/email',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    const { email } = req.body ?? {};
    const studentRef = firestore.collection(COLLECTIONS.students).doc(studentId);
    const studentSnap = await studentRef.get();
    if (!studentSnap.exists) {
      res.status(404).json({ error: 'Student not found.' });
      return;
    }

    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!normalizedEmail || !isValidEmail(normalizedEmail)) {
      res.status(400).json({ error: 'A valid student Gmail address is required.' });
      return;
    }

    const existingEmailSnap = await firestore
      .collection(COLLECTIONS.students)
      .where('email', '==', normalizedEmail)
      .limit(1)
      .get();
    if (!existingEmailSnap.empty && existingEmailSnap.docs[0].id !== studentId) {
      res.status(409).json({ error: 'Another student account is already linked to this Gmail address.' });
      return;
    }
    await studentRef.update({ email: normalizedEmail, unlockVersion: Date.now() });

    res.json({ ok: true, email: normalizedEmail });
  })
);

app.post(
  '/api/admin/students/:studentId/reset-credentials',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    const studentRef = firestore.collection(COLLECTIONS.students).doc(studentId);
    const studentSnap = await studentRef.get();
    if (!studentSnap.exists) {
      res.status(404).json({ error: 'Student not found.' });
      return;
    }

    const student = studentSnap.data() as { fullName: string; phone: string };
    const vaultKey = await getCredentialVaultKey();
    const generatedPassword = generateSecureStudentPassword();
    const passwordHash = hashPassword(generatedPassword);
    const passwordEncrypted = encryptCredential(generatedPassword, vaultKey);

    await studentRef.update({
      passwordHash,
      passwordEncrypted,
    });
    await deleteCollectionMatches(COLLECTIONS.sessions, 'userId', studentId);

    res.json({
      phone: student.phone,
      fullName: student.fullName,
      generatedPassword,
    });
  })
);

app.patch(
  '/api/admin/students/:studentId/status',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    const { status } = req.body ?? {};
    if (status !== 'active' && status !== 'suspended') {
      res.status(400).json({ error: 'Invalid status value.' });
      return;
    }
    const studentRef = firestore.collection(COLLECTIONS.students).doc(studentId);
    const snap = await studentRef.get();
    if (!snap.exists) {
      res.status(404).json({ error: 'Student not found.' });
      return;
    }
    await studentRef.update({ status, unlockVersion: Date.now() });
    if (status === 'suspended') {
      await deleteCollectionMatches(COLLECTIONS.sessions, 'userId', studentId);
    }
    res.json({ ok: true, status });
  })
);

app.post(
  '/api/admin/unlocks',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { studentId, moduleIds, unlock } = req.body ?? {};
    if (typeof studentId !== 'string' || !Array.isArray(moduleIds) || typeof unlock !== 'boolean') {
      res.status(400).json({ error: 'studentId, moduleIds array, and unlock boolean are required.' });
      return;
    }

    const studentSnap = await firestore.collection(COLLECTIONS.students).doc(studentId).get();
    if (!studentSnap.exists) {
      res.status(404).json({ error: 'Student not found.' });
      return;
    }

    const nowIso = new Date().toISOString();
    const batch = firestore.batch();
    if (unlock) {
      for (const modId of moduleIds) {
        if (typeof modId === 'string') {
          const modSnap = await firestore.collection(COLLECTIONS.modules).doc(modId).get();
          if (modSnap.exists) {
            batch.set(firestore.collection(COLLECTIONS.studentModuleUnlocks).doc(`${studentId}_${modId}`), {
              studentId,
              moduleId: modId,
              unlockedBy: 'admin_1',
              unlockedAt: nowIso,
            });
          }
        }
      }
    } else {
      for (const modId of moduleIds) {
        if (typeof modId === 'string') {
          batch.delete(firestore.collection(COLLECTIONS.studentModuleUnlocks).doc(`${studentId}_${modId}`));
        }
      }
    }
    batch.set(
      firestore.collection(COLLECTIONS.students).doc(studentId),
      { unlockVersion: Date.now() },
      { merge: true }
    );
    await batch.commit();

    const updatedSnap = await firestore
      .collection(COLLECTIONS.studentModuleUnlocks)
      .where('studentId', '==', studentId)
      .get();

    res.json({
      unlockedModuleIds: updatedSnap.docs.map((d) => (d.data() as { moduleId: string }).moduleId),
    });
  })
);

// ==========================================
// ADMIN: COURSE, MODULE, QUIZ & CERT STUDIO
// ==========================================

app.get(
  '/api/admin/courses',
  requireAdmin,
  asyncHandler(async (_req, res) => {
    await seedInitialCurriculum().catch(() => {});
    const [coursesSnap, modulesSnap, quizzesSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.courses).orderBy('createdAt', 'desc').limit(100).get(),
      firestore.collection(COLLECTIONS.modules).orderBy('orderIndex', 'asc').get(),
      firestore.collection(COLLECTIONS.quizzes).get(),
    ]);

    const modulesList: Array<Record<string, any> & { id: string }> = modulesSnap.docs.map((d) => ({
      ...(d.data() as Record<string, any>),
      id: d.id,
    }));
    const quizzesList: Array<Record<string, any> & { id: string }> = quizzesSnap.docs.map((d) => ({
      ...(d.data() as Record<string, any>),
      id: d.id,
    }));

    res.json({
      courses: coursesSnap.docs.map((cDoc) => {
        const c = cDoc.data() as Record<string, any>;
        return {
          id: cDoc.id,
          title: c.title,
          track: c.track,
          description: c.description,
          ceCredits: c.ceCredits,
          coverImage: c.coverImage,
          certificateConfig: c.certificateConfig,
          isPublished: Boolean(c.isPublished),
          createdAt: c.createdAt,
          modules: modulesList
            .filter((m) => m.courseId === cDoc.id)
            .map((m) => ({
              id: m.id,
              courseId: m.courseId,
              orderIndex: m.orderIndex,
              title: m.title,
              summary: m.summary || '',
              evidenceNotes: m.evidenceNotes || '',
              driveVideoId: m.driveVideoId || '',
              driveVideoName: m.driveVideoName || '',
              driveMaterialId: m.driveMaterialId || '',
              driveMaterialName: m.driveMaterialName || '',
              driveMaterialMime: m.driveMaterialMime || '',
              durationMinutes: m.durationMinutes,
            })),
          quizzes: quizzesList
            .filter((q) => q.courseId === cDoc.id)
            .map((q) => ({
              id: q.id,
              courseId: q.courseId,
              moduleId: q.moduleId ?? null,
              isFinalExam: Boolean(q.isFinalExam),
              title: q.title,
              passingScore: q.passingScore,
              questions: Array.isArray(q.questions) ? q.questions : [],
            })),
        };
      }),
    });
  })
);

app.post(
  '/api/admin/courses',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { title, track, description, ceCredits, coverImage, certificateConfig } = req.body ?? {};
    if (
      typeof title !== 'string' ||
      typeof track !== 'string' ||
      typeof description !== 'string' ||
      title.trim().length < 3 ||
      title.trim().length > 140
    ) {
      res.status(400).json({ error: 'Course title, track, and description are required.' });
      return;
    }

    const id = `course_${crypto.randomUUID().slice(0, 10)}`;
    const nowIso = new Date().toISOString();
    const safeCover =
      typeof coverImage === 'string' && coverImage.startsWith('/src/assets/images/')
        ? coverImage
        : '/src/assets/images/course_medical_nutrition_1796445110340.jpg';

    const safeCertConfig: CertificateConfig = {
      title: String(certificateConfig?.title || 'Certificate of Clinical Mastery').slice(0, 100),
      subtitle: String(certificateConfig?.subtitle || title.trim()).slice(0, 120),
      signatoryName: String(certificateConfig?.signatoryName || 'Dr. Nadia Al-Mansoor, PhD, RD').slice(0, 80),
      signatoryTitle: String(certificateConfig?.signatoryTitle || 'Clinical Curriculum Director · NuEra Academy').slice(
        0,
        100
      ),
      accreditationCode: String(certificateConfig?.accreditationCode || `NUERA-${Date.now().toString().slice(-6)}`).slice(
        0,
        40
      ),
      accentColor: /^#[0-9A-Fa-f]{6}$/.test(certificateConfig?.accentColor) ? certificateConfig.accentColor : '#007B8A',
      sealText: String(certificateConfig?.sealText || 'NUERA CERTIFIED').slice(0, 40),
      templateStyle: ['clinical-classic', 'modern-ribbon', 'executive-dark'].includes(certificateConfig?.templateStyle)
        ? certificateConfig.templateStyle
        : 'clinical-classic',
    };

    await firestore.collection(COLLECTIONS.courses).doc(id).set({
      title: title.trim(),
      track: track.trim().slice(0, 80),
      description: description.trim().slice(0, 1000),
      ceCredits: Number(ceCredits) > 0 ? Number(ceCredits) : 2.0,
      coverImage: safeCover,
      certificateConfig: safeCertConfig,
      isPublished: true,
      createdAt: nowIso,
    });

    await bumpCurriculumVersion().catch(() => {});
    res.status(201).json({ id });
  })
);

app.put(
  '/api/admin/courses/:courseId',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { courseId } = req.params;
    const courseRef = firestore.collection(COLLECTIONS.courses).doc(courseId);
    const existing = await courseRef.get();
    if (!existing.exists) {
      res.status(404).json({ error: 'Course not found.' });
      return;
    }

    const { title, track, description, ceCredits, certificateConfig } = req.body ?? {};
    if (typeof title !== 'string' || typeof track !== 'string' || typeof description !== 'string') {
      res.status(400).json({ error: 'Invalid course update payload.' });
      return;
    }

    const safeCertConfig: CertificateConfig = {
      title: String(certificateConfig?.title || 'Certificate of Clinical Mastery').slice(0, 100),
      subtitle: String(certificateConfig?.subtitle || title.trim()).slice(0, 120),
      signatoryName: String(certificateConfig?.signatoryName || 'Dr. Nadia Al-Mansoor, PhD, RD').slice(0, 80),
      signatoryTitle: String(certificateConfig?.signatoryTitle || 'Clinical Curriculum Director · NuEra Academy').slice(
        0,
        100
      ),
      accreditationCode: String(certificateConfig?.accreditationCode || 'NUERA-CEU-2026').slice(0, 40),
      accentColor: /^#[0-9A-Fa-f]{6}$/.test(certificateConfig?.accentColor) ? certificateConfig.accentColor : '#007B8A',
      sealText: String(certificateConfig?.sealText || 'NUERA CERTIFIED').slice(0, 40),
      templateStyle: ['clinical-classic', 'modern-ribbon', 'executive-dark'].includes(certificateConfig?.templateStyle)
        ? certificateConfig.templateStyle
        : 'clinical-classic',
    };

    await courseRef.update({
      title: title.trim().slice(0, 140),
      track: track.trim().slice(0, 80),
      description: description.trim().slice(0, 1000),
      ceCredits: Number(ceCredits) > 0 ? Number(ceCredits) : 2.0,
      certificateConfig: safeCertConfig,
    });

    await bumpCurriculumVersion().catch(() => {});
    res.json({ ok: true });
  })
);

app.post(
  '/api/admin/courses/:courseId/modules',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { courseId } = req.params;
    const courseSnap = await firestore.collection(COLLECTIONS.courses).doc(courseId).get();
    if (!courseSnap.exists) {
      res.status(404).json({ error: 'Course not found.' });
      return;
    }

    const {
      title,
      summary,
      evidenceNotes,
      driveVideoId,
      driveVideoName,
      driveMaterialId,
      driveMaterialName,
      driveMaterialMime,
      durationMinutes,
    } = req.body ?? {};

    if (typeof title !== 'string' || title.trim().length < 2) {
      res.status(400).json({ error: 'Module title is required.' });
      return;
    }

    const safeVideoId =
      typeof driveVideoId === 'string' ? extractDriveFileId(driveVideoId) : '';
    const safeMatId =
      typeof driveMaterialId === 'string' ? extractDriveFileId(driveMaterialId) : '';

    const courseModsSnap = await firestore.collection(COLLECTIONS.modules).where('courseId', '==', courseId).get();
    const maxIdx = courseModsSnap.docs.reduce(
      (max, d) => Math.max(max, Number((d.data() as { orderIndex?: number }).orderIndex || 0)),
      0
    );

    const modId = `mod_${crypto.randomUUID().slice(0, 10)}`;
    await firestore.collection(COLLECTIONS.modules).doc(modId).set({
      courseId,
      orderIndex: maxIdx + 1,
      title: title.trim().slice(0, 140),
      summary: String(summary || '').trim().slice(0, 1000),
      evidenceNotes: String(evidenceNotes || '').trim().slice(0, 2000),
      driveVideoId: safeVideoId,
      driveVideoName: String(driveVideoName || '').slice(0, 180),
      driveMaterialId: safeMatId,
      driveMaterialName: String(driveMaterialName || '').slice(0, 180),
      driveMaterialMime: String(driveMaterialMime || '').slice(0, 120),
      durationMinutes: Math.max(5, Math.min(300, Number(durationMinutes) || 25)),
    });

    await bumpCurriculumVersion().catch(() => {});
    res.status(201).json({ id: modId });
  })
);

app.put(
  '/api/admin/modules/:moduleId',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { moduleId } = req.params;
    const modRef = firestore.collection(COLLECTIONS.modules).doc(moduleId);
    const existing = await modRef.get();
    if (!existing.exists) {
      res.status(404).json({ error: 'Module not found.' });
      return;
    }

    const {
      title,
      summary,
      evidenceNotes,
      driveVideoId,
      driveVideoName,
      driveMaterialId,
      driveMaterialName,
      driveMaterialMime,
      durationMinutes,
      orderIndex,
    } = req.body ?? {};

    if (typeof title !== 'string' || title.trim().length < 2) {
      res.status(400).json({ error: 'Module title must be at least 2 characters.' });
      return;
    }

    const existingData = existing.data() as { orderIndex?: number };
    const safeVideoId =
      typeof driveVideoId === 'string' ? extractDriveFileId(driveVideoId) : '';
    const safeMatId =
      typeof driveMaterialId === 'string' ? extractDriveFileId(driveMaterialId) : '';
    const parsedOrder =
      typeof orderIndex === 'number' && Number.isFinite(orderIndex) && orderIndex >= 1
        ? Math.min(200, Math.round(orderIndex))
        : existingData.orderIndex || 1;

    await modRef.update({
      orderIndex: parsedOrder,
      title: title.trim().slice(0, 140),
      summary: String(summary || '').trim().slice(0, 1000),
      evidenceNotes: String(evidenceNotes || '').trim().slice(0, 2000),
      driveVideoId: safeVideoId,
      driveVideoName: String(driveVideoName || '').slice(0, 180),
      driveMaterialId: safeMatId,
      driveMaterialName: String(driveMaterialName || '').slice(0, 180),
      driveMaterialMime: String(driveMaterialMime || '').slice(0, 120),
      durationMinutes: Math.max(5, Math.min(300, Number(durationMinutes) || 25)),
    });

    await bumpCurriculumVersion().catch(() => {});
    res.json({ ok: true });
  })
);

app.delete(
  '/api/admin/modules/:moduleId',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { moduleId } = req.params;
    await firestore.collection(COLLECTIONS.modules).doc(moduleId).delete();
    await Promise.all([
      deleteCollectionMatches(COLLECTIONS.studentModuleUnlocks, 'moduleId', moduleId),
      deleteCollectionMatches(COLLECTIONS.moduleCompletions, 'moduleId', moduleId),
    ]);
    await bumpCurriculumVersion().catch(() => {});
    res.json({ ok: true });
  })
);

app.post(
  '/api/admin/quizzes',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { courseId, moduleId, isFinalExam, title, passingScore, questions } = req.body ?? {};
    if (typeof courseId !== 'string' || typeof title !== 'string' || !Array.isArray(questions) || questions.length === 0) {
      res.status(400).json({ error: 'Course, title, and at least one question are required.' });
      return;
    }

    const sanitizedQuestions = questions.slice(0, 40).map((q: any, idx: number) => ({
      id: String(q.id || `q_${idx + 1}`),
      prompt: String(q.prompt || '').trim().slice(0, 500),
      options: Array.isArray(q.options) ? q.options.slice(0, 6).map((o: any) => String(o).trim().slice(0, 240)) : [],
      correctIndex: Math.max(0, Number(q.correctIndex) || 0),
      rationale: String(q.rationale || '').trim().slice(0, 600),
    }));

    const quizId = `quiz_${crypto.randomUUID().slice(0, 10)}`;
    await firestore.collection(COLLECTIONS.quizzes).doc(quizId).set({
      courseId,
      moduleId: isFinalExam ? null : moduleId || null,
      isFinalExam: Boolean(isFinalExam),
      title: title.trim().slice(0, 140),
      passingScore: Math.max(50, Math.min(100, Number(passingScore) || 80)),
      questions: sanitizedQuestions,
    });

    await bumpCurriculumVersion().catch(() => {});
    res.status(201).json({ id: quizId });
  })
);

app.delete(
  '/api/admin/quizzes/:quizId',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { quizId } = req.params;
    await firestore.collection(COLLECTIONS.quizzes).doc(quizId).delete();
    await deleteCollectionMatches(COLLECTIONS.quizAttempts, 'quizId', quizId);
    await bumpCurriculumVersion().catch(() => {});
    res.json({ ok: true });
  })
);

app.get(
  '/api/admin/overview',
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const [studentsCountSnap, coursesCountSnap, certsCountSnap, attemptsSnap, recentCertsSnap, studentsSnap, coursesSnap] =
      await Promise.all([
        firestore.collection(COLLECTIONS.students).count().get(),
        firestore.collection(COLLECTIONS.courses).count().get(),
        firestore.collection(COLLECTIONS.certificates).count().get(),
        firestore.collection(COLLECTIONS.quizAttempts).limit(500).get(),
        firestore.collection(COLLECTIONS.certificates).orderBy('issuedAt', 'desc').limit(20).get(),
        firestore.collection(COLLECTIONS.students).limit(200).get(),
        firestore.collection(COLLECTIONS.courses).limit(100).get(),
      ]);

    const attempts = attemptsSnap.docs.map((d) => d.data() as { score: number; passed: boolean });
    const avgScore = attempts.length > 0 ? Math.round(attempts.reduce((a, b) => a + b.score, 0) / attempts.length) : 0;

    const studentMap = new Map<string, { fullName: string; phone: string }>();
    for (const sDoc of studentsSnap.docs) {
      const s = sDoc.data() as { fullName: string; phone: string };
      studentMap.set(sDoc.id, { fullName: s.fullName, phone: s.phone });
    }

    const courseMap = new Map<string, string>();
    for (const cDoc of coursesSnap.docs) {
      courseMap.set(cDoc.id, String((cDoc.data() as { title: string }).title || ''));
    }

    const recentCerts = recentCertsSnap.docs.map((cDoc) => {
      const cert = cDoc.data() as {
        verificationCode: string;
        score: number;
        issuedAt: string;
        studentId: string;
        courseId: string;
      };
      const st = studentMap.get(cert.studentId);
      return {
        id: cDoc.id,
        verification_code: cert.verificationCode,
        score: cert.score,
        issued_at: cert.issuedAt,
        student_name: st?.fullName || 'Practitioner',
        student_phone: st?.phone || '',
        course_title: courseMap.get(cert.courseId) || 'Clinical Track',
      };
    });

    res.json({
      metrics: {
        studentsCount: studentsCountSnap.data().count,
        coursesCount: coursesCountSnap.data().count,
        certsCount: certsCountSnap.data().count,
        avgScore,
        totalAttempts: attempts.length,
      },
      recentCerts,
    });
  })
);

// ==========================================
// STUDENT PORTAL, QUIZZES & CERTIFICATES
// ==========================================

app.get(
  '/api/student/sync-status',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const ctx = req.sessionCtx!;
    const metaRef = firestore.collection(COLLECTIONS.serverConfig).doc('curriculum_meta');
    if (ctx.role === 'admin') {
      const metaSnap = await metaRef.get();
      const curriculumVersion = Number(metaSnap.exists ? metaSnap.data()?.curriculumVersion : 0) || 0;
      res.json({ unlockVersion: 0, curriculumVersion, status: 'active' });
      return;
    }

    const [studentSnap, metaSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.students).doc(ctx.userId).get(),
      metaRef.get(),
    ]);
    if (!studentSnap.exists) {
      res.status(401).json({ error: 'Student account is unavailable.' });
      return;
    }
    const studentData = studentSnap.data() as { status?: string; unlockVersion?: number };
    if (studentData.status !== 'active') {
      res.status(401).json({ error: 'This student account is currently suspended.' });
      return;
    }
    const unlockVersion = Number(studentData.unlockVersion) || 0;
    const curriculumVersion = Number(metaSnap.exists ? metaSnap.data()?.curriculumVersion : 0) || 0;
    res.json({ unlockVersion, curriculumVersion, status: studentData.status });
  })
);

app.get(
  '/api/student/dashboard',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    await seedInitialCurriculum().catch(() => {});
    const ctx = req.sessionCtx!;
    const isAdminPreview = ctx.role === 'admin';

    const [coursesSnap, modulesSnap, quizzesSnap, metaSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.courses).where('isPublished', '==', true).limit(100).get(),
      firestore.collection(COLLECTIONS.modules).orderBy('orderIndex', 'asc').get(),
      firestore.collection(COLLECTIONS.quizzes).get(),
      firestore.collection(COLLECTIONS.serverConfig).doc('curriculum_meta').get(),
    ]);
    const curriculumVersion = Number(metaSnap.exists ? metaSnap.data()?.curriculumVersion : 0) || 0;
    let unlockVersion = 0;

    const courses = coursesSnap.docs
      .map<Record<string, any> & { id: string }>((d) => ({ ...(d.data() as Record<string, any>), id: d.id }))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const modules: Array<Record<string, any> & { id: string }> = modulesSnap.docs.map((d) => ({
      ...(d.data() as Record<string, any>),
      id: d.id,
    }));
    const quizzes: Array<Record<string, any> & { id: string }> = quizzesSnap.docs.map((d) => ({
      ...(d.data() as Record<string, any>),
      id: d.id,
    }));

    const unlockSet = new Set<string>();
    const completedSet = new Set<string>();
    let attempts: Array<{ quizId: string; score: number; passed: boolean; submittedAt: string }> = [];
    let certificates: Array<Record<string, any> & { id: string }> = [];

    if (!isAdminPreview) {
      const [studentSnap, unlocksSnap, completionsSnap, attemptsSnap, certsSnap] = await Promise.all([
        firestore.collection(COLLECTIONS.students).doc(ctx.userId).get(),
        firestore.collection(COLLECTIONS.studentModuleUnlocks).where('studentId', '==', ctx.userId).get(),
        firestore.collection(COLLECTIONS.moduleCompletions).where('studentId', '==', ctx.userId).get(),
        firestore.collection(COLLECTIONS.quizAttempts).where('studentId', '==', ctx.userId).get(),
        firestore.collection(COLLECTIONS.certificates).where('studentId', '==', ctx.userId).get(),
      ]);

      unlockVersion = Number(studentSnap.exists ? studentSnap.data()?.unlockVersion : 0) || 0;
      for (const u of unlocksSnap.docs) unlockSet.add((u.data() as { moduleId: string }).moduleId);
      for (const c of completionsSnap.docs) completedSet.add((c.data() as { moduleId: string }).moduleId);
      attempts = attemptsSnap.docs
        .map((a) => a.data() as { quizId: string; score: number; passed: boolean; submittedAt: string })
        .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
      certificates = certsSnap.docs
        .map<Record<string, any> & { id: string }>((c) => ({ ...(c.data() as Record<string, any>), id: c.id }))
        .sort((a, b) => String(b.issuedAt || '').localeCompare(String(a.issuedAt || '')));
    }

    const courseById = new Map(courses.map((c) => [c.id, c]));

    const hydratedCourses = courses.map((course) => {
      const courseModules = modules.filter((m) => m.courseId === course.id);
      const unlockedCount = isAdminPreview
        ? courseModules.length
        : courseModules.filter((m) => unlockSet.has(m.id)).length;
      const completedCount = isAdminPreview ? 0 : courseModules.filter((m) => completedSet.has(m.id)).length;
      const allModulesUnlocked = courseModules.length > 0 && unlockedCount === courseModules.length;

      const safeModules = courseModules.map((m) => {
        const unlocked = isAdminPreview || unlockSet.has(m.id);
        if (!unlocked) {
          return {
            id: m.id,
            courseId: m.courseId,
            orderIndex: m.orderIndex,
            title: m.title,
            durationMinutes: m.durationMinutes,
            locked: true,
            completed: false,
          };
        }
        return {
          id: m.id,
          courseId: m.courseId,
          orderIndex: m.orderIndex,
          title: m.title,
          summary: m.summary || '',
          evidenceNotes: m.evidenceNotes || '',
          hasVideo: Boolean(m.driveVideoId),
          driveVideoId: m.driveVideoId || '',
          driveVideoName: m.driveVideoName || '',
          hasMaterial: Boolean(m.driveMaterialId),
          driveMaterialId: m.driveMaterialId || '',
          driveMaterialName: m.driveMaterialName || '',
          driveMaterialMime: m.driveMaterialMime || '',
          durationMinutes: m.durationMinutes,
          locked: false,
          completed: completedSet.has(m.id),
        };
      });

      const courseQuizzes = quizzes
        .filter((q) => q.courseId === course.id)
        .map((q) => {
          const isFinal = Boolean(q.isFinalExam);
          const quizUnlocked =
            isAdminPreview || (isFinal ? allModulesUnlocked : Boolean(q.moduleId && unlockSet.has(q.moduleId)));
          const attempt = attempts.find((a) => a.quizId === q.id);
          const bestAttempt = attempts.filter((a) => a.quizId === q.id).sort((a, b) => b.score - a.score)[0];
          const rawQuestions = Array.isArray(q.questions) ? q.questions : [];

          if (!quizUnlocked) {
            return {
              id: q.id,
              courseId: q.courseId,
              moduleId: q.moduleId ?? null,
              isFinalExam: isFinal,
              title: q.title,
              passingScore: q.passingScore,
              locked: true,
              questionCount: rawQuestions.length,
              questions: [],
              bestScore: null,
              passed: false,
            };
          }

          const parsedQuestions = rawQuestions.map((item: any) => ({
            id: item.id,
            prompt: item.prompt,
            options: item.options,
          }));

          return {
            id: q.id,
            courseId: q.courseId,
            moduleId: q.moduleId ?? null,
            isFinalExam: isFinal,
            title: q.title,
            passingScore: q.passingScore,
            locked: false,
            questionCount: parsedQuestions.length,
            questions: parsedQuestions,
            bestScore: bestAttempt ? bestAttempt.score : null,
            passed: Boolean(attempt && attempts.some((a) => a.quizId === q.id && a.passed)),
          };
        });

      return {
        id: course.id,
        title: course.title,
        track: course.track,
        description: course.description,
        ceCredits: course.ceCredits,
        coverImage: course.coverImage,
        certificateConfig: course.certificateConfig,
        totalModules: courseModules.length,
        unlockedModules: unlockedCount,
        completedModules: completedCount,
        modules: safeModules,
        quizzes: courseQuizzes,
      };
    });

    res.json({
      syncVersions: { unlockVersion, curriculumVersion },
      courses: hydratedCourses,
      certificates: certificates.map((cert) => {
        const course = courseById.get(cert.courseId);
        return {
          id: cert.id,
          verificationCode: cert.verificationCode,
          courseId: cert.courseId,
          courseTitle: course?.title || 'Clinical Course',
          track: course?.track || 'Clinical & Medical Nutrition',
          ceCredits: course?.ceCredits || 0,
          score: cert.score,
          issuedAt: cert.issuedAt,
          studentName: ctx.fullName,
          studentUsername: ctx.username,
          credentialTier: ctx.credentialTier,
          certificateConfig: course?.certificateConfig || {},
        };
      }),
    });
  })
);

app.get(
  '/api/student/profile',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const ctx = req.sessionCtx!;

    if (ctx.role === 'admin') {
      const adminSnap = await firestore.collection(COLLECTIONS.adminAuth).doc('admin_1').get();
      const adminData = adminSnap.exists
        ? (adminSnap.data() as { fullName?: string; email?: string; createdAt?: string })
        : undefined;
      res.json({
        profile: {
          id: ctx.userId,
          fullName: adminData?.fullName || ctx.fullName,
          phone: ctx.username,
          email: adminData?.email || ctx.username,
          credentialTier: ctx.credentialTier,
          status: 'active',
          createdAt: adminData?.createdAt || null,
          passwordUpdatedAt: null,
          role: 'admin',
        },
        completions: [],
        quizAttempts: [],
      });
      return;
    }

    const [studentSnap, completionsSnap, attemptsSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.students).doc(ctx.userId).get(),
      firestore.collection(COLLECTIONS.moduleCompletions).where('studentId', '==', ctx.userId).get(),
      firestore.collection(COLLECTIONS.quizAttempts).where('studentId', '==', ctx.userId).get(),
    ]);

    if (!studentSnap.exists) {
      res.status(404).json({ error: 'Student profile not found.' });
      return;
    }

    const student = studentSnap.data() as {
      fullName: string;
      phone: string;
      email?: string;
      credentialTier: string;
      status: 'active' | 'suspended';
      createdAt?: string;
      passwordUpdatedAt?: string;
    };

    const completions = completionsSnap.docs
      .map((d) => {
        const data = d.data() as { moduleId: string; completedAt: string };
        return { moduleId: data.moduleId, completedAt: data.completedAt };
      })
      .sort((a, b) => String(b.completedAt || '').localeCompare(String(a.completedAt || '')));

    const quizAttempts = attemptsSnap.docs
      .map((d) => {
        const data = d.data() as {
          quizId: string;
          courseId: string;
          score: number;
          passed: boolean;
          submittedAt: string;
        };
        return {
          quizId: data.quizId,
          courseId: data.courseId,
          score: data.score,
          passed: Boolean(data.passed),
          submittedAt: data.submittedAt,
        };
      })
      .sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));

    res.json({
      profile: {
        id: studentSnap.id,
        fullName: student.fullName,
        phone: student.phone,
        email: student.email || null,
        credentialTier: student.credentialTier,
        status: student.status,
        createdAt: student.createdAt || null,
        passwordUpdatedAt: student.passwordUpdatedAt || null,
        role: 'student',
      },
      completions,
      quizAttempts,
    });
  })
);

app.post(
  '/api/student/change-password',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx!;
    if (ctx.role !== 'student') {
      res.status(403).json({ error: 'Administrator passwords can be updated inside Admin Studio → Overview.' });
      return;
    }

    if (!checkRateLimit(`pwchange:${ctx.userId}`, 10, 15 * 60 * 1000)) {
      res.status(429).json({ error: 'Too many password change attempts. Please wait 15 minutes.' });
      return;
    }

    const { currentPassword, newPassword } = req.body ?? {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
      res.status(400).json({ error: 'Current password and new password are required.' });
      return;
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      res.status(400).json({ error: 'New password must be between 8 and 128 characters.' });
      return;
    }

    const studentRef = firestore.collection(COLLECTIONS.students).doc(ctx.userId);
    const studentSnap = await studentRef.get();
    if (!studentSnap.exists) {
      res.status(404).json({ error: 'Student account not found.' });
      return;
    }

    const student = studentSnap.data() as { passwordHash: string; status: string };
    if (student.status !== 'active') {
      res.status(401).json({ error: 'This student account is currently suspended.' });
      return;
    }

    if (!verifyPassword(currentPassword, student.passwordHash)) {
      res.status(401).json({ error: 'Your current password is incorrect.' });
      return;
    }

    if (currentPassword === newPassword) {
      res.status(400).json({ error: 'Choose a new password that differs from your current password.' });
      return;
    }

    const vaultKey = await getCredentialVaultKey();
    const passwordHash = hashPassword(newPassword);
    const passwordEncrypted = encryptCredential(newPassword, vaultKey);
    const passwordUpdatedAt = new Date().toISOString();

    await studentRef.update({
      passwordHash,
      passwordEncrypted,
      passwordUpdatedAt,
    });

    // Invalidate other sessions for this student while keeping the current session active
    const sessionsSnap = await firestore
      .collection(COLLECTIONS.sessions)
      .where('userId', '==', ctx.userId)
      .get();
    if (!sessionsSnap.empty) {
      const batch = firestore.batch();
      for (const sDoc of sessionsSnap.docs) {
        if (sDoc.id !== ctx.tokenHash) {
          batch.delete(sDoc.ref);
        }
      }
      await batch.commit();
    }

    res.json({ ok: true, passwordUpdatedAt });
  })
);

app.post(
  '/api/student/modules/:moduleId/complete',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx!;
    const { moduleId } = req.params;
    if (ctx.role === 'admin') {
      res.json({ ok: true });
      return;
    }

    const unlockSnap = await firestore
      .collection(COLLECTIONS.studentModuleUnlocks)
      .doc(`${ctx.userId}_${moduleId}`)
      .get();
    if (!unlockSnap.exists) {
      res.status(403).json({ error: 'This module has not been unlocked for your subscription.' });
      return;
    }

    const compRef = firestore.collection(COLLECTIONS.moduleCompletions).doc(`${ctx.userId}_${moduleId}`);
    const compSnap = await compRef.get();
    if (!compSnap.exists) {
      await compRef.set({
        studentId: ctx.userId,
        moduleId,
        completedAt: new Date().toISOString(),
      });
    }
    res.json({ ok: true });
  })
);

app.post(
  '/api/student/quizzes/:quizId/submit',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx!;
    const { quizId } = req.params;
    const { answers } = req.body ?? {};

    const quizSnap = await firestore.collection(COLLECTIONS.quizzes).doc(quizId).get();
    if (!quizSnap.exists) {
      res.status(404).json({ error: 'Assessment not found.' });
      return;
    }
    const quiz = quizSnap.data() as {
      courseId: string;
      moduleId: string | null;
      isFinalExam: boolean;
      passingScore: number;
      questions: Array<{
        id: string;
        prompt: string;
        options: string[];
        correctIndex: number;
        rationale: string;
      }>;
    };

    if (ctx.role === 'student') {
      if (quiz.isFinalExam) {
        const [courseModsSnap, unlockedSnap] = await Promise.all([
          firestore.collection(COLLECTIONS.modules).where('courseId', '==', quiz.courseId).get(),
          firestore.collection(COLLECTIONS.studentModuleUnlocks).where('studentId', '==', ctx.userId).get(),
        ]);
        const unlockSet = new Set(unlockedSnap.docs.map((u) => (u.data() as { moduleId: string }).moduleId));
        if (courseModsSnap.empty || !courseModsSnap.docs.every((m) => unlockSet.has(m.id))) {
          res.status(403).json({ error: 'All course modules must be unlocked to take the final exam.' });
          return;
        }
      } else if (quiz.moduleId) {
        const unlockSnap = await firestore
          .collection(COLLECTIONS.studentModuleUnlocks)
          .doc(`${ctx.userId}_${quiz.moduleId}`)
          .get();
        if (!unlockSnap.exists) {
          res.status(403).json({ error: 'Module is locked.' });
          return;
        }
      }
    }

    const questions = Array.isArray(quiz.questions) ? quiz.questions : [];
    const submittedMap = answers && typeof answers === 'object' ? (answers as Record<string, unknown>) : {};
    let correctCount = 0;
    const feedback = questions.map((q) => {
      const selected = Number(submittedMap[q.id]);
      const isCorrect = selected === q.correctIndex;
      if (isCorrect) correctCount += 1;
      return {
        questionId: q.id,
        selectedIndex: Number.isFinite(selected) ? selected : -1,
        correctIndex: q.correctIndex,
        isCorrect,
        rationale: q.rationale,
      };
    });

    const score = questions.length > 0 ? Math.round((correctCount / questions.length) * 100) : 0;
    const passed = score >= quiz.passingScore;

    let issuedCertificate: Record<string, any> | null = null;
    if (ctx.role === 'student') {
      const nowIso = new Date().toISOString();
      const attemptId = `att_${crypto.randomUUID().slice(0, 10)}`;
      await firestore.collection(COLLECTIONS.quizAttempts).doc(attemptId).set({
        studentId: ctx.userId,
        quizId,
        courseId: quiz.courseId,
        score,
        passed,
        answers: submittedMap,
        submittedAt: nowIso,
      });

      if (passed && quiz.isFinalExam) {
        const existingCertSnap = await firestore
          .collection(COLLECTIONS.certificates)
          .where('studentId', '==', ctx.userId)
          .where('courseId', '==', quiz.courseId)
          .limit(1)
          .get();

        if (existingCertSnap.empty) {
          const certId = `cert_${crypto.randomUUID().slice(0, 10)}`;
          const code = generateCertificateCode();
          await firestore.collection(COLLECTIONS.certificates).doc(certId).set({
            verificationCode: code,
            studentId: ctx.userId,
            courseId: quiz.courseId,
            score,
            issuedAt: nowIso,
          });
          issuedCertificate = { id: certId, verificationCode: code, score, issuedAt: nowIso };
        } else {
          const existingCert = existingCertSnap.docs[0];
          const certData = existingCert.data() as { verificationCode: string; score: number; issuedAt: string };
          issuedCertificate = {
            id: existingCert.id,
            verificationCode: certData.verificationCode,
            score: certData.score,
            issuedAt: certData.issuedAt,
          };
        }
      }
    }

    res.json({
      score,
      passed,
      passingScore: quiz.passingScore,
      correctCount,
      totalQuestions: questions.length,
      feedback,
      issuedCertificate,
    });
  })
);

app.get(
  '/api/certificates/verify/:code',
  asyncHandler(async (req, res) => {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!/^NUERA-[A-F0-9]{6}-[A-F0-9]{6}$/.test(code)) {
      res.status(400).json({ valid: false, error: 'Invalid verification code format.' });
      return;
    }

    const certSnap = await firestore
      .collection(COLLECTIONS.certificates)
      .where('verificationCode', '==', code)
      .limit(1)
      .get();
    if (certSnap.empty) {
      res.status(404).json({ valid: false, error: 'Certificate not found.' });
      return;
    }

    const cert = certSnap.docs[0].data() as {
      verificationCode: string;
      studentId: string;
      courseId: string;
      score: number;
      issuedAt: string;
    };
    const [studentSnap, courseSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.students).doc(cert.studentId).get(),
      firestore.collection(COLLECTIONS.courses).doc(cert.courseId).get(),
    ]);

    const student = studentSnap.data() as { fullName?: string; credentialTier?: string } | undefined;
    const course = courseSnap.data() as { title?: string; track?: string; ceCredits?: number } | undefined;

    res.json({
      valid: true,
      certificate: {
        verificationCode: cert.verificationCode,
        holderName: student?.fullName || 'Verified Practitioner',
        credentialTier: student?.credentialTier || 'Clinical Nutritionist',
        courseTitle: course?.title || 'Clinical Course',
        track: course?.track || 'Clinical Nutrition',
        ceCredits: course?.ceCredits || 0,
        score: cert.score,
        issuedAt: cert.issuedAt,
      },
    });
  })
);

// ==========================================
// GOOGLE DRIVE DIRECT EMBED TICKET ($0 SERVER EGRESS)
// ==========================================

app.get(
  '/api/drive/ticket/:moduleId/:kind',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx!;
    const { moduleId, kind } = req.params;
    if (kind !== 'video' && kind !== 'material') {
      res.status(400).json({ error: 'Invalid media kind.' });
      return;
    }

    const modSnap = await firestore.collection(COLLECTIONS.modules).doc(moduleId).get();
    if (!modSnap.exists) {
      res.status(404).json({ error: 'Module not found.' });
      return;
    }
    const mod = modSnap.data() as {
      driveVideoId?: string;
      driveMaterialId?: string;
      driveMaterialMime?: string;
    };

    let viewerEmail = '';
    if (ctx.role === 'student') {
      const [unlockSnap, studentSnap] = await Promise.all([
        firestore.collection(COLLECTIONS.studentModuleUnlocks).doc(`${ctx.userId}_${moduleId}`).get(),
        firestore.collection(COLLECTIONS.students).doc(ctx.userId).get(),
      ]);
      if (!unlockSnap.exists) {
        res.status(403).json({ error: 'Module is locked for your account.' });
        return;
      }
      const studentData = studentSnap.exists
        ? (studentSnap.data() as { email?: string; status?: string })
        : undefined;
      if (!studentData || studentData.status !== 'active') {
        res.status(401).json({ error: 'Student account is unavailable.' });
        return;
      }
      const linkedEmail = typeof studentData.email === 'string' ? studentData.email.trim().toLowerCase() : '';
      if (!linkedEmail || !isValidEmail(linkedEmail)) {
        res.status(422).json({
          error:
            'Your NuEra student profile does not have a Gmail address linked yet. Ask your Academy Administrator to add your Gmail to watch Restricted Google Drive lessons.',
        });
        return;
      }
      viewerEmail = linkedEmail;
    } else {
      viewerEmail = ctx.username.includes('@') ? ctx.username.trim().toLowerCase() : ACADEMY_OWNER_EMAIL;
    }

    const fileId = kind === 'video' ? mod.driveVideoId || '' : mod.driveMaterialId || '';
    if (!fileId || !isValidDriveFileId(fileId)) {
      res.json({ mode: 'interactive-clinical-stream', fileId: null, authorizedEmail: viewerEmail });
      return;
    }

    // When the Admin's Drive token is fresh in memory, cross-check that the student's Gmail is on the Drive file's ACL
    const driveTokenFresh =
      Boolean(activeAdminDriveAccessToken) && Date.now() - activeAdminDriveUpdatedAt < 55 * 60 * 1000;
    if (ctx.role === 'student' && driveTokenFresh && activeAdminDriveAccessToken) {
      try {
        const permRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?fields=permissions(emailAddress,type,role)&supportsAllDrives=true`,
          {
            headers: { Authorization: `Bearer ${activeAdminDriveAccessToken}` },
          }
        );
        if (permRes.ok) {
          const permData = (await permRes.json()) as {
            permissions?: Array<{ emailAddress?: string; type?: string; role?: string }>;
          };
          const perms = Array.isArray(permData.permissions) ? permData.permissions : [];
          if (perms.length > 0) {
            const hasAccess = perms.some(
              (p) =>
                p.type === 'anyone' ||
                p.type === 'domain' ||
                p.type === 'group' ||
                (p.emailAddress && p.emailAddress.trim().toLowerCase() === viewerEmail)
            );
            if (!hasAccess) {
              res.status(422).json({
                error: `Your Gmail (${viewerEmail}) is enabled in NuEra, but it is not yet in this Google Drive file's sharing list. Ask your Academy Administrator to click "Sync Drive Sharing" in Students & Unlocks.`,
              });
              return;
            }
          }
        }
      } catch {
        // Fall through: Google Drive itself natively enforces Restricted ACLs inside the iframe
      }
    }

    res.json({
      mode: 'drive-embed-fallback',
      previewUrl: `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/preview?authuser=${encodeURIComponent(viewerEmail)}`,
      fileId,
      mimeType: mod.driveMaterialMime || (kind === 'video' ? 'video/mp4' : 'application/pdf'),
      authorizedEmail: viewerEmail,
    });
  })
);

// ==========================================
// COMMUNITY FORUM ROUTES
// ==========================================

app.get(
  '/api/forum/posts',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const [postsSnap, repliesSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.forumPosts).orderBy('createdAt', 'desc').limit(60).get(),
      firestore.collection(COLLECTIONS.forumReplies).orderBy('createdAt', 'asc').limit(300).get(),
    ]);

    const replies: Array<Record<string, any> & { id: string }> = repliesSnap.docs.map((rDoc) => ({
      ...(rDoc.data() as Record<string, any>),
      id: rDoc.id,
    }));

    const posts = postsSnap.docs
      .map<Record<string, any> & { id: string }>((pDoc) => ({
        ...(pDoc.data() as Record<string, any>),
        id: pDoc.id,
      }))
      .sort((a, b) => {
        const pinDiff = Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned));
        if (pinDiff !== 0) return pinDiff;
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      });

    res.json({
      posts: posts.map((p) => ({
        id: p.id,
        authorId: p.authorId,
        authorName: p.authorName,
        authorRole: p.authorRole,
        authorCredential: p.authorCredential,
        category: p.category,
        title: p.title,
        body: p.body,
        isPinned: Boolean(p.isPinned),
        createdAt: p.createdAt,
        replies: replies
          .filter((r) => r.postId === p.id)
          .map((r) => ({
            id: r.id,
            postId: r.postId,
            authorId: r.authorId,
            authorName: r.authorName,
            authorRole: r.authorRole,
            authorCredential: r.authorCredential,
            body: r.body,
            createdAt: r.createdAt,
          })),
      })),
    });
  })
);

app.post(
  '/api/forum/posts',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx!;
    const { category, title, body, isPinned } = req.body ?? {};
    if (typeof title !== 'string' || typeof body !== 'string' || title.trim().length < 4 || body.trim().length < 8) {
      res.status(400).json({ error: 'Post title and detailed clinical question or insight are required.' });
      return;
    }

    const allowedCategories = ['Clinical Case Study', 'Evidence & Research', 'Dietary Protocols', 'Certification Q&A'];
    const safeCat = allowedCategories.includes(category) ? category : 'Clinical Case Study';
    const pinned = ctx.role === 'admin' && isPinned === true;

    const id = `post_${crypto.randomUUID().slice(0, 10)}`;
    const nowIso = new Date().toISOString();
    await firestore.collection(COLLECTIONS.forumPosts).doc(id).set({
      authorId: ctx.userId,
      authorName: ctx.fullName,
      authorRole: ctx.role,
      authorCredential: ctx.credentialTier,
      category: safeCat,
      title: title.trim().slice(0, 160),
      body: body.trim().slice(0, 3000),
      isPinned: pinned,
      createdAt: nowIso,
    });

    res.status(201).json({ id });
  })
);

app.post(
  '/api/forum/posts/:postId/replies',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx!;
    const { postId } = req.params;
    const { body } = req.body ?? {};
    if (typeof body !== 'string' || body.trim().length < 2) {
      res.status(400).json({ error: 'Reply text is required.' });
      return;
    }

    const postSnap = await firestore.collection(COLLECTIONS.forumPosts).doc(postId).get();
    if (!postSnap.exists) {
      res.status(404).json({ error: 'Discussion thread not found.' });
      return;
    }

    const id = `rep_${crypto.randomUUID().slice(0, 10)}`;
    await firestore.collection(COLLECTIONS.forumReplies).doc(id).set({
      postId,
      authorId: ctx.userId,
      authorName: ctx.fullName,
      authorRole: ctx.role,
      authorCredential: ctx.credentialTier,
      body: body.trim().slice(0, 2000),
      createdAt: new Date().toISOString(),
    });

    res.status(201).json({ id });
  })
);

app.delete(
  '/api/forum/posts/:postId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx!;
    const { postId } = req.params;
    const postRef = firestore.collection(COLLECTIONS.forumPosts).doc(postId);
    const postSnap = await postRef.get();
    if (!postSnap.exists) {
      res.status(404).json({ error: 'Post not found.' });
      return;
    }
    const post = postSnap.data() as { authorId: string };
    if (ctx.role !== 'admin' && post.authorId !== ctx.userId) {
      res.status(403).json({ error: 'You may only delete your own forum posts.' });
      return;
    }
    await postRef.delete();
    await deleteCollectionMatches(COLLECTIONS.forumReplies, 'postId', postId);
    res.json({ ok: true });
  })
);

// Centralized API error middleware (catches Firestore IAM/credential errors cleanly)
app.use('/api', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('API error:', err);
  if (isFirestoreCredentialError(err)) {
    res.status(503).json({
      error:
        'Firebase Admin credentials are missing or invalid on this server. Set FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY) in your hosting environment variables.',
    });
    return;
  }
  if (isFirestorePermissionError(err)) {
    res.status(503).json({
      error:
        'Firestore access denied for the server service account. Grant Cloud Datastore User to the service account in Google Cloud IAM.',
    });
    return;
  }
  res.status(500).json({ error: 'Database or server error occurred.' });
});

export default app;
