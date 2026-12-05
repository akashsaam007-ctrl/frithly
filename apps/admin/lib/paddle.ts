import 'server-only';

/** Minimal Paddle API client for the admin (discounts). PADDLE_ENV=live uses live; anything else the sandbox. */
export async function paddle<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const key = process.env.PADDLE_API_KEY;
  if (!key) throw new Error('PADDLE_API_KEY is not set (Keys).');
  const base = process.env.PADDLE_ENV === 'live' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com';
  const r = await fetch(base + path, { method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  const j = (await r.json().catch(() => ({}))) as { data?: T; error?: { detail?: string } };
  if (!r.ok) throw new Error(`Paddle ${r.status}: ${j.error?.detail ?? 'request failed'}`);
  return j.data as T;
}
export const paddleDashboard = () => (process.env.PADDLE_ENV === 'live' ? 'https://vendors.paddle.com' : 'https://sandbox-vendors.paddle.com');
