import { NextResponse, type NextRequest } from 'next/server';

/** First gate: the IP allowlist (ADMIN_IPS) and a session cookie. The session itself is checked on every page and action. */
export function proxy(req: NextRequest) {
  const ip = (req.headers.get('x-forwarded-for')?.split(',')[0] ?? req.headers.get('x-real-ip') ?? '').trim();
  const list = (process.env.ADMIN_IPS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (list.length && !list.includes(ip)) return new NextResponse('Not found', { status: 404 });
  if (req.nextUrl.pathname !== '/login' && !req.cookies.get('fa_s')) return NextResponse.redirect(new URL('/login', req.url));
  return NextResponse.next();
}

export const config = { matcher: ['/((?!_next/|favicon).*)'] };
