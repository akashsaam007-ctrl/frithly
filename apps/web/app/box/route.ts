/** `curl -sL frithly.com/box | bash` sets up a Frithly test machine (see infra/INSTABOX.md). */
const SCRIPT = 'https://raw.githubusercontent.com/akashsaam007-ctrl/frithly/main/infra/instabox-setup.sh';

export const dynamic = 'force-dynamic';

export async function GET() {
  const r = await fetch(SCRIPT, { cache: 'no-store' });
  if (!r.ok) return new Response(`echo "Could not fetch the setup script (${r.status}). Try again in a minute."\n`, { status: 502, headers: { 'content-type': 'text/plain' } });
  return new Response(await r.text(), { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
}
