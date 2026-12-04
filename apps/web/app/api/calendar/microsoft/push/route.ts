import { verifySigned } from '@frithly/core';
import { enqueue } from '@/lib/queue';

/**
 * Microsoft Graph change notifications for the Outlook calendar. On subscribe, Graph sends a validationToken that
 * must be echoed as plain text. After that each notification carries our signed clientState: it says which workspace.
 */
export async function POST(req: Request) {
  const v = new URL(req.url).searchParams.get('validationToken');
  if (v) return new Response(v, { status: 200, headers: { 'content-type': 'text/plain' } });
  const body = (await req.json().catch(() => ({}))) as { value?: { clientState?: string }[] };
  const ids = new Set((body.value ?? []).map((n) => verifySigned('cal', n.clientState)).filter((x): x is string => !!x));
  for (const wsId of ids) await enqueue('calendar-sync', { wsId }, `cal:${wsId}`).catch(() => undefined);
  // Graph wants a 202 quickly, even when nothing matched, or it retries and then drops the subscription.
  return new Response(null, { status: 202 });
}
