import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { and, count, db, desc, eq, gt, previews } from '@/lib/db';
import { parseBuyer, sha256 } from '@frithly/core';
import { explainWhyNow, previewSearch } from '@frithly/engine';

export const maxDuration = 30;

/** Fresh searches allowed per visitor per hour, and for everyone per day. Cached answers don't count. */
const PER_VISITOR_HOUR = 4;
const PER_DAY = Number(process.env.PREVIEW_DAILY_CAP ?? 300);
const DAY = 86_400_000;

/**
 * The landing page's live search. Answers with the top company only (no contacts) and how many more were found;
 * the rest stay here until sign-up, when the first 5 move into the new workspace.
 */
export async function POST(req: Request) {
  const { buyer: raw } = (await req.json().catch(() => ({}))) as { buyer?: string };
  const buyer = String(raw ?? '').trim().slice(0, 400);
  if (buyer.length < 3) return NextResponse.json({ error: 'Describe your buyer in a few words.' }, { status: 400 });
  const p = parseBuyer(buyer);
  // The note depends on what they sell, so the exact words are part of the key.
  const key = JSON.stringify([p.industries, p.sizes, p.countries, p.roles.toLowerCase(), buyer.toLowerCase().replace(/\s+/g, ' ')].map((x) => (Array.isArray(x) ? [...x].sort() : x)));

  const [cached] = await db.select().from(previews).where(and(eq(previews.key, key), gt(previews.createdAt, new Date(Date.now() - DAY)))).orderBy(desc(previews.createdAt)).limit(1);
  let row = cached;
  if (!row) {
    const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown';
    const ipHash = sha256(`${ip}:${process.env.ENCRYPTION_KEY ?? ''}`);
    const [[mine], [all]] = await Promise.all([
      db.select({ n: count() }).from(previews).where(and(eq(previews.ipHash, ipHash), gt(previews.createdAt, new Date(Date.now() - 3_600_000)))),
      db.select({ n: count() }).from(previews).where(gt(previews.createdAt, new Date(Date.now() - DAY))),
    ]);
    // Over a limit: no live search, the page keeps its labelled example. Protects the news and lookup sources.
    if (mine.n >= PER_VISITOR_HOUR || all.n >= PER_DAY) return NextResponse.json({ limited: true, total: 0 });
    const brief = { offer: '', industries: p.industries, sizes: p.sizes, countries: p.countries, titles: p.roles ? [p.roles] : [], keywords: [] };
    const results = await Promise.race([previewSearch(brief), new Promise<never[]>((ok) => setTimeout(() => ok([]), 25_000))]).catch(() => []);
    if (results[0]) results[0].why = await Promise.race([explainWhyNow({ company: results[0].name, offer: buyer, signal: results[0].signal, headline: results[0].title, source: results[0].source }), new Promise<string>((ok) => setTimeout(() => ok(''), 8000))]);
    [row] = await db.insert(previews).values({ key, buyer, results, ipHash }).returning();
  }
  const top = row.results[0];
  if (top) (await cookies()).set('frithly_preview', row.id, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: DAY / 1000, path: '/' });
  return NextResponse.json({
    total: row.results.length,
    top: top ? { name: top.name, domain: top.domain, signal: top.signal, title: top.title, source: top.source, at: top.at, why: top.why ?? '' } : null,
  });
}
