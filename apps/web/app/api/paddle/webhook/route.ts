import { CREDIT_PACK } from '@frithly/core';
import { billingEvents, credits, db } from '@/lib/db';
import { syncSubscription, verifyPaddle } from '@/lib/billing';
import { securityEvent } from '@/lib/guard';

export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyPaddle(raw, req.headers.get('paddle-signature') ?? '', process.env.PADDLE_WEBHOOK_SECRET ?? '')) return new Response('Bad signature', { status: 400 });
  const ev = JSON.parse(raw) as { event_id: string; event_type: string; data: any };
  // Idempotent: Paddle retries, so each event is handled once.
  const [fresh] = await db.insert(billingEvents).values({ id: ev.event_id, type: ev.event_type }).onConflictDoNothing().returning();
  if (!fresh) return Response.json({ ok: true, duplicate: true });
  if (ev.event_type.startsWith('subscription.')) await syncSubscription(ev.data);
  if (ev.event_type === 'transaction.completed' && ev.data.custom_data?.kind === 'credit_pack' && ev.data.custom_data.workspaceId) {
    await db.insert(credits).values({ workspaceId: ev.data.custom_data.workspaceId, delta: CREDIT_PACK.credits, reason: 'pack' });
    await securityEvent('billing.topup_granted', { workspaceId: ev.data.custom_data.workspaceId, detail: { event: ev.event_id, transaction: ev.data.id } });
  }
  // transaction.payment_failed needs nothing here: it's recorded above and the founder alerts read it.
  return Response.json({ ok: true });
}
