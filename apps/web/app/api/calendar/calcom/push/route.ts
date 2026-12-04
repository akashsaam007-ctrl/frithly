import { createHmac } from 'node:crypto';
import { decrypt, safeEqual, verifySigned } from '@frithly/core';
import { db, eq, workspaces } from '@/lib/db';
import { enqueue } from '@/lib/queue';

/**
 * Cal.com webhook: a booking was made or moved. `w` (signed by us) names the workspace; the body must carry
 * that workspace's secret in x-cal-signature-256 (HMAC-SHA256, hex). Then the worker reads the bookings.
 */
export async function POST(req: Request) {
  const wsId = verifySigned('cal', new URL(req.url).searchParams.get('w'));
  if (!wsId) return new Response(null, { status: 403 });
  const raw = await req.text();
  const [ws] = await db.select({ i: workspaces.integrations }).from(workspaces).where(eq(workspaces.id, wsId));
  const secret = ws?.i?.calcom?.hookSecret;
  if (!secret) return new Response(null, { status: 410 }); // disconnected: Cal.com stops retrying
  const want = createHmac('sha256', decrypt(secret)).update(raw).digest('hex');
  if (!safeEqual(want, req.headers.get('x-cal-signature-256') ?? '')) return new Response(null, { status: 401 });
  await enqueue('calendar-sync', { wsId }, `cal:${wsId}`).catch(() => undefined);
  return new Response(null, { status: 200 });
}
