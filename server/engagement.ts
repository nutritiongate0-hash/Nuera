import crypto from 'node:crypto';
import * as webpush from 'web-push';
import {
  ALL_ADMIN_PERMISSIONS,
  COLLECTIONS,
  firestore,
  type AdminPermissions,
} from './db.ts';

export type StudentPageKey = 'courses' | 'certifications' | 'forum' | 'profile';
export const VALID_STUDENT_PAGES: readonly StudentPageKey[] = [
  'courses',
  'certifications',
  'forum',
  'profile',
] as const;

export function sanitizeLockedPages(raw: unknown): StudentPageKey[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<StudentPageKey>();
  for (const item of raw) {
    if (typeof item === 'string' && (VALID_STUDENT_PAGES as readonly string[]).includes(item)) {
      seen.add(item as StudentPageKey);
    }
  }
  return Array.from(seen);
}

export function sanitizeAdminPermissions(raw: unknown): AdminPermissions {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    manageCourses: Boolean(obj.manageCourses),
    manageStudents: Boolean(obj.manageStudents),
    manageAnnouncements: Boolean(obj.manageAnnouncements),
    manageForum: Boolean(obj.manageForum),
    // Requirement: all users with Admin role can view & respond to support chats
    viewChat: true,
  };
}

export function mergeOwnerPermissions(): AdminPermissions {
  return { ...ALL_ADMIN_PERMISSIONS };
}

interface VapidKeyPair {
  publicKey: string;
  privateKey: string;
}

let cachedVapidKeys: VapidKeyPair | null = null;
let vapidConfigured = false;

export async function getVapidKeys(): Promise<VapidKeyPair> {
  if (cachedVapidKeys) return cachedVapidKeys;

  const envPublic = process.env.VAPID_PUBLIC_KEY?.trim();
  const envPrivate = process.env.VAPID_PRIVATE_KEY?.trim();
  if (envPublic && envPrivate) {
    cachedVapidKeys = { publicKey: envPublic, privateKey: envPrivate };
  } else {
    const docRef = firestore.collection(COLLECTIONS.serverConfig).doc('vapid_keys');
    const snap = await docRef.get();
    const existing = snap.exists
      ? (snap.data() as { publicKey?: string; privateKey?: string })
      : undefined;
    if (existing?.publicKey && existing?.privateKey) {
      cachedVapidKeys = {
        publicKey: existing.publicKey,
        privateKey: existing.privateKey,
      };
    } else {
      const generated = webpush.generateVAPIDKeys();
      await docRef.set({
        publicKey: generated.publicKey,
        privateKey: generated.privateKey,
        createdAt: new Date().toISOString(),
      });
      cachedVapidKeys = generated;
    }
  }

  if (!vapidConfigured) {
    const contactEmail = process.env.ADMIN_EMAIL?.trim() || 'nutritiongate0@gmail.com';
    const subject = contactEmail.startsWith('mailto:') ? contactEmail : `mailto:${contactEmail}`;
    webpush.setVapidDetails(subject, cachedVapidKeys.publicKey, cachedVapidKeys.privateKey);
    vapidConfigured = true;
  }

  return cachedVapidKeys;
}

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export async function sendPushToRecipients(
  recipientIds: string[],
  payload: PushPayload
): Promise<void> {
  const uniqueIds = Array.from(new Set(recipientIds.filter(Boolean)));
  if (uniqueIds.length === 0) return;

  try {
    await getVapidKeys();
    const bodyString = JSON.stringify({
      title: payload.title.slice(0, 120),
      body: payload.body.slice(0, 260),
      url: payload.url && payload.url.startsWith('/') ? payload.url : '/',
      tag: payload.tag || 'nuera-notification',
    });

    // Firestore 'in' queries allow up to 30 items per chunk
    const chunks: string[][] = [];
    for (let i = 0; i < uniqueIds.length; i += 30) {
      chunks.push(uniqueIds.slice(i, i + 30));
    }

    const staleRefs: FirebaseFirestore.DocumentReference[] = [];
    const sendTasks: Promise<void>[] = [];

    for (const chunk of chunks) {
      const snap = await firestore
        .collection(COLLECTIONS.pushSubscriptions)
        .where('userId', 'in', chunk)
        .get();
      for (const docSnap of snap.docs) {
        const sub = docSnap.data() as {
          subscription?: webpush.PushSubscription;
        };
        if (!sub?.subscription?.endpoint) {
          staleRefs.push(docSnap.ref);
          continue;
        }
        sendTasks.push(
          webpush
            .sendNotification(sub.subscription, bodyString)
            .then(() => {})
            .catch((err: any) => {
              const statusCode = Number(err?.statusCode || 0);
              if (statusCode === 404 || statusCode === 410) {
                staleRefs.push(docSnap.ref);
              }
            })
        );
      }
    }

    await Promise.allSettled(sendTasks);
    if (staleRefs.length > 0) {
      const batch = firestore.batch();
      for (const ref of staleRefs.slice(0, 450)) {
        batch.delete(ref);
      }
      await batch.commit().catch(() => {});
    }
  } catch (err) {
    console.error('[push delivery skipped]', err);
  }
}

export async function getAllActiveAdminIds(): Promise<string[]> {
  const ids = new Set<string>(['admin_1']);
  try {
    const snap = await firestore
      .collection(COLLECTIONS.admins)
      .where('status', '==', 'active')
      .limit(100)
      .get();
    for (const docSnap of snap.docs) {
      ids.add(docSnap.id);
    }
  } catch {
    // Owner admin still receives notification
  }
  return Array.from(ids);
}

export async function getAllActiveStudentIds(): Promise<string[]> {
  const snap = await firestore
    .collection(COLLECTIONS.students)
    .where('status', '==', 'active')
    .limit(500)
    .get();
  return snap.docs.map((d) => d.id);
}

export type NotificationType =
  | 'course'
  | 'module_unlock'
  | 'offer'
  | 'announcement'
  | 'chat'
  | 'achievement'
  | 'system';

export async function createNotificationForUsers(params: {
  recipientIds: string[];
  type: NotificationType;
  title: string;
  body: string;
  linkTab?: string;
  createdBy?: string;
  sendPush?: boolean;
}): Promise<void> {
  const uniqueIds = Array.from(new Set(params.recipientIds.filter(Boolean)));
  if (uniqueIds.length === 0) return;

  const nowIso = new Date().toISOString();
  const title = params.title.trim().slice(0, 120);
  const body = params.body.trim().slice(0, 320);

  // Batch writes (Firestore max 500 ops per batch)
  for (let i = 0; i < uniqueIds.length; i += 400) {
    const chunk = uniqueIds.slice(i, i + 400);
    const batch = firestore.batch();
    for (const recipientId of chunk) {
      const id = `ntf_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
      batch.set(firestore.collection(COLLECTIONS.notifications).doc(id), {
        recipientId,
        type: params.type,
        title,
        body,
        linkTab: params.linkTab || null,
        read: false,
        createdBy: params.createdBy || null,
        createdAt: nowIso,
      });
    }
    await batch.commit();
  }

  if (params.sendPush !== false) {
    // Non-blocking push delivery
    void sendPushToRecipients(uniqueIds, {
      title,
      body,
      url: '/',
      tag: `nuera-${params.type}`,
    });
  }
}

export function hashSubscriptionEndpoint(endpoint: string): string {
  return crypto.createHash('sha256').update(endpoint).digest('hex').slice(0, 32);
}
