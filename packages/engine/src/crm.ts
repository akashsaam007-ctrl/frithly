/**
 * One-way CRM sync clients: Frithly → the user's CRM. HubSpot and Pipedrive live here; crm-token.ts has the other
 * pasted-key CRMs, crm-oauth.ts the sign-in ones. Find-or-create by domain/name and email,
 * so nothing is duplicated; nothing in the CRM is ever deleted or overwritten except a deal's stage.
 *
 *   HubSpot: a private app token (scopes: crm.objects.companies/contacts/deals read+write, crm.schemas.deals.read).
 *   Pipedrive: the personal API token from Settings → Personal preferences → API.
 */
import { unpackCrmSecret, type CrmProvider } from '@frithly/core';
import { attio, capsule, close, copper, freshsales, insightly, keap } from './crm-token';
import { dynamics, salesforce, zoho } from './crm-oauth';

export type { CrmProvider };
export type DealStage = 'replied' | 'meeting' | 'won' | 'lost';

export interface Crm {
  /** Checks the token; returns a label for the account, shown on the Integrations page. */
  verify(): Promise<string>;
  company(c: { domain: string; name: string }): Promise<string>;
  person(p: { email: string; name: string; title?: string | null }, companyId: string): Promise<string>;
  deal(d: { title: string; stage: DealStage; companyId: string; personId?: string | null; existingId?: string | null }): Promise<string>;
  note(n: { text: string; at: Date; companyId: string; personId?: string | null; dealId?: string | null }): Promise<string>;
}

export class CrmError extends Error {
  constructor(message: string, public status: number) { super(message); }
  /** The token is wrong or revoked: stop syncing until the user reconnects. */
  get auth() { return this.status === 401 || this.status === 403; }
}

export async function call<T>(url: string, init: RequestInit & { label: string }): Promise<T> {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) {
    const body = await r.text().catch(() => '');
    throw new CrmError(`${init.label}: ${r.status} ${body.slice(0, 200)}`, r.status);
  }
  return (r.status === 204 ? undefined : await r.json()) as T;
}

export const split = (name: string) => { const p = name.trim().split(/\s+/); return { first: p[0] ?? '', last: p.slice(1).join(' ') }; };

/* ---------- HubSpot ---------- */

export function hubspot(token: string, base = process.env.HUBSPOT_API_URL ?? 'https://api.hubapi.com'): Crm {
  const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const req = <T>(method: string, path: string, body?: unknown) => call<T>(base + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined, label: `HubSpot ${method} ${path.split('?')[0]}` });
  const find = async (obj: string, prop: string, value: string) =>
    (await req<{ results: { id: string }[] }>('POST', `/crm/v3/objects/${obj}/search`, { filterGroups: [{ filters: [{ propertyName: prop, operator: 'EQ', value }] }], limit: 1 })).results[0]?.id ?? null;
  const link = (from: string, id: string, to: string, toId: string) => req('PUT', `/crm/v4/objects/${from}/${id}/associations/default/${to}/${toId}`);
  let stages: Promise<{ pipeline: string; open: string[]; won: string; lost: string }> | null = null;
  const pipeline = () => (stages ??= req<{ results: { id: string; displayOrder: number; stages: { id: string; displayOrder: number; metadata: { isClosed?: string; probability?: string } }[] }[] }>('GET', '/crm/v3/pipelines/deals')
    .then(({ results }) => {
      const p = results.find((x) => x.id === 'default') ?? results.sort((a, b) => a.displayOrder - b.displayOrder)[0];
      const st = [...p.stages].sort((a, b) => a.displayOrder - b.displayOrder);
      const closed = st.filter((s) => s.metadata.isClosed === 'true');
      return {
        pipeline: p.id,
        open: st.filter((s) => s.metadata.isClosed !== 'true').map((s) => s.id),
        won: closed.find((s) => Number(s.metadata.probability) === 1)?.id ?? 'closedwon',
        lost: closed.find((s) => Number(s.metadata.probability) === 0)?.id ?? 'closedlost',
      };
    }));
  return {
    async verify() {
      const a = await req<{ portalId: number }>('GET', '/account-info/v3/details');
      await req('GET', '/crm/v3/objects/contacts?limit=1'); // proves the CRM scopes, not just the token
      return `HubSpot account ${a.portalId}`;
    },
    async company(c) {
      return (await find('companies', 'domain', c.domain)) ?? (await req<{ id: string }>('POST', '/crm/v3/objects/companies', { properties: { domain: c.domain, name: c.name } })).id;
    },
    async person(p, companyId) {
      const id = (await find('contacts', 'email', p.email)) ?? (await req<{ id: string }>('POST', '/crm/v3/objects/contacts', { properties: { email: p.email, firstname: split(p.name).first, lastname: split(p.name).last, ...(p.title ? { jobtitle: p.title } : {}) } })).id;
      await link('contacts', id, 'companies', companyId);
      return id;
    },
    async deal(d) {
      const s = await pipeline();
      const dealstage = d.stage === 'won' ? s.won : d.stage === 'lost' ? s.lost : d.stage === 'meeting' ? (s.open[1] ?? s.open[0]) : s.open[0];
      if (d.existingId) { await req('PATCH', `/crm/v3/objects/deals/${d.existingId}`, { properties: { dealstage } }); return d.existingId; }
      const { id } = await req<{ id: string }>('POST', '/crm/v3/objects/deals', { properties: { dealname: d.title, pipeline: s.pipeline, dealstage } });
      await link('deals', id, 'companies', d.companyId);
      if (d.personId) await link('deals', id, 'contacts', d.personId);
      return id;
    },
    async note(n) {
      const { id } = await req<{ id: string }>('POST', '/crm/v3/objects/notes', { properties: { hs_note_body: n.text, hs_timestamp: n.at.toISOString() } });
      await link('notes', id, 'companies', n.companyId);
      if (n.personId) await link('notes', id, 'contacts', n.personId);
      if (n.dealId) await link('notes', id, 'deals', n.dealId);
      return id;
    },
  };
}

/* ---------- Pipedrive ---------- */

export function pipedrive(token: string, base = process.env.PIPEDRIVE_API_URL ?? 'https://api.pipedrive.com/v1'): Crm {
  const req = <T>(method: string, path: string, body?: unknown) =>
    call<{ data: T }>(`${base}${path}${path.includes('?') ? '&' : '?'}api_token=${encodeURIComponent(token)}`, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, label: `Pipedrive ${method} ${path.split('?')[0]}` }).then((r) => r.data);
  const search = async (kind: 'organizations' | 'persons', term: string, field: string) =>
    (await req<{ items: { item: { id: number } }[] }>('GET', `/${kind}/search?term=${encodeURIComponent(term)}&fields=${field}&exact_match=true&limit=1`)).items[0]?.item.id ?? null;
  let stages: Promise<number[]> | null = null;
  const openStages = () => (stages ??= req<{ id: number; pipeline_id: number; order_nr: number }[]>('GET', '/stages').then((all) => {
    const first = Math.min(...all.map((s) => s.pipeline_id));
    return all.filter((s) => s.pipeline_id === first).sort((a, b) => a.order_nr - b.order_nr).map((s) => s.id);
  }));
  return {
    async verify() {
      const me = await req<{ company_name?: string; name?: string }>('GET', '/users/me');
      return `Pipedrive · ${me.company_name ?? me.name ?? 'connected'}`;
    },
    async company(c) {
      // Pipedrive has no standard domain field on organizations, so match on the name.
      const id = (await search('organizations', c.name, 'name')) ?? (await req<{ id: number }>('POST', '/organizations', { name: c.name })).id;
      return String(id);
    },
    async person(p, companyId) {
      const id = (await search('persons', p.email, 'email')) ?? (await req<{ id: number }>('POST', '/persons', { name: p.name, email: [{ value: p.email, primary: true, label: 'work' }], org_id: Number(companyId), ...(p.title ? { job_title: p.title } : {}) })).id;
      return String(id);
    },
    async deal(d) {
      if (d.stage === 'won' || d.stage === 'lost') {
        if (!d.existingId) d.existingId = String((await req<{ id: number }>('POST', '/deals', { title: d.title, org_id: Number(d.companyId), ...(d.personId ? { person_id: Number(d.personId) } : {}) })).id);
        await req('PUT', `/deals/${d.existingId}`, { status: d.stage });
        return d.existingId;
      }
      const s = await openStages();
      const stage_id = d.stage === 'meeting' ? (s[1] ?? s[0]) : s[0];
      if (d.existingId) { await req('PUT', `/deals/${d.existingId}`, { stage_id }); return d.existingId; }
      return String((await req<{ id: number }>('POST', '/deals', { title: d.title, org_id: Number(d.companyId), ...(d.personId ? { person_id: Number(d.personId) } : {}), stage_id })).id);
    },
    async note(n) {
      return String((await req<{ id: number }>('POST', '/notes', { content: n.text.replace(/\n/g, '<br>'), org_id: Number(n.companyId), ...(n.personId ? { person_id: Number(n.personId) } : {}), ...(n.dealId ? { deal_id: Number(n.dealId) } : {}) })).id);
    },
  };
}

/**
 * The client for a stored secret. OAuth CRMs refresh their access token on first use; when the CRM hands back a
 * new refresh token, onSecret gets the new secret so the caller can save it.
 */
export function crmClient(provider: CrmProvider, secret: string, onSecret?: (s: string) => Promise<void>): Crm {
  const f = unpackCrmSecret(secret);
  switch (provider) {
    case 'hubspot': return hubspot(f.token);
    case 'pipedrive': return pipedrive(f.token);
    case 'freshsales': return freshsales(f.domain, f.token);
    case 'close': return close(f.token);
    case 'copper': return copper(f.email, f.token);
    case 'attio': return attio(f.token);
    case 'capsule': return capsule(f.token);
    case 'insightly': return insightly(f.url, f.token);
    case 'keap': return keap(f.token);
    case 'salesforce': return salesforce(f, onSecret);
    case 'zoho': return zoho(f, onSecret);
    case 'dynamics': return dynamics(f, onSecret);
  }
}
