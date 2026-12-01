import { NextRequest, NextResponse } from 'next/server';
import { verifySession, getSecret, SESSION_COOKIE } from '@/lib/session';

// Matching is literal prefix: pathname === p || pathname.startsWith(p + '/').
// A page path being public does NOT make its API path public — /api/share
// is a different prefix from /share and must be listed separately.
const PUBLIC_PATHS = ['/login', '/api/auth', '/share', '/api/share'];
const PUBLIC_EXACT = ['/api/admin/generate-thumbs'];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'))) {
    return NextResponse.next();
  }

  if (PUBLIC_EXACT.some((p) => pathname === p)) {
    return NextResponse.next();
  }

  const raw = request.cookies.get(SESSION_COOKIE)?.value;
  const session = raw
    ? await verifySession(raw, getSecret())
    : null;

  if (!session) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
