import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, type User } from 'firebase/auth';
import { auth } from './firebase';
import type { DriveFileItem } from '../types';

export const DRIVE_SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
];

const provider = new GoogleAuthProvider();
for (const scope of DRIVE_SCOPES) {
  provider.addScope(scope);
}
provider.setCustomParameters({ prompt: 'consent select_account' });

let isSigningIn = false;
// Strict in-memory access token cache (never stored in localStorage/sessionStorage)
let cachedDriveToken: string | null = null;

export class DriveAuthExpiredError extends Error {
  constructor(message = 'Your Google Drive session expired. Please click "Sign in with Google" to reconnect.') {
    super(message);
    this.name = 'DriveAuthExpiredError';
  }
}

export const initDriveAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user && cachedDriveToken) {
      onAuthSuccess?.(user, cachedDriveToken);
    } else if (!isSigningIn) {
      if (!user) cachedDriveToken = null;
      onAuthFailure?.();
    }
  });
};

export const googleDriveSignIn = async (): Promise<{ user: User; accessToken: string }> => {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Google Drive access token was not returned. Make sure pop-ups are allowed and Drive permissions are checked.');
    }
    cachedDriveToken = credential.accessToken;
    return { user: result.user, accessToken: cachedDriveToken };
  } finally {
    isSigningIn = false;
  }
};

export const getDriveAccessToken = (): string | null => cachedDriveToken;

export const disconnectGoogleDrive = async () => {
  cachedDriveToken = null;
  await auth.signOut().catch(() => {});
};

export function extractDriveFileIdFromInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[a-zA-Z0-9_-]{10,120}$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.endsWith('google.com')) {
      const idParam = parsed.searchParams.get('id');
      if (idParam && /^[a-zA-Z0-9_-]{10,120}$/.test(idParam)) return idParam;
      const pathMatch = parsed.pathname.match(/\/(?:file\/d|d|document\/d|presentation\/d|spreadsheets\/d)\/([a-zA-Z0-9_-]{10,120})/);
      if (pathMatch) return pathMatch[1];
    }
  } catch {
    // Return raw input so user can continue typing
  }
  return trimmed;
}

async function parseGoogleError(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    const apiMessage = data?.error?.message || data?.error_description || data?.error;
    if (typeof apiMessage === 'string' && apiMessage.trim()) {
      return apiMessage;
    }
  } catch {
    // Ignore JSON parse error
  }
  return fallback;
}

export async function listDriveFiles(
  query = '',
  filterKind?: 'video' | 'material'
): Promise<DriveFileItem[]> {
  if (!cachedDriveToken) {
    throw new DriveAuthExpiredError('Connect Google Drive first to browse files.');
  }

  const qParts = ['trashed = false'];
  if (filterKind === 'video') {
    qParts.push(
      "(mimeType contains 'video/' or name contains '.mp4' or name contains '.mov' or name contains '.webm' or name contains '.m4v' or name contains '.mkv')"
    );
  } else if (filterKind === 'material') {
    qParts.push("mimeType != 'application/vnd.google-apps.folder'");
  }

  if (query.trim()) {
    const escaped = query.trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    qParts.push(`name contains '${escaped}'`);
  }

  const params = new URLSearchParams({
    q: qParts.join(' and '),
    fields: 'files(id,name,mimeType,size,modifiedTime)',
    pageSize: '100',
    orderBy: 'modifiedTime desc',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });

  const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, {
    headers: { Authorization: `Bearer ${cachedDriveToken}` },
  });

  if (res.status === 401) {
    cachedDriveToken = null;
    throw new DriveAuthExpiredError();
  }
  if (!res.ok) {
    const msg = await parseGoogleError(res, 'Unable to list Google Drive files. Try reconnecting your Google account.');
    throw new Error(`Google Drive error (${res.status}): ${msg}`);
  }

  const data = await res.json();
  return Array.isArray(data.files) ? data.files : [];
}

export async function uploadFileToDrive(
  file: File,
  onProgress?: (percent: number) => void
): Promise<DriveFileItem & { restrictedProtected?: boolean }> {
  if (!cachedDriveToken) {
    throw new DriveAuthExpiredError('Connect Google Drive first to upload course media.');
  }

  const contentType = file.type || 'application/octet-stream';
  const metadata = {
    name: file.name,
    mimeType: contentType,
  };

  // Step 1: Initiate a Google Drive Resumable Upload session (supports large lecture videos > 5MB)
  const initRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,mimeType,size,modifiedTime',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cachedDriveToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': contentType,
        'X-Upload-Content-Length': String(file.size),
      },
      body: JSON.stringify(metadata),
    }
  );

  if (initRes.status === 401) {
    cachedDriveToken = null;
    throw new DriveAuthExpiredError();
  }
  if (!initRes.ok) {
    const msg = await parseGoogleError(initRes, 'Unable to start Google Drive upload.');
    throw new Error(`Google Drive upload init failed (${initRes.status}): ${msg}`);
  }

  const uploadUrl = initRes.headers.get('Location') || initRes.headers.get('location');
  if (!uploadUrl) {
    throw new Error('Google Drive did not return a resumable upload session URL.');
  }

  // Step 2: Upload raw binary via XMLHttpRequest to track upload progress accurately
  const uploaded = await new Promise<DriveFileItem>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', contentType);

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && evt.total > 0) {
        onProgress?.(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          onProgress?.(100);
          const parsed = JSON.parse(xhr.responseText) as DriveFileItem;
          resolve(parsed);
        } catch {
          reject(new Error('Upload finished, but Google Drive returned an unexpected response.'));
        }
        return;
      }
      if (xhr.status === 401) {
        cachedDriveToken = null;
        reject(new DriveAuthExpiredError());
        return;
      }
      let detail = `HTTP ${xhr.status}`;
      try {
        const parsedErr = JSON.parse(xhr.responseText);
        if (parsedErr?.error?.message) detail = parsedErr.error.message;
      } catch {
        // Ignore parse failure
      }
      reject(new Error(`Google Drive upload failed (${xhr.status}): ${detail}`));
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading file to Google Drive. Check your connection and try again.'));
    };

    xhr.send(file);
  });

  // Step 3: Keep file Restricted (private) and disable download, print, and copy for viewers
  let hardened = false;
  if (cachedDriveToken && uploaded.id) {
    hardened = await hardenRestrictedDriveFile(uploaded.id);
  }

  return { ...uploaded, restrictedProtected: hardened };
}

export async function hardenRestrictedDriveFile(fileId: string): Promise<boolean> {
  if (!cachedDriveToken || !fileId) return false;
  try {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${cachedDriveToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          copyRequiresWriterPermission: true,
          writersCanShare: false,
        }),
      }
    );
    if (res.status === 401) {
      cachedDriveToken = null;
      throw new DriveAuthExpiredError();
    }
    return res.ok;
  } catch (err) {
    if (err instanceof DriveAuthExpiredError) throw err;
    return false;
  }
}

export interface DriveAclSyncResult {
  granted: number;
  revoked: number;
  skippedExternal: string[];
  warnings: string[];
}

export async function grantDriveAccessToUsers(
  fileIds: string[],
  emails: string[]
): Promise<DriveAclSyncResult> {
  if (!cachedDriveToken) {
    throw new DriveAuthExpiredError('Connect Google Drive first to share Restricted course files.');
  }

  const uniqueFiles = Array.from(new Set(fileIds.map((f) => f.trim()).filter(Boolean)));
  const uniqueEmails = Array.from(
    new Set(emails.map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@')))
  );

  const result: DriveAclSyncResult = { granted: 0, revoked: 0, skippedExternal: [], warnings: [] };
  if (uniqueFiles.length === 0 || uniqueEmails.length === 0) return result;

  for (const fileId of uniqueFiles) {
    await hardenRestrictedDriveFile(fileId).catch((err) => {
      if (err instanceof DriveAuthExpiredError) throw err;
    });

    for (const email of uniqueEmails) {
      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?supportsAllDrives=true&sendNotificationEmail=false`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cachedDriveToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            role: 'reader',
            type: 'user',
            emailAddress: email,
          }),
        }
      );

      if (res.status === 401) {
        cachedDriveToken = null;
        throw new DriveAuthExpiredError();
      }
      if (res.status === 403 || res.status === 404) {
        if (!result.skippedExternal.includes(fileId)) {
          result.skippedExternal.push(fileId);
        }
        continue;
      }
      if (!res.ok) {
        const msg = await parseGoogleError(res, `Unable to share Drive file ${fileId} with ${email}.`);
        result.warnings.push(msg);
        continue;
      }
      result.granted += 1;
    }
  }

  return result;
}

export async function revokeDriveAccessFromUsers(
  fileIds: string[],
  emails: string[]
): Promise<DriveAclSyncResult> {
  if (!cachedDriveToken) {
    throw new DriveAuthExpiredError('Connect Google Drive first to revoke Drive access.');
  }

  const uniqueFiles = Array.from(new Set(fileIds.map((f) => f.trim()).filter(Boolean)));
  const emailSet = new Set(emails.map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@')));

  const result: DriveAclSyncResult = { granted: 0, revoked: 0, skippedExternal: [], warnings: [] };
  if (uniqueFiles.length === 0 || emailSet.size === 0) return result;

  for (const fileId of uniqueFiles) {
    const listRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?fields=permissions(id,emailAddress,type,role)&supportsAllDrives=true`,
      {
        headers: { Authorization: `Bearer ${cachedDriveToken}` },
      }
    );

    if (listRes.status === 401) {
      cachedDriveToken = null;
      throw new DriveAuthExpiredError();
    }
    if (listRes.status === 403 || listRes.status === 404) {
      if (!result.skippedExternal.includes(fileId)) {
        result.skippedExternal.push(fileId);
      }
      continue;
    }
    if (!listRes.ok) {
      const msg = await parseGoogleError(listRes, `Unable to inspect Drive permissions for ${fileId}.`);
      result.warnings.push(msg);
      continue;
    }

    const data = (await listRes.json()) as {
      permissions?: Array<{ id?: string; emailAddress?: string; type?: string; role?: string }>;
    };
    const perms = Array.isArray(data.permissions) ? data.permissions : [];

    for (const perm of perms) {
      if (
        perm.id &&
        perm.type === 'user' &&
        perm.role !== 'owner' &&
        perm.emailAddress &&
        emailSet.has(perm.emailAddress.trim().toLowerCase())
      ) {
        const delRes = await fetch(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions/${encodeURIComponent(perm.id)}?supportsAllDrives=true`,
          {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${cachedDriveToken}` },
          }
        );

        if (delRes.status === 401) {
          cachedDriveToken = null;
          throw new DriveAuthExpiredError();
        }
        if (delRes.status === 403) {
          if (!result.skippedExternal.includes(fileId)) {
            result.skippedExternal.push(fileId);
          }
          continue;
        }
        if (delRes.ok) {
          result.revoked += 1;
        }
      }
    }
  }

  return result;
}
