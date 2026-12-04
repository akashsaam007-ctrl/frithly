import { verifySigned } from '@frithly/core';
import { enqueue } from '@/lib/queue';

/**
 * Google Calendar push: a change on a watched calendar. Google sends no event data, only "something changed";
 * the channel token (signed by us) says which workspace, and the worker reads what changed.
 */
export async function POST(req: Request) {
  const wsId = verifySigned('cal', req.headers.get('x-goog-channel-token'));
  // "sync" is the handshake when a channel opens: nothing to read yet.
  if (wsId && req.headers.get('x-goog-resource-state') !== 'sync') await enqueue('calendar-sync', { wsId }, `cal:${wsId}`).catch(() => undefined);
  return new Response(null, { status: wsId ? 200 : 403 });
}
