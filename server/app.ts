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
  type AdminPermissions,
  type CertificateConfig,
} from './db.ts';
import {
  createNotificationForUsers,
  getAllActiveAdminIds,
  getAllActiveStudentIds,
  getVapidKeys,
  hashSubscriptionEndpoint,
  mergeOwnerPermissions,
  sanitizeAdminPermissions,
  sanitizeLockedPages,
  type StudentPageKey,
} from './engagement.ts';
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
  isOwner?: boolean;
  permissions?: AdminPermissions;
  lockedPages?: StudentPageKey[];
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
    if (sess.userId === 'admin_1') {
      const adminSnap = await firestore.collection(COLLECTIONS.adminAuth).doc('admin_1').get();
      const admin = adminSnap.exists
        ? (adminSnap.data() as { fullName?: string; email?: string })
        : undefined;
      return {
        tokenHash: tHash,
        userId: 'admin_1',
        role: 'admin',
        fullName: admin?.fullName || 'Platform Administrator',
        username: admin?.email || sess.email || ACADEMY_OWNER_EMAIL,
        credentialTier: 'Owner Administrator',
        isOwner: true,
        permissions: mergeOwnerPermissions(),
      };
    }

    const delegatedSnap = await firestore.collection(COLLECTIONS.admins).doc(sess.userId).get();
    if (!delegatedSnap.exists) return null;
    const delegated = delegatedSnap.data() as {
      fullName: string;
      email: string;
      credentialTier?: string;
      status: string;
      permissions?: AdminPermissions;
    };
    if (delegated.status !== 'active') return null;

    return {
      tokenHash: tHash,
      userId: delegatedSnap.id,
      role: 'admin',
      fullName: delegated.fullName,
      username: delegated.email,
      credentialTier: delegated.credentialTier || 'Delegated Administrator',
      isOwner: false,
      permissions: sanitizeAdminPermissions(delegated.permissions),
    };
  }

  const studentSnap = await firestore.collection(COLLECTIONS.students).doc(sess.userId).get();
  if (!studentSnap.exists) return null;
  const student = studentSnap.data() as {
    fullName: string;
    phone: string;
    credentialTier: string;
    status: string;
    lockedPages?: unknown;
  };
  if (student.status !== 'active') return null;

  return {
    tokenHash: tHash,
    userId: studentSnap.id,
    role: 'student',
    fullName: student.fullName,
    username: student.phone,
    credentialTier: student.credentialTier,
    lockedPages: sanitizeLockedPages(student.lockedPages),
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

function isOwnerContext(ctx?: SessionContext): boolean {
  if (!ctx || ctx.role !== 'admin') return false;
  return Boolean(ctx.isOwner) || ctx.userId === 'admin_1' || ctx.username.trim().toLowerCase() === ACADEMY_OWNER_EMAIL;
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

function requireOwnerAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  requireAdmin(req, res, () => {
    if (!isOwnerContext(req.sessionCtx)) {
      res.status(403).json({
        error: `Only the main owner administrator (${ACADEMY_OWNER_EMAIL}) can manage administrator accounts.`,
      });
      return;
    }
    next();
  });
}

function requirePermission(permission: keyof AdminPermissions) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    requireAdmin(req, res, () => {
      if (isOwnerContext(req.sessionCtx) || req.sessionCtx?.permissions?.[permission]) {
        next();
        return;
      }
      res.status(403).json({ error: 'Your administrator account does not have permission for this action.' });
    });
  };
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
        // Also check delegated administrator accounts created by the owner admin
        const delegatedByEmail = normalizedInput.includes('@')
          ? await firestore.collection(COLLECTIONS.admins).where('email', '==', normalizedInput).limit(1).get()
          : await firestore.collection(COLLECTIONS.admins).where('username', '==', normalizedInput).limit(1).get();
        const delDoc = delegatedByEmail.docs[0];
        if (delDoc) {
          const del = delDoc.data() as {
            fullName: string;
            email: string;
            credentialTier?: string;
            passwordHash: string;
            status: string;
            permissions?: AdminPermissions;
          };
          if (del.status === 'active' && typeof del.passwordHash === 'string' && verifyPassword(password, del.passwordHash)) {
            const { rawToken, tokenHash } = generateSessionToken();
            const now = Date.now();
            await firestore.collection(COLLECTIONS.sessions).doc(tokenHash).set({
              userId: delDoc.id,
              role: 'admin',
              email: del.email,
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
                id: delDoc.id,
                role: 'admin',
                fullName: del.fullName,
                username: del.email,
                credentialTier: del.credentialTier || 'Delegated Administrator',
                isOwner: false,
                permissions: sanitizeAdminPermissions(del.permissions),
              },
            });
            return;
          }
        }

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
          credentialTier: 'Owner Administrator',
          isOwner: true,
          permissions: mergeOwnerPermissions(),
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
          lockedPages?: unknown;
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
        lockedPages: sanitizeLockedPages(student.lockedPages),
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
          credentialTier: 'Owner Administrator',
          isOwner: true,
          permissions: mergeOwnerPermissions(),
        },
      });
    };

    if (role === 'admin') {
      if (isAuthorizedAdmin) {
        await signInAsAdmin();
        return;
      }

      // Check delegated admins by verified Gmail address
      const delSnap = await firestore
        .collection(COLLECTIONS.admins)
        .where('email', '==', googleEmail)
        .limit(1)
        .get();
      const delDoc = delSnap.docs[0];
      if (delDoc) {
        const del = delDoc.data() as {
          fullName: string;
          email: string;
          credentialTier?: string;
          status: string;
          permissions?: AdminPermissions;
        };
        if (del.status === 'active') {
          const { rawToken, tokenHash } = generateSessionToken();
          const now = Date.now();
          await firestore.collection(COLLECTIONS.sessions).doc(tokenHash).set({
            userId: delDoc.id,
            role: 'admin',
            email: del.email,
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
              id: delDoc.id,
              role: 'admin',
              fullName: del.fullName,
              username: del.email,
              credentialTier: del.credentialTier || 'Delegated Administrator',
              isOwner: false,
              permissions: sanitizeAdminPermissions(del.permissions),
            },
          });
          return;
        }
      }

      res.status(401).json({
        error: `The Google account (${googleEmail}) is not authorized as an Academy Administrator.`,
      });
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
        lockedPages: sanitizeLockedPages((student as { lockedPages?: unknown }).lockedPages),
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
      ...(ctx.role === 'admin'
        ? { isOwner: isOwnerContext(ctx), permissions: ctx.permissions || mergeOwnerPermissions() }
        : { lockedPages: ctx.lockedPages || [] }),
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
  requirePermission('manageStudents'),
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
  requirePermission('manageStudents'),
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
  requirePermission('manageStudents'),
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
  requirePermission('manageStudents'),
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
  requirePermission('manageStudents'),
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
    const unlockedModuleTitles: string[] = [];
    if (unlock) {
      for (const modId of moduleIds) {
        if (typeof modId === 'string') {
          const modSnap = await firestore.collection(COLLECTIONS.modules).doc(modId).get();
          if (modSnap.exists) {
            const modTitle = String((modSnap.data() as { title?: string }).title || 'Lesson');
            unlockedModuleTitles.push(modTitle);
            batch.set(firestore.collection(COLLECTIONS.studentModuleUnlocks).doc(`${studentId}_${modId}`), {
              studentId,
              moduleId: modId,
              unlockedBy: req.sessionCtx?.userId || 'admin_1',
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

    if (unlock && unlockedModuleTitles.length > 0) {
      void createNotificationForUsers({
        recipientIds: [studentId],
        type: 'module_unlock',
        title:
          unlockedModuleTitles.length === 1
            ? 'New Module Unlocked'
            : `${unlockedModuleTitles.length} Modules Unlocked`,
        body:
          unlockedModuleTitles.length === 1
            ? `You now have access to "${unlockedModuleTitles[0]}". Start learning now!`
            : `Your administrator unlocked ${unlockedModuleTitles.length} new modules for your account.`,
        linkTab: 'courses',
        createdBy: req.sessionCtx?.userId || 'admin_1',
      }).catch(() => {});
    }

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
  requirePermission('manageCourses'),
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
    // Broadcast new course notification + push to all active students
    void getAllActiveStudentIds()
      .then((studentIds) =>
        createNotificationForUsers({
          recipientIds: studentIds,
          type: 'course',
          title: 'New Course Published',
          body: `"${title.trim()}" is now available in the NuEra catalog.`,
          linkTab: 'courses',
          createdBy: req.sessionCtx?.userId || 'admin_1',
        })
      )
      .catch(() => {});
    res.status(201).json({ id });
  })
);

app.put(
  '/api/admin/courses/:courseId',
  requirePermission('manageCourses'),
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
  requirePermission('manageCourses'),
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
  requirePermission('manageCourses'),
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
  requirePermission('manageCourses'),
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
  requirePermission('manageCourses'),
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
  requirePermission('manageCourses'),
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
      res.json({ unlockVersion: 0, curriculumVersion, status: 'active', lockedPages: [] });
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
    const studentData = studentSnap.data() as { status?: string; unlockVersion?: number; lockedPages?: unknown };
    if (studentData.status !== 'active') {
      res.status(401).json({ error: 'This student account is currently suspended.' });
      return;
    }
    const unlockVersion = Number(studentData.unlockVersion) || 0;
    const curriculumVersion = Number(metaSnap.exists ? metaSnap.data()?.curriculumVersion : 0) || 0;
    res.json({
      unlockVersion,
      curriculumVersion,
      status: studentData.status,
      lockedPages: sanitizeLockedPages(studentData.lockedPages),
    });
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
    let studentLockedPages: StudentPageKey[] = [];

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

      const stData = studentSnap.exists
        ? (studentSnap.data() as { unlockVersion?: number; lockedPages?: unknown })
        : undefined;
      unlockVersion = Number(stData?.unlockVersion) || 0;
      studentLockedPages = sanitizeLockedPages(stData?.lockedPages);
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
      lockedPages: studentLockedPages,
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
          void createNotificationForUsers({
            recipientIds: [ctx.userId],
            type: 'achievement',
            title: 'Certificate Earned!',
            body: `Congratulations! Your board certificate (${code}) is ready to view and download.`,
            linkTab: 'certifications',
          }).catch(() => {});
          void getAllActiveAdminIds()
            .then((adminIds) =>
              createNotificationForUsers({
                recipientIds: adminIds,
                type: 'achievement',
                title: 'New Certificate Issued',
                body: `${ctx.fullName} passed the final exam (${score}%) and earned ${code}.`,
                linkTab: 'overview',
              })
            )
            .catch(() => {});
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
        ? (studentSnap.data() as { email?: string; status?: string; lockedPages?: unknown })
        : undefined;
      if (!studentData || studentData.status !== 'active') {
        res.status(401).json({ error: 'Student account is unavailable.' });
        return;
      }
      if (sanitizeLockedPages(studentData.lockedPages).includes('courses')) {
        res.status(403).json({ error: 'The Courses page is currently locked for your account.' });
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
  asyncHandler(async (req, res) => {
    if (req.sessionCtx?.role === 'student' && req.sessionCtx.lockedPages?.includes('forum')) {
      res.status(403).json({ error: 'The Peer Forum page is currently locked for your account.' });
      return;
    }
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
    if (ctx.role === 'student' && ctx.lockedPages?.includes('forum')) {
      res.status(403).json({ error: 'The Peer Forum page is currently locked for your account.' });
      return;
    }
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
    if (ctx.role === 'student' && ctx.lockedPages?.includes('forum')) {
      res.status(403).json({ error: 'The Peer Forum page is currently locked for your account.' });
      return;
    }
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
    const canModerate =
      isOwnerContext(ctx) || (ctx.role === 'admin' && Boolean(ctx.permissions?.manageForum));
    if (!canModerate && post.authorId !== ctx.userId) {
      res.status(403).json({ error: 'You may only delete your own forum posts.' });
      return;
    }
    await postRef.delete();
    await deleteCollectionMatches(COLLECTIONS.forumReplies, 'postId', postId);
    res.json({ ok: true });
  })
);

// ==========================================
// OWNER-ONLY: ADMIN ACCOUNTS & RBAC
// ==========================================

app.post(
  '/api/admin/admins',
  requireOwnerAdmin,
  asyncHandler(async (req, res) => {
    const { fullName, email, username, password, credentialTier, permissions } = req.body ?? {};
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const normalizedUsername =
      typeof username === 'string' && username.trim().length >= 3
        ? username.trim().toLowerCase()
        : normalizedEmail;

    if (
      typeof fullName !== 'string' ||
      fullName.trim().length < 2 ||
      fullName.trim().length > 100 ||
      !normalizedEmail ||
      !isValidEmail(normalizedEmail) ||
      typeof password !== 'string' ||
      password.length < 8 ||
      password.length > 128
    ) {
      res.status(400).json({
        error: 'Provide a valid full name, email address, and password (minimum 8 characters).',
      });
      return;
    }

    if (normalizedEmail === ACADEMY_OWNER_EMAIL) {
      res.status(409).json({ error: 'That email belongs to the main owner administrator.' });
      return;
    }

    const existingEmail = await firestore
      .collection(COLLECTIONS.admins)
      .where('email', '==', normalizedEmail)
      .limit(1)
      .get();
    if (!existingEmail.empty) {
      res.status(409).json({ error: 'An administrator account with this email already exists.' });
      return;
    }

    const id = `adm_${crypto.randomUUID().slice(0, 10)}`;
    const nowIso = new Date().toISOString();
    const safePermissions = sanitizeAdminPermissions(permissions);
    const tier =
      typeof credentialTier === 'string' && credentialTier.trim().length > 0
        ? credentialTier.trim().slice(0, 80)
        : 'Delegated Administrator';

    await firestore.collection(COLLECTIONS.admins).doc(id).set({
      fullName: fullName.trim(),
      email: normalizedEmail,
      username: normalizedUsername,
      credentialTier: tier,
      passwordHash: hashPassword(password),
      status: 'active',
      permissions: safePermissions,
      createdAt: nowIso,
      createdBy: req.sessionCtx!.userId,
    });

    void createNotificationForUsers({
      recipientIds: [id],
      type: 'system',
      title: 'Welcome to NuEra Admin Studio',
      body: `Your administrator account has been created by ${req.sessionCtx!.fullName}.`,
      linkTab: 'overview',
      createdBy: req.sessionCtx!.userId,
    }).catch(() => {});

    res.status(201).json({
      admin: {
        id,
        fullName: fullName.trim(),
        email: normalizedEmail,
        username: normalizedUsername,
        credentialTier: tier,
        status: 'active',
        isOwner: false,
        permissions: safePermissions,
        createdAt: nowIso,
      },
    });
  })
);

app.patch(
  '/api/admin/admins/:adminId',
  requireOwnerAdmin,
  asyncHandler(async (req, res) => {
    const { adminId } = req.params;
    if (adminId === 'admin_1') {
      res.status(400).json({ error: 'The main owner administrator account cannot be restricted here.' });
      return;
    }
    const ref = firestore.collection(COLLECTIONS.admins).doc(adminId);
    const snap = await ref.get();
    if (!snap.exists) {
      res.status(404).json({ error: 'Administrator account not found.' });
      return;
    }

    const { fullName, credentialTier, permissions, status } = req.body ?? {};
    const updates: Record<string, unknown> = {};
    if (typeof fullName === 'string' && fullName.trim().length >= 2) {
      updates.fullName = fullName.trim().slice(0, 100);
    }
    if (typeof credentialTier === 'string' && credentialTier.trim().length >= 2) {
      updates.credentialTier = credentialTier.trim().slice(0, 80);
    }
    if (permissions && typeof permissions === 'object') {
      updates.permissions = sanitizeAdminPermissions(permissions);
    }
    if (status === 'active' || status === 'suspended') {
      updates.status = status;
    }

    await ref.update(updates);
    if (updates.status === 'suspended') {
      await deleteCollectionMatches(COLLECTIONS.sessions, 'userId', adminId);
    }

    void createNotificationForUsers({
      recipientIds: [adminId],
      type: 'system',
      title: 'Administrator Account Updated',
      body: 'Your account status or permissions were updated by the owner administrator.',
      linkTab: 'overview',
      createdBy: req.sessionCtx!.userId,
    }).catch(() => {});

    res.json({ ok: true });
  })
);

app.post(
  '/api/admin/admins/:adminId/reset-password',
  requireOwnerAdmin,
  asyncHandler(async (req, res) => {
    const { adminId } = req.params;
    const { newPassword } = req.body ?? {};
    if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
      res.status(400).json({ error: 'New password must be between 8 and 128 characters.' });
      return;
    }
    const ref = firestore.collection(COLLECTIONS.admins).doc(adminId);
    const snap = await ref.get();
    if (!snap.exists) {
      res.status(404).json({ error: 'Administrator account not found.' });
      return;
    }
    await ref.update({ passwordHash: hashPassword(newPassword) });
    await deleteCollectionMatches(COLLECTIONS.sessions, 'userId', adminId);
    res.json({ ok: true });
  })
);

app.delete(
  '/api/admin/admins/:adminId',
  requireOwnerAdmin,
  asyncHandler(async (req, res) => {
    const { adminId } = req.params;
    if (adminId === 'admin_1') {
      res.status(400).json({ error: 'Cannot delete the owner administrator.' });
      return;
    }
    await firestore.collection(COLLECTIONS.admins).doc(adminId).delete();
    await deleteCollectionMatches(COLLECTIONS.sessions, 'userId', adminId);
    res.json({ ok: true });
  })
);

// ==========================================
// SERVER-SIDE PAGINATED USERS (MAX 10 / PAGE)
// ==========================================

app.get(
  '/api/admin/users',
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
    const pageSize = Math.min(10, Math.max(1, Math.floor(Number(req.query.pageSize) || 10)));
    const search = String(req.query.search || '').trim().toLowerCase();
    const roleFilter = String(req.query.roleFilter || 'all'); // all | student | admin
    const statusFilter = String(req.query.statusFilter || 'all'); // all | active | suspended
    const gmailFilter = String(req.query.gmailFilter || 'all'); // all | missing | linked

    const vaultKey = await getCredentialVaultKey();
    const [studentsSnap, adminsSnap, unlocksSnap] = await Promise.all([
      firestore.collection(COLLECTIONS.students).orderBy('createdAt', 'desc').get(),
      firestore.collection(COLLECTIONS.admins).orderBy('createdAt', 'desc').get(),
      firestore.collection(COLLECTIONS.studentModuleUnlocks).get(),
    ]);

    const unlockMap = new Map<string, string[]>();
    for (const uDoc of unlocksSnap.docs) {
      const u = uDoc.data() as { studentId: string; moduleId: string };
      const arr = unlockMap.get(u.studentId) || [];
      arr.push(u.moduleId);
      unlockMap.set(u.studentId, arr);
    }

    const counts = {
      totalStudents: studentsSnap.size,
      activeStudents: 0,
      suspendedStudents: 0,
      missingGmail: 0,
      totalAdmins: adminsSnap.size,
    };

    type CombinedUser = {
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
    };

    const allStudents: CombinedUser[] = [];
    for (const docSnap of studentsSnap.docs) {
      const s = docSnap.data() as {
        fullName: string;
        phone: string;
        email?: string;
        credentialTier: string;
        passwordEncrypted?: string;
        passwordUpdatedAt?: string;
        status: 'active' | 'suspended';
        createdAt: string;
        lockedPages?: unknown;
      };
      if (s.status === 'active') counts.activeStudents += 1;
      else counts.suspendedStudents += 1;
      if (!s.email) counts.missingGmail += 1;

      allStudents.push({
        kind: 'student',
        id: docSnap.id,
        fullName: s.fullName,
        phone: s.phone,
        email: s.email || null,
        credentialTier: s.credentialTier,
        status: s.status,
        createdAt: s.createdAt || '',
        passwordEncrypted: undefined,
        assignedPassword: s.passwordEncrypted ? decryptCredential(s.passwordEncrypted, vaultKey) : null,
        passwordUpdatedAt: s.passwordUpdatedAt || null,
        unlockedModuleIds: unlockMap.get(docSnap.id) || [],
        lockedPages: sanitizeLockedPages(s.lockedPages),
      } as CombinedUser);
    }

    const allAdmins: CombinedUser[] = adminsSnap.docs.map((docSnap) => {
      const a = docSnap.data() as {
        fullName: string;
        email: string;
        username?: string;
        credentialTier?: string;
        status: 'active' | 'suspended';
        createdAt: string;
        permissions?: AdminPermissions;
      };
      return {
        kind: 'admin',
        id: docSnap.id,
        fullName: a.fullName,
        username: a.username || a.email,
        email: a.email,
        credentialTier: a.credentialTier || 'Delegated Administrator',
        status: a.status,
        createdAt: a.createdAt || '',
        isOwner: false,
        permissions: sanitizeAdminPermissions(a.permissions),
      };
    });

    let combined: CombinedUser[] = [];
    if (roleFilter === 'student') combined = allStudents;
    else if (roleFilter === 'admin') combined = allAdmins;
    else combined = [...allAdmins, ...allStudents];

    const filtered = combined.filter((u) => {
      if (statusFilter === 'active' && u.status !== 'active') return false;
      if (statusFilter === 'suspended' && u.status !== 'suspended') return false;
      if (gmailFilter === 'missing') {
        if (u.kind !== 'student' || u.email) return false;
      }
      if (gmailFilter === 'linked') {
        if (!u.email) return false;
      }
      if (!search) return true;
      return (
        u.fullName.toLowerCase().includes(search) ||
        (u.email || '').toLowerCase().includes(search) ||
        (u.phone || '').toLowerCase().includes(search) ||
        (u.username || '').toLowerCase().includes(search) ||
        u.credentialTier.toLowerCase().includes(search)
      );
    });

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const startIdx = (safePage - 1) * pageSize;
    const items = filtered.slice(startIdx, startIdx + pageSize);

    res.json({
      items,
      pagination: {
        page: safePage,
        pageSize,
        total,
        totalPages,
      },
      counts,
    });
  })
);

// ==========================================
// PER-STUDENT PAGE ACCESS LOCKS
// ==========================================

app.patch(
  '/api/admin/students/:studentId/pages',
  requirePermission('manageStudents'),
  asyncHandler(async (req, res) => {
    const { studentId } = req.params;
    const studentRef = firestore.collection(COLLECTIONS.students).doc(studentId);
    const snap = await studentRef.get();
    if (!snap.exists) {
      res.status(404).json({ error: 'Student not found.' });
      return;
    }

    const lockedPages = sanitizeLockedPages(req.body?.lockedPages);
    await studentRef.update({
      lockedPages,
      unlockVersion: Date.now(),
    });

    void createNotificationForUsers({
      recipientIds: [studentId],
      type: 'system',
      title: 'Page Access Updated',
      body:
        lockedPages.length === 0
          ? 'All academy pages are now unlocked for your account.'
          : 'Your administrator updated which academy pages are visible to your account.',
      linkTab: 'courses',
      createdBy: req.sessionCtx!.userId,
    }).catch(() => {});

    res.json({ ok: true, lockedPages });
  })
);

// ==========================================
// NOTIFICATIONS (MAX 20 RECENT, 10 PER PAGE) & WEB PUSH
// ==========================================

app.get(
  '/api/notifications',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const ctx = req.sessionCtx!;
    const MAX_TOTAL = 20;
    const limit = Math.min(10, Math.max(1, Math.floor(Number(req.query.limit) || 10)));
    const offset = Math.min(MAX_TOTAL, Math.max(0, Math.floor(Number(req.query.offset) || 0)));

    const snap = await firestore
      .collection(COLLECTIONS.notifications)
      .where('recipientId', '==', ctx.userId)
      .limit(100)
      .get();

    const sortedAll = snap.docs
      .map((d) => {
        const data = d.data() as {
          type: string;
          title: string;
          body: string;
          linkTab?: string | null;
          read?: boolean;
          createdAt: string;
        };
        return {
          id: d.id,
          type: data.type || 'announcement',
          title: data.title || 'Notification',
          body: data.body || '',
          linkTab: data.linkTab || null,
          read: Boolean(data.read),
          createdAt: data.createdAt || '',
        };
      })
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, MAX_TOTAL);

    const unreadCount = sortedAll.filter((n) => !n.read).length;
    const items = sortedAll.slice(offset, offset + limit);
    const hasMore = offset + items.length < sortedAll.length && offset + items.length < MAX_TOTAL;

    res.json({
      notifications: items,
      unreadCount,
      totalAvailable: sortedAll.length,
      hasMore,
    });
  })
);

app.get(
  '/api/notifications/unread-count',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const ctx = req.sessionCtx!;
    const snap = await firestore
      .collection(COLLECTIONS.notifications)
      .where('recipientId', '==', ctx.userId)
      .limit(100)
      .get();

    const sortedTop20 = snap.docs
      .map((d) => ({
        read: Boolean((d.data() as { read?: boolean }).read),
        createdAt: String((d.data() as { createdAt?: string }).createdAt || ''),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 20);

    res.json({
      unreadCount: sortedTop20.filter((n) => !n.read).length,
    });
  })
);

app.post(
  '/api/notifications/read',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx!;
    const { notificationId, markAll } = req.body ?? {};
    if (markAll === true) {
      const snap = await firestore
        .collection(COLLECTIONS.notifications)
        .where('recipientId', '==', ctx.userId)
        .where('read', '==', false)
        .limit(100)
        .get();
      if (!snap.empty) {
        const batch = firestore.batch();
        for (const docSnap of snap.docs) {
          batch.update(docSnap.ref, { read: true });
        }
        await batch.commit();
      }
      res.json({ ok: true });
      return;
    }

    if (typeof notificationId === 'string' && notificationId.trim()) {
      const ref = firestore.collection(COLLECTIONS.notifications).doc(notificationId.trim());
      const snap = await ref.get();
      if (snap.exists && (snap.data() as { recipientId?: string }).recipientId === ctx.userId) {
        await ref.update({ read: true });
      }
    }
    res.json({ ok: true });
  })
);

app.post(
  '/api/admin/notifications/broadcast',
  requirePermission('manageAnnouncements'),
  asyncHandler(async (req, res) => {
    const { title, body, type, target } = req.body ?? {};
    if (
      typeof title !== 'string' ||
      typeof body !== 'string' ||
      title.trim().length < 2 ||
      body.trim().length < 4
    ) {
      res.status(400).json({ error: 'Title and message body are required.' });
      return;
    }

    const safeType = ['offer', 'announcement', 'course'].includes(type) ? type : 'announcement';
    const recipientIds: string[] = [];

    if (target === 'admins') {
      recipientIds.push(...(await getAllActiveAdminIds()));
    } else if (target === 'all') {
      const [sIds, aIds] = await Promise.all([getAllActiveStudentIds(), getAllActiveAdminIds()]);
      recipientIds.push(...sIds, ...aIds);
    } else {
      recipientIds.push(...(await getAllActiveStudentIds()));
    }

    await createNotificationForUsers({
      recipientIds,
      type: safeType,
      title: title.trim(),
      body: body.trim(),
      linkTab: safeType === 'course' ? 'courses' : undefined,
      createdBy: req.sessionCtx!.userId,
      sendPush: true,
    });

    res.status(201).json({ ok: true, sentCount: new Set(recipientIds).size });
  })
);

app.get(
  '/api/notifications/push-public-key',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const keys = await getVapidKeys();
    res.json({ publicKey: keys.publicKey });
  })
);

app.post(
  '/api/notifications/push-subscribe',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx!;
    const { subscription } = req.body ?? {};
    if (!subscription || typeof subscription.endpoint !== 'string' || !subscription.endpoint.startsWith('https://')) {
      res.status(400).json({ error: 'Valid push subscription endpoint is required.' });
      return;
    }

    const subId = hashSubscriptionEndpoint(subscription.endpoint);
    await firestore.collection(COLLECTIONS.pushSubscriptions).doc(subId).set({
      userId: ctx.userId,
      role: ctx.role,
      subscription: {
        endpoint: subscription.endpoint,
        keys: subscription.keys || {},
      },
      updatedAt: new Date().toISOString(),
    });

    res.json({ ok: true });
  })
);

app.delete(
  '/api/notifications/push-subscribe',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx!;
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
    if (endpoint) {
      const subId = hashSubscriptionEndpoint(endpoint);
      const ref = firestore.collection(COLLECTIONS.pushSubscriptions).doc(subId);
      const snap = await ref.get();
      if (snap.exists && (snap.data() as { userId?: string }).userId === ctx.userId) {
        await ref.delete();
      }
    }
    res.json({ ok: true });
  })
);

// ==========================================
// PRIVATE SUPPORT CHAT (STUDENT <-> ADMINS ONLY)
// ==========================================

app.get(
  '/api/chat/unread-count',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const ctx = req.sessionCtx!;
    if (ctx.role === 'admin') {
      const snap = await firestore.collection(COLLECTIONS.chatThreads).limit(200).get();
      const total = snap.docs.reduce(
        (sum, d) => sum + (Number((d.data() as { unreadForAdmin?: number }).unreadForAdmin) || 0),
        0
      );
      res.json({ unreadCount: total });
      return;
    }

    const threadSnap = await firestore.collection(COLLECTIONS.chatThreads).doc(ctx.userId).get();
    const unread = threadSnap.exists
      ? Number((threadSnap.data() as { unreadForStudent?: number }).unreadForStudent) || 0
      : 0;
    res.json({ unreadCount: unread });
  })
);

app.get(
  '/api/chat/threads',
  requireAdmin,
  asyncHandler(async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const snap = await firestore.collection(COLLECTIONS.chatThreads).limit(200).get();
    const threads = snap.docs
      .map((d) => {
        const data = d.data() as Record<string, any>;
        return {
          id: d.id,
          studentId: data.studentId || d.id,
          studentName: data.studentName || 'Student',
          studentPhone: data.studentPhone || '',
          studentTier: data.studentTier || '',
          lastMessage: data.lastMessage || '',
          lastSenderRole: data.lastSenderRole || 'student',
          lastMessageAt: data.lastMessageAt || '',
          unreadForAdmin: Number(data.unreadForAdmin) || 0,
          unreadForStudent: Number(data.unreadForStudent) || 0,
        };
      })
      .sort((a, b) => String(b.lastMessageAt).localeCompare(String(a.lastMessageAt)));

    res.json({ threads });
  })
);

app.get(
  '/api/chat/messages',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const ctx = req.sessionCtx!;
    const targetStudentId =
      ctx.role === 'admin' ? String(req.query.studentId || '').trim() : ctx.userId;

    if (!targetStudentId) {
      res.json({ messages: [] });
      return;
    }

    // Enforce strict isolation: students may only ever read their own thread
    if (ctx.role === 'student' && targetStudentId !== ctx.userId) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const messagesSnap = await firestore
      .collection(COLLECTIONS.chatMessages)
      .where('threadId', '==', targetStudentId)
      .limit(120)
      .get();

    const messages = messagesSnap.docs
      .map((d) => {
        const m = d.data() as Record<string, any>;
        return {
          id: d.id,
          threadId: m.threadId,
          senderId: m.senderId,
          senderRole: m.senderRole,
          senderName: m.senderName,
          body: m.body,
          createdAt: m.createdAt || '',
        };
      })
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));

    // Clear unread counter for the reader
    const threadRef = firestore.collection(COLLECTIONS.chatThreads).doc(targetStudentId);
    const threadSnap = await threadRef.get();
    if (threadSnap.exists) {
      if (ctx.role === 'admin' && Number(threadSnap.data()?.unreadForAdmin) > 0) {
        await threadRef.update({ unreadForAdmin: 0 });
      } else if (ctx.role === 'student' && Number(threadSnap.data()?.unreadForStudent) > 0) {
        await threadRef.update({ unreadForStudent: 0 });
      }
    }

    res.json({ messages });
  })
);

app.post(
  '/api/chat/messages',
  requireAuth,
  asyncHandler(async (req, res) => {
    const ctx = req.sessionCtx!;
    const rawBody = req.body?.body;
    if (typeof rawBody !== 'string' || !rawBody.trim()) {
      res.status(400).json({ error: 'Message text cannot be empty.' });
      return;
    }
    const cleanBody = rawBody.trim().slice(0, 1500);
    const nowIso = new Date().toISOString();

    const targetStudentId =
      ctx.role === 'admin' ? String(req.body?.studentId || '').trim() : ctx.userId;

    if (!targetStudentId) {
      res.status(400).json({ error: 'Recipient student is required.' });
      return;
    }

    const studentSnap = await firestore.collection(COLLECTIONS.students).doc(targetStudentId).get();
    if (!studentSnap.exists) {
      res.status(404).json({ error: 'Student account not found.' });
      return;
    }
    const studentData = studentSnap.data() as {
      fullName: string;
      phone: string;
      credentialTier?: string;
    };

    const threadRef = firestore.collection(COLLECTIONS.chatThreads).doc(targetStudentId);
    const existingThread = await threadRef.get();
    const prevAdminUnread = existingThread.exists
      ? Number(existingThread.data()?.unreadForAdmin) || 0
      : 0;
    const prevStudentUnread = existingThread.exists
      ? Number(existingThread.data()?.unreadForStudent) || 0
      : 0;

    const msgId = `msg_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const messageDoc = {
      threadId: targetStudentId,
      senderId: ctx.userId,
      senderRole: ctx.role,
      senderName: ctx.fullName,
      body: cleanBody,
      createdAt: nowIso,
    };

    const batch = firestore.batch();
    batch.set(firestore.collection(COLLECTIONS.chatMessages).doc(msgId), messageDoc);
    batch.set(
      threadRef,
      {
        studentId: targetStudentId,
        studentName: studentData.fullName,
        studentPhone: studentData.phone,
        studentTier: studentData.credentialTier || '',
        lastMessage: cleanBody.slice(0, 160),
        lastSenderRole: ctx.role,
        lastMessageAt: nowIso,
        unreadForAdmin: ctx.role === 'student' ? prevAdminUnread + 1 : 0,
        unreadForStudent: ctx.role === 'admin' ? prevStudentUnread + 1 : 0,
      },
      { merge: true }
    );
    await batch.commit();

    // Send notification + push notification
    if (ctx.role === 'student') {
      void getAllActiveAdminIds()
        .then((adminIds) =>
          createNotificationForUsers({
            recipientIds: adminIds,
            type: 'chat',
            title: `Message from ${studentData.fullName}`,
            body: cleanBody.slice(0, 140),
            linkTab: 'chat',
            createdBy: ctx.userId,
          })
        )
        .catch(() => {});
    } else {
      void createNotificationForUsers({
        recipientIds: [targetStudentId],
        type: 'chat',
        title: `Reply from NuEra Admin (${ctx.fullName})`,
        body: cleanBody.slice(0, 140),
        linkTab: 'chat',
        createdBy: ctx.userId,
      }).catch(() => {});
    }

    res.status(201).json({
      message: { id: msgId, ...messageDoc },
    });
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
