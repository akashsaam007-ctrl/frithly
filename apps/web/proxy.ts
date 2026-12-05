import { NextResponse, type NextRequest } from 'next/server';

/**
 * Teaser mode (on unless TEASER_MODE=0): the public only sees the teaser at /.
 * You can still open the real app: visit /?preview=<TEASER_PREVIEW_KEY> once and a cookie lets you through.
 */
const OPEN = [/^\/$/, /^\/box$/, /^\/api\/waitlist$/, /^\/api\/preview$/, /^\/privacy$/, /^\/terms$/, /^\/refund$/, /^\/pricing$/, /^\/u\//, /^\/api\/paddle\/webhook$/, /^\/checkout$/, /^\/api\/health$/, /^\/api\/admin\/enter$/, /^\/suspended$/, /^\/api\/calendar\/(google|microsoft|calcom)\/push$/];

export function proxy(req: NextRequest) {
  // "View as user" opens read-only: refuse every change (server actions are POSTs) until the founder unlocks it.
  if (req.cookies.get('fr_ro')?.value === '1' && req.method !== 'GET' && req.method !== 'HEAD' && !req.nextUrl.pathname.startsWith('/api/admin/'))
    return new NextResponse('Read-only: you are viewing as this user. Use “Allow changes” in the banner first.', { status: 403 });
  if (process.env.TEASER_MODE === '0') return NextResponse.next();
  const key = process.env.TEASER_PREVIEW_KEY;
  const url = req.nextUrl;
  if (key && url.searchParams.get('preview') === key) {
    const res = NextResponse.redirect(new URL('/app', req.url));
    res.cookies.set('fr_preview', key, { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 30 * 86_400, path: '/' });
    return res;
  }
  if (key && req.cookies.get('fr_preview')?.value === key) return NextResponse.next();
  if (OPEN.some((r) => r.test(url.pathname))) return NextResponse.next();
  return NextResponse.redirect(new URL('/', req.url));
}

export const config = { matcher: ['/((?!_next/|landing/|logo.png|favicon|robots.txt).*)'] };
