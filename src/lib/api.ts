// Strict in-memory session token store (never written to localStorage or sessionStorage)
let sessionToken: string | null = null;

export function setAuthToken(token: string | null) {
  sessionToken = token;
}

export function getAuthToken(): string | null {
  return sessionToken;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit & { tokenOverride?: string } = {}
): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'NuEra');
  }
  const activeToken = options.tokenOverride ?? sessionToken;
  if (activeToken) {
    headers.set('Authorization', `Bearer ${activeToken}`);
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    if (typeof data === 'object' && data && 'error' in data) {
      msg = String(data.error);
    } else if (res.status === 403) {
      msg = 'Access denied (403). Check that your account is authorized for this portal or refresh the page.';
    } else if (res.status === 404 && path.startsWith('/api/')) {
      msg = 'Backend API (/api) was not found on this host. Make sure the Node.js server is running alongside the frontend.';
    }
    throw new ApiError(msg, res.status);
  }
  if (path.startsWith('/api/') && !contentType.includes('application/json')) {
    throw new Error(
      'Backend API (/api) returned HTML instead of JSON. Static-only hosts (like Cloudflare static Workers) must also run or proxy the Node.js Express server.'
    );
  }
  return data as T;
}
