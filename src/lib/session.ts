export interface SessionPayload {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  exp: number;
}

function b64urlEncode(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(str: string): Uint8Array {
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacSign(payload: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return b64urlEncode(new Uint8Array(sig));
}

export async function signSession(payload: SessionPayload, secret: string): Promise<string> {
  const json = JSON.stringify(payload);
  const payloadB64 = b64urlEncode(new TextEncoder().encode(json));
  const sig = await hmacSign(payloadB64, secret);
  return `${payloadB64}.${sig}`;
}

export async function verifySession(value: string, secret: string): Promise<SessionPayload | null> {
  const dot = value.indexOf('.');
  if (dot === -1) return null;

  const payloadB64 = value.slice(0, dot);
  const receivedSig = value.slice(dot + 1);

  const expectedSig = await hmacSign(payloadB64, secret);
  if (!safeEqual(receivedSig, expectedSig)) return null;

  try {
    const json = new TextDecoder().decode(b64urlDecode(payloadB64));
    const data = JSON.parse(json) as SessionPayload;

    if (!data.exp || data.exp < Date.now()) return null;
    if (!data.id || !data.username || !data.role) return null;

    return data;
  } catch {
    return null;
  }
}

export const SESSION_COOKIE = 'ak-gallery-session';
export const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30 days in seconds

export function getSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error(
      'SESSION_SECRET is not set. The app refuses to start without it. ' +
      'Generate one with: openssl rand -base64 48',
    );
  }
  return secret;
}
