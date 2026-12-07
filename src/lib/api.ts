// Strict in-memory session token store (never written to localStorage or sessionStorage)
let sessionToken: string | null = null;

export function setAuthToken(token: string | null) {
  sessionToken = token;
}

export function getAuthToken(): string | null {
  return sessionToken;
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit & { tokenOverride?: string } = {}
): Promise<T> {
  const headers = new Headers(options.headers);
  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  const activeToken = options.tokenOverride ?? sessionToken;
  if (activeToken) {
    headers.set('Authorization', `Bearer ${activeToken}`);
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    if (typeof data === 'object' && data && 'error' in data) {
      msg = String(data.error);
    } else if (res.status === 403) {
      msg = 'Access denied (403). Check that your account is authorized for this portal or refresh the page.';
    }
    throw new Error(msg);
  }
  return data as T;
}
