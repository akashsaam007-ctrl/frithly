/**
 * CRMs connected with "Sign in with …": Salesforce and Zoho CRM.
 * We store the refresh token (plus the instance address) and get a fresh access token at the start of each sync.
 *
 * Server setup (each is optional; a CRM without its keys shows "Not set up on this server"):
 *   Salesforce: an External Client App / Connected App with scopes api + refresh_token,
 *               callback {APP_URL}/api/crm/salesforce/callback → SALESFORCE_CLIENT_ID, SALESFORCE_CLIENT_SECRET.
 *   Zoho:       a Server-based client at api-console.zoho.com (enable multi-DC),
 *               callback {APP_URL}/api/crm/zoho/callback → ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET.
 */
import { call, CrmError, split, type Crm } from './crm';
import { openStage } from './crm-token';

type Secret = Record<string, string>;
type Save = (s: string) => Promise<void>;
type Tokens = { access_token: string; refresh_token?: string; instance_url?: string; api_domain?: string };

const env = (k: string) => process.env[k] ?? '';
const SF_LOGIN = () => env('SALESFORCE_LOGIN_URL') || 'https://login.salesforce.com';
const ZOHO_ACCOUNTS = 'https://accounts.zoho.com';
const ZOHO_SCOPES = 'ZohoCRM.modules.ALL,ZohoCRM.settings.fields.READ,ZohoCRM.org.READ';

/** Zoho tells us which data centre the account lives in; only accept Zoho's own accounts servers. */
const zohoAccounts = (raw?: string | null) => (raw && /^https:\/\/accounts\.zoho\.[a-z.]+$/.test(raw) ? raw : ZOHO_ACCOUNTS);

export function crmAuthUrl(provider: 'salesforce' | 'zoho', state: string, redirectUri: string): string {
  if (provider === 'salesforce') return `${SF_LOGIN()}/services/oauth2/authorize?${new URLSearchParams({ response_type: 'code', client_id: env('SALESFORCE_CLIENT_ID'), redirect_uri: redirectUri, scope: 'api refresh_token', state, prompt: 'consent' })}`;
  return `${ZOHO_ACCOUNTS}/oauth/v2/auth?${new URLSearchParams({ response_type: 'code', client_id: env('ZOHO_CLIENT_ID'), redirect_uri: redirectUri, scope: ZOHO_SCOPES, access_type: 'offline', prompt: 'consent', state })}`;
}

async function tokenPost(url: string, body: Record<string, string>, label: string): Promise<Tokens> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body), signal: AbortSignal.timeout(20_000) });
  const d = (await r.json().catch(() => ({}))) as Tokens & { error?: string; error_description?: string };
  // A refused refresh token means the user revoked access: treat it like a bad API key (401) so sync pauses.
  if (!r.ok || !d.access_token) throw new CrmError(`${label}: ${d.error_description ?? d.error ?? r.status}`, d.error === 'invalid_grant' || r.status === 400 || r.status === 401 ? 401 : r.status);
  return d;
}

/** Turns the sign-in code into the secret we store. */
export async function crmExchangeCode(provider: 'salesforce' | 'zoho', code: string, redirectUri: string, extra: { accountsServer?: string | null } = {}): Promise<Secret> {
  const grant = { grant_type: 'authorization_code', code, redirect_uri: redirectUri };
  if (provider === 'salesforce') {
    const t = await tokenPost(`${SF_LOGIN()}/services/oauth2/token`, { ...grant, client_id: env('SALESFORCE_CLIENT_ID'), client_secret: env('SALESFORCE_CLIENT_SECRET') }, 'Salesforce sign-in');
    return { refresh: t.refresh_token!, instance: t.instance_url!, login: SF_LOGIN() };
  }
  const accounts = zohoAccounts(extra.accountsServer);
  const t = await tokenPost(`${accounts}/oauth/v2/token`, { ...grant, client_id: env('ZOHO_CLIENT_ID'), client_secret: env('ZOHO_CLIENT_SECRET') }, 'Zoho sign-in');
  return { refresh: t.refresh_token!, accounts, api: t.api_domain ?? 'https://www.zohoapis.com' };
}

/** A fresh access token per client; a rotated refresh token is handed to save(). */
function accessToken(s: Secret, refresh: () => Promise<Tokens>, save?: Save) {
  let p: Promise<string> | null = null;
  return () => (p ??= refresh().then(async (t) => {
    if (t.refresh_token && t.refresh_token !== s.refresh) { s.refresh = t.refresh_token; await save?.(JSON.stringify(s)); }
    return t.access_token;
  }));
}

/* ---------- Salesforce ---------- */

export function salesforce(s: Secret, save?: Save, version = 'v62.0'): Crm {
  const token = accessToken(s, () => tokenPost(`${s.login || SF_LOGIN()}/services/oauth2/token`, { grant_type: 'refresh_token', refresh_token: s.refresh, client_id: env('SALESFORCE_CLIENT_ID'), client_secret: env('SALESFORCE_CLIENT_SECRET') }, 'Salesforce token'), save);
  const req = async <T>(method: string, path: string, body?: unknown) =>
    call<T>(`${s.instance}/services/data/${version}${path}`, { method, headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), label: `Salesforce ${method} ${path.split('?')[0]}` });
  const soql = async (query: string) => (await req<{ records: { Id: string }[] }>('GET', `/query?q=${encodeURIComponent(query)}`)).records[0]?.Id ?? null;
  const lit = (v: string) => `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  let stages: Promise<{ open: string[]; won?: string; lost?: string }> | null = null;
  const pipeline = () => (stages ??= req<{ records: { ApiName: string; IsClosed: boolean; IsWon: boolean }[] }>('GET', `/query?q=${encodeURIComponent('SELECT ApiName, IsClosed, IsWon FROM OpportunityStage WHERE IsActive = true ORDER BY SortOrder')}`)
    .then(({ records: r }) => ({ open: r.filter((x) => !x.IsClosed).map((x) => x.ApiName), won: r.find((x) => x.IsClosed && x.IsWon)?.ApiName, lost: r.find((x) => x.IsClosed && !x.IsWon)?.ApiName })));
  const created = async (obj: string, body: unknown) => (await req<{ id: string }>('POST', `/sobjects/${obj}`, body)).id;
  return {
    async verify() {
      const { records } = await req<{ records: { Name: string }[] }>('GET', `/query?q=${encodeURIComponent('SELECT Name FROM Organization LIMIT 1')}`);
      return `Salesforce · ${records[0]?.Name ?? new URL(s.instance).host}`;
    },
    async company(c) {
      return (await soql(`SELECT Id FROM Account WHERE Website LIKE ${lit(`%${c.domain}%`)} LIMIT 1`)) ?? created('Account', { Name: c.name, Website: `https://${c.domain}` });
    },
    async person(p, companyId) {
      const { first, last } = split(p.name);
      return (await soql(`SELECT Id FROM Contact WHERE Email = ${lit(p.email)} LIMIT 1`)) ?? created('Contact', { FirstName: first, LastName: last || first || p.email, Email: p.email, Title: p.title ?? undefined, AccountId: companyId });
    },
    async deal(d) {
      const st = await pipeline();
      const StageName = d.stage === 'won' ? st.won : d.stage === 'lost' ? st.lost : openStage(st.open, d.stage);
      if (d.existingId) { await req('PATCH', `/sobjects/Opportunity/${d.existingId}`, { StageName }); return d.existingId; }
      const close = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10); // CloseDate is required; a month out
      const id = await created('Opportunity', { Name: d.title, StageName, CloseDate: close, AccountId: d.companyId });
      if (d.personId) await created('OpportunityContactRole', { OpportunityId: id, ContactId: d.personId, IsPrimary: true });
      return id;
    },
    async note(n) {
      const [subject, ...rest] = n.text.split('\n');
      return created('Task', { Subject: subject.slice(0, 255), Description: rest.join('\n').trim().slice(0, 32000), Status: 'Completed', ActivityDate: n.at.toISOString().slice(0, 10), WhatId: n.dealId ?? n.companyId, ...(n.personId ? { WhoId: n.personId } : {}) });
    },
  };
}

/* ---------- Zoho CRM ---------- */

export function zoho(s: Secret, save?: Save): Crm {
  const token = accessToken(s, () => tokenPost(`${zohoAccounts(s.accounts)}/oauth/v2/token`, { grant_type: 'refresh_token', refresh_token: s.refresh, client_id: env('ZOHO_CLIENT_ID'), client_secret: env('ZOHO_CLIENT_SECRET') }, 'Zoho token'), save);
  const req = async <T>(method: string, path: string, body?: unknown) =>
    call<T>(`${s.api}/crm/v6${path}`, { method, headers: { Authorization: `Zoho-oauthtoken ${await token()}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), label: `Zoho ${method} ${path.split('?')[0]}` });
  // Search answers 204 (no body) when nothing matches.
  const first = async (path: string) => ((await req<{ data: { id: string }[] } | undefined>('GET', path))?.data[0]?.id ?? null);
  const insert = async (mod: string, rec: unknown) => (await req<{ data: { details: { id: string } }[] }>('POST', `/${mod}`, { data: [rec] })).data[0].details.id;
  let stages: Promise<{ open: string[]; won?: string; lost?: string }> | null = null;
  const pipeline = () => (stages ??= req<{ fields: { api_name: string; pick_list_values: { actual_value: string; sequence_number: number; forecast_type?: string }[] }[] }>('GET', '/settings/fields?module=Deals')
    .then(({ fields }) => {
      const v = [...(fields.find((f) => f.api_name === 'Stage')?.pick_list_values ?? [])].sort((a, b) => a.sequence_number - b.sequence_number);
      const kind = (x: (typeof v)[number]) => `${x.forecast_type ?? ''} ${x.actual_value}`.toLowerCase();
      return { open: v.filter((x) => !/won|lost/.test(kind(x))).map((x) => x.actual_value), won: v.find((x) => /won/.test(kind(x)))?.actual_value, lost: v.find((x) => /lost/.test(kind(x)))?.actual_value };
    }));
  return {
    async verify() { const { org } = await req<{ org: { company_name: string }[] }>('GET', '/org'); await pipeline(); return `Zoho CRM · ${org[0]?.company_name ?? 'connected'}`; },
    async company(c) {
      return (await first(`/Accounts/search?criteria=${encodeURIComponent(`(Website:equals:${c.domain})`)}&per_page=1`)) ?? insert('Accounts', { Account_Name: c.name, Website: `https://${c.domain}` });
    },
    async person(p, companyId) {
      const { first: fn, last } = split(p.name);
      return (await first(`/Contacts/search?email=${encodeURIComponent(p.email)}&per_page=1`)) ?? insert('Contacts', { First_Name: fn, Last_Name: last || fn || p.email, Email: p.email, Title: p.title ?? undefined, Account_Name: { id: companyId } });
    },
    async deal(d) {
      const st = await pipeline();
      const Stage = d.stage === 'won' ? st.won : d.stage === 'lost' ? st.lost : openStage(st.open, d.stage);
      if (d.existingId) { await req('PUT', '/Deals', { data: [{ id: d.existingId, Stage }] }); return d.existingId; }
      return insert('Deals', { Deal_Name: d.title, Stage, Closing_Date: new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10), Account_Name: { id: d.companyId }, ...(d.personId ? { Contact_Name: { id: d.personId } } : {}) });
    },
    async note(n) {
      const [title, ...rest] = n.text.split('\n');
      const [mod, id] = n.dealId ? ['Deals', n.dealId] : n.personId ? ['Contacts', n.personId] : ['Accounts', n.companyId];
      return insert('Notes', { Note_Title: title.slice(0, 120), Note_Content: rest.join('\n').trim(), Parent_Id: { module: { api_name: mod }, id } });
    },
  };
}

