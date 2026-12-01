import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import { nanoid } from 'nanoid';
import { verifyUser, loadUsers, saveUsers, type User } from '@/lib/users';
import {
  signSession,
  verifySession,
  SESSION_COOKIE,
  SESSION_MAX_AGE,
  type SessionPayload,
} from '@/lib/session';

function getSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) {
    throw new Error(
      'SESSION_SECRET is not set. The app refuses to start without it. ' +
      'Generate one with: openssl rand -base64 48',
    );
  }
  return secret;
}

function makeSessionPayload(user: User): SessionPayload {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    exp: Date.now() + SESSION_MAX_AGE * 1000,
  };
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

  const payload = await verifySession(raw, getSecret());
  if (!payload) return null;

  return {
    id: payload.id,
    username: payload.username,
    displayName: payload.displayName,
    role: payload.role,
    createdAt: '',
  };
}

export async function isAuthenticated(): Promise<boolean> {
  return (await getCurrentUser()) !== null;
}

export async function setAuthCookies(response: NextResponse, user: User): Promise<NextResponse> {
  const payload = makeSessionPayload(user);
  const signed = await signSession(payload, getSecret());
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
