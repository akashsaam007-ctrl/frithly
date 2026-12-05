import { db, waitlist } from '@/lib/db';
import { sendSystemMail } from '@/lib/mailer';
import { allow, clientIp } from '@/lib/guard';

/** Teaser waitlist. Saves to the database; if there's no database yet, emails the owner instead. */
export async function POST(req: Request) {
  let body: { email?: string; company?: string };
  try { body = await req.json(); } catch { return Response.json({ error: 'Enter your email.' }, { status: 400 }); }
  if (body.company) return Response.json({ ok: true }); // honeypot filled: a bot, pretend it worked
  const email = String(body.email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 200) return Response.json({ error: 'That email doesn’t look right. Check it and try again.' }, { status: 400 });

  // Per IP, shared across server instances: 5 a minute.
  if (process.env.DATABASE_URL && !(await allow(`waitlist:ip:${await clientIp()}`, 5, 60))) return Response.json({ error: 'Too many tries. Wait a minute and try again.' }, { status: 429 });

  const source = req.headers.get('referer') ?? null;
  if (process.env.DATABASE_URL) {
    try {
      await db.insert(waitlist).values({ email, source }).onConflictDoNothing();
      return Response.json({ ok: true });
    } catch (e) {
      console.error('waitlist db', e);
    }
  }
  const notify = process.env.WAITLIST_NOTIFY_EMAIL;
  if (notify && process.env.SYSTEM_SMTP_HOST) {
    try {
      await sendSystemMail(notify, `Waitlist: ${email}`, `${email} joined the Frithly waitlist.\nFrom: ${source ?? 'direct'}\nAt: ${new Date().toISOString()}`);
      return Response.json({ ok: true });
    } catch (e) {
      console.error('waitlist mail', e);
    }
  }
  console.error('waitlist: no DATABASE_URL and no WAITLIST_NOTIFY_EMAIL + SYSTEM_SMTP_HOST, signup not saved:', email);
  return Response.json({ error: 'Signups are paused for a moment. Email hello@frithly.com and we’ll add you.' }, { status: 503 });
}
