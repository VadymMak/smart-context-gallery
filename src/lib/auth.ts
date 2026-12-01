import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { timingSafeEqual } from 'node:crypto';
import { nanoid } from 'nanoid';
import { verifyUser, loadUsers, saveUsers, type User } from '@/lib/users';

const SESSION_COOKIE = 'ak-gallery-session';
const SESSION_MAX_AGE = 60 * 60 * 24 * 30; // 30 days in seconds

function getSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'SESSION_SECRET is not set. The app refuses to start without it. ' +
        'Generate one with: openssl rand -base64 48',
      );
    }
    return 'dev-only-insecure-fallback-do-not-use-in-production';
  }
  return secret;
}

function base64url(buf: ArrayBuffer): string {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function base64urlToBuffer(str: string): Buffer {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(padded, 'base64');
}

async function hmacSign(payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(getSecret()),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return base64url(sig);
}

interface SessionPayload {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'member';
  exp: number;
}

function makeSessionValue(user: User): string {
  const payload: SessionPayload = {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    exp: Date.now() + SESSION_MAX_AGE * 1000,
  };
  return JSON.stringify(payload);
}

async function signPayload(json: string): Promise<string> {
  const payloadB64 = base64url(new TextEncoder().encode(json).buffer as ArrayBuffer);
  const sig = await hmacSign(payloadB64);
  return `${payloadB64}.${sig}`;
}

async function verifyAndParse(cookie: string): Promise<User | null> {
  const dot = cookie.indexOf('.');
  if (dot === -1) return null;

  const payloadB64 = cookie.slice(0, dot);
  const receivedSig = cookie.slice(dot + 1);

  const expectedSig = await hmacSign(payloadB64);

  const a = base64urlToBuffer(receivedSig);
  const b = base64urlToBuffer(expectedSig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const json = Buffer.from(
      payloadB64.replace(/-/g, '+').replace(/_/g, '/'),
      'base64',
    ).toString('utf-8');
    const data = JSON.parse(json) as SessionPayload;

    if (!data.exp || data.exp < Date.now()) return null;
    if (!data.id || !data.username || !data.role) return null;

    return {
      id: data.id,
      username: data.username,
      displayName: data.displayName,
      role: data.role,
      createdAt: '',
    };
  } catch {
    return null;
  }
}

// ── Public API ──────────────────────────────────────────────────────────────

async function ensureAdminExists(): Promise<void> {
  const seed = process.env.ADMIN_SEED;
  if (!seed) return;

  const store = await loadUsers();
  const userEntries = seed.split(',');

  for (const entry of userEntries) {
    const [username, password, displayName, role] = entry.split(':');
    if (!username || !password) continue;

    if (store.users.find((u) => u.username === username)) continue;

    const passwordHash = await bcrypt.hash(password, 10);
    store.users.push({
      id: `user_${nanoid(16)}`,
      username,
      displayName: displayName || username,
      role: (role as 'admin' | 'member') || 'member',
      createdAt: new Date().toISOString(),
      passwordHash,
    });
    console.log(`[auth] User "${username}" created from ADMIN_SEED`);
  }

  await saveUsers(store);
}

export async function authenticateUser(username: string, password: string): Promise<User | null> {
  await ensureAdminExists();
  return verifyUser(username, password);
}

export async function getCurrentUser(): Promise<User | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(SESSION_COOKIE)?.value;
  if (!raw) return null;
  return verifyAndParse(raw);
}

export async function isAuthenticated(): Promise<boolean> {
  return (await getCurrentUser()) !== null;
}

export async function setAuthCookies(response: NextResponse, user: User): Promise<NextResponse> {
  const json = makeSessionValue(user);
  const signed = await signPayload(json);
  response.cookies.set(SESSION_COOKIE, signed, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: SESSION_MAX_AGE,
    path: '/',
  });
  return response;
}

export async function requireAuth(): Promise<NextResponse | null> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return null;
}

export async function requireAdmin(): Promise<NextResponse | null> {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (user.role !== 'admin') {
    return NextResponse.json({ error: 'Admin required' }, { status: 403 });
  }
  return null;
}
