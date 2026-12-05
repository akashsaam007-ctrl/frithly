/**
 * Real spend for the founder's margin view.
 * Anthropic: the organisation's API cost this month (needs an Admin API key, sk-ant-admin..., not the normal key).
 * shortcut: uses the legacy /cost_report endpoint (still served); move to /analytics/cost when it leaves beta.
 */
export async function anthropicMonthUsd(adminKey: string, now = new Date()): Promise<number> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  let cents = 0, page: string | null = null;
  for (let i = 0; i < 5; i++) {
    const u = new URL('https://api.anthropic.com/v1/organizations/cost_report');
    u.searchParams.set('starting_at', start);
    u.searchParams.set('limit', '31');
    if (page) u.searchParams.set('page', page);
    const r = await fetch(u, { headers: { 'x-api-key': adminKey, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`Anthropic cost report ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = (await r.json()) as { data: { results: { amount: string }[] }[]; has_more: boolean; next_page: string | null };
    // Amounts are in cents, as decimal strings.
    for (const b of j.data) for (const x of b.results) cents += Number(x.amount) || 0;
    if (!j.has_more || !j.next_page) break;
    page = j.next_page;
  }
  return Math.round(cents) / 100;
}

/** LeadMagic credits left on your account (free call). */
export async function leadmagicCredits(apiKey: string): Promise<number> {
  const r = await fetch('https://api.leadmagic.io/v1/credits', { headers: { 'X-API-Key': apiKey }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`LeadMagic credits ${r.status}`);
  return Number(((await r.json()) as { credits: number }).credits) || 0;
}

/** Posts to a Slack incoming webhook. */
export async function postSlack(webhook: string, text: string) {
  const r = await fetch(webhook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`Slack ${r.status}`);
}
