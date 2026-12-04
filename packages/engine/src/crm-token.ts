/**
 * Close, connected with a pasted API key. Same contract as HubSpot/Pipedrive in crm.ts: find-or-create the company
 * (by website), the person (by email) and one deal whose stage follows
 * Frithly; each email becomes a note. Nothing is deleted.
 *
 * Stages: "replied" is the pipeline's first open stage, "meeting" the second; won/lost are the CRM's won/lost
 * state or the closed stages it marks as won/lost.
 */
import { call, CrmError, split, type Crm, type DealStage } from './crm';

type Req = <T>(method: string, path: string, body?: unknown) => Promise<T>;
const client = (name: string, base: string, headers: Record<string, string>): Req => (method, path, body) =>
  call(base + path, { method, headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body), label: `${name} ${method} ${path.split('?')[0]}` });

/** The stage to use for a Frithly status, from the pipeline's open stages in order. */
export const openStage = <T>(open: T[], stage: DealStage) => (stage === 'meeting' ? (open[1] ?? open[0]) : open[0]);
const basic = (user: string, pass = '') => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
const q = encodeURIComponent;
const lazy = <T>(f: () => Promise<T>) => { let p: Promise<T> | null = null; return () => (p ??= f()); };

/* ---------- Close (a "lead" is a company; contacts live inside it) ---------- */

export function close(token: string, base = process.env.CLOSE_API_URL ?? 'https://api.close.com/api/v1'): Crm {
  const req = client('Close', base, { Authorization: basic(token) });
  const statuses = lazy(async () => {
    const { data } = await req<{ data: { id: string; status_type: 'active' | 'won' | 'lost' }[] }>('GET', '/status/opportunity/');
    return { open: data.filter((s) => s.status_type === 'active').map((s) => s.id), won: data.find((s) => s.status_type === 'won')?.id, lost: data.find((s) => s.status_type === 'lost')?.id };
  });
  return {
    async verify() { const me = await req<{ email: string; organizations?: { name: string }[] }>('GET', '/me/'); return `Close · ${me.organizations?.[0]?.name ?? me.email}`; },
    async company(c) {
      const found = await req<{ data: { id: string }[] }>('POST', '/data/search/', {
        query: { type: 'and', queries: [{ type: 'object_type', object_type: 'lead' }, { type: 'field_condition', field: { type: 'regular_field', object_type: 'lead', field_name: 'url' }, condition: { type: 'text', mode: 'full_words', value: c.domain } }] },
        _limit: 1,
      });
      return found.data[0]?.id ?? (await req<{ id: string }>('POST', '/lead/', { name: c.name, url: `https://${c.domain}` })).id;
    },
    async person(p, leadId) {
      const { data } = await req<{ data: { id: string; emails: { email: string }[] }[] }>('GET', `/contact/?lead_id=${q(leadId)}&_fields=id,emails`);
      const hit = data.find((x) => x.emails.some((e) => e.email.toLowerCase() === p.email.toLowerCase()));
      return hit?.id ?? (await req<{ id: string }>('POST', '/contact/', { lead_id: leadId, name: p.name, title: p.title ?? undefined, emails: [{ email: p.email, type: 'office' }] })).id;
    },
    async deal(d) {
      const s = await statuses();
      const status_id = d.stage === 'won' ? s.won : d.stage === 'lost' ? s.lost : openStage(s.open, d.stage);
      if (d.existingId) { await req('PUT', `/opportunity/${d.existingId}/`, { status_id }); return d.existingId; }
      return (await req<{ id: string }>('POST', '/opportunity/', { lead_id: d.companyId, contact_id: d.personId ?? undefined, status_id, note: d.title })).id;
    },
    async note(n) { return (await req<{ id: string }>('POST', '/activity/note/', { lead_id: n.companyId, contact_id: n.personId ?? undefined, note: n.text })).id; },
  };
}

