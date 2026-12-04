/**
 * Every CRM client runs the same flow against a stand-in server: company → person → deal (replied) → meeting → won → note.
 * The stand-ins answer with each CRM's documented response shape, so this checks our wiring, not the real APIs.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { crmClient, type CrmProvider } from './crm';

type Hit = { method: string; url: string; body: any };
type Route = [method: string, path: RegExp, reply: (h: Hit) => unknown];

function serve(routes: Route[]) {
  const hits: Hit[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? (init.body.startsWith('{') ? JSON.parse(init.body) : Object.fromEntries(new URLSearchParams(init.body))) : undefined;
    const hit = { method, url: String(url), body };
    hits.push(hit);
    const r = routes.find(([m, p]) => m === method && p.test(hit.url));
    if (!r) return new Response(`no route ${method} ${url}`, { status: 404 });
    const out = r[2](hit);
    return out === undefined ? new Response(null, { status: 204 }) : new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  return hits;
}
afterEach(() => vi.unstubAllGlobals());

async function flow(provider: CrmProvider, secret: string) {
  const crm = crmClient(provider, secret, async () => {});
  expect(await crm.verify()).toBeTruthy();
  const companyId = await crm.company({ domain: 'acme.test', name: 'Acme' });
  const personId = await crm.person({ email: 'ava@acme.test', name: 'Ava Stone', title: 'CEO' }, companyId);
  const dealId = await crm.deal({ title: 'Acme (Frithly)', stage: 'replied', companyId, personId });
  expect(await crm.deal({ title: 'Acme (Frithly)', stage: 'meeting', companyId, personId, existingId: dealId })).toBe(dealId);
  expect(await crm.deal({ title: 'Acme (Frithly)', stage: 'won', companyId, personId, existingId: dealId })).toBe(dealId);
  const noteId = await crm.note({ text: 'Reply: hi\n\nThursday works', at: new Date('2026-12-01'), companyId, personId, dealId });
  return { companyId, personId, dealId, noteId };
}
const sent = (hits: Hit[], method: string, path: RegExp) => hits.filter((h) => h.method === method && path.test(h.url)).map((h) => h.body);

const ORDER = (k: string) => [{ [k]: 1, a: 'open1' }, { [k]: 2, a: 'open2' }];

const CASES: [CrmProvider, string, Route[], (h: Hit[]) => void][] = [
  ['close', 'api_close_123456', [
    ['GET', /\/me\//, () => ({ email: 'me@x.test', organizations: [{ name: 'Seller' }] })],
    ['GET', /\/status\/opportunity\//, () => ({ data: [{ id: 'st_a', status_type: 'active' }, { id: 'st_b', status_type: 'active' }, { id: 'st_w', status_type: 'won' }, { id: 'st_l', status_type: 'lost' }] })],
    ['POST', /\/data\/search\//, () => ({ data: [], cursor: null })],
    ['POST', /\/lead\/$/, () => ({ id: 'lead_1' })],
    ['GET', /\/contact\/\?lead_id=lead_1/, () => ({ data: [{ id: 'cont_1', emails: [{ email: 'AVA@acme.test' }] }] })],
    ['POST', /\/opportunity\/$/, () => ({ id: 'oppo_1' })], ['PUT', /\/opportunity\/oppo_1\//, () => ({ id: 'oppo_1' })],
    ['POST', /\/activity\/note\//, () => ({ id: 'acti_1' })],
  ], (h) => {
    expect(sent(h, 'POST', /\/contact\/$/)).toHaveLength(0); // matched on the lead, case-insensitive
    expect(sent(h, 'POST', /\/opportunity\/$/)[0]).toMatchObject({ lead_id: 'lead_1', contact_id: 'cont_1', status_id: 'st_a' });
    expect(sent(h, 'PUT', /oppo_1/).map((b) => b.status_id)).toEqual(['st_b', 'st_w']);
  }],
  ['salesforce', JSON.stringify({ refresh: 'r1', instance: 'https://acme.my.salesforce.com', login: 'https://login.salesforce.com' }), [
    ['POST', /oauth2\/token/, () => ({ access_token: 'a1' })],
    ['GET', /FROM\+Organization|FROM%20Organization/, () => ({ records: [{ Name: 'Seller Inc' }] })],
    ['GET', /OpportunityStage/, () => ({ records: [{ ApiName: 'Prospecting', IsClosed: false, IsWon: false }, { ApiName: 'Qualification', IsClosed: false, IsWon: false }, { ApiName: 'Closed Won', IsClosed: true, IsWon: true }, { ApiName: 'Closed Lost', IsClosed: true, IsWon: false }] })],
    ['GET', /FROM%20Account/, () => ({ records: [] })], ['GET', /FROM%20Contact/, () => ({ records: [{ Id: '003C' }] })],
    ['POST', /sobjects\/Account$/, () => ({ id: '001A' })], ['POST', /sobjects\/Opportunity$/, () => ({ id: '006O' })],
    ['POST', /sobjects\/OpportunityContactRole$/, () => ({ id: '00K' })], ['PATCH', /sobjects\/Opportunity\/006O/, () => undefined],
    ['POST', /sobjects\/Task$/, () => ({ id: '00T' })],
  ], (h) => {
    expect(sent(h, 'POST', /oauth2\/token/)).toHaveLength(1); // one token per sync, reused
    expect(sent(h, 'POST', /Opportunity$/)[0]).toMatchObject({ StageName: 'Prospecting', AccountId: '001A' });
    expect(sent(h, 'PATCH', /006O/).map((b) => b.StageName)).toEqual(['Qualification', 'Closed Won']);
    expect(sent(h, 'POST', /Task$/)[0]).toMatchObject({ Subject: 'Reply: hi', WhatId: '006O', WhoId: '003C', Status: 'Completed' });
  }],
  ['zoho', JSON.stringify({ refresh: 'r1', accounts: 'https://accounts.zoho.eu', api: 'https://www.zohoapis.eu' }), [
    ['POST', /accounts\.zoho\.eu\/oauth\/v2\/token/, () => ({ access_token: 'a1' })],
    ['GET', /\/org$/, () => ({ org: [{ company_name: 'Seller' }] })],
    ['GET', /settings\/fields/, () => ({ fields: [{ api_name: 'Stage', pick_list_values: [{ actual_value: 'Closed Won', sequence_number: 9, forecast_type: 'Closed Won' }, { actual_value: 'Qualification', sequence_number: 1, forecast_type: 'Open' }, { actual_value: 'Needs Analysis', sequence_number: 2, forecast_type: 'Open' }, { actual_value: 'Closed Lost', sequence_number: 10, forecast_type: 'Closed Lost' }] }] })],
    ['GET', /Accounts\/search/, () => undefined], ['POST', /\/Accounts$/, () => ({ data: [{ details: { id: 'A1' } }] })],
    ['GET', /Contacts\/search/, () => ({ data: [{ id: 'C1' }] })],
    ['POST', /\/Deals$/, () => ({ data: [{ details: { id: 'D1' } }] })], ['PUT', /\/Deals$/, () => ({ data: [{ details: { id: 'D1' } }] })],
    ['POST', /\/Notes$/, () => ({ data: [{ details: { id: 'N1' } }] })],
  ], (h) => {
    expect(sent(h, 'POST', /\/Deals$/)[0].data[0]).toMatchObject({ Stage: 'Qualification', Account_Name: { id: 'A1' }, Contact_Name: { id: 'C1' } });
    expect(sent(h, 'PUT', /\/Deals$/).map((b) => b.data[0].Stage)).toEqual(['Needs Analysis', 'Closed Won']);
    expect(sent(h, 'POST', /\/Notes$/)[0].data[0].Parent_Id).toEqual({ module: { api_name: 'Deals' }, id: 'D1' });
  }],
];

describe('every CRM client', () => {
  for (const [provider, secret, routes, check] of CASES) {
    it(provider, async () => {
      const hits = serve(routes);
      const ids = await flow(provider, secret);
      expect(Object.values(ids).every((x) => typeof x === 'string' && x.length > 0)).toBe(true);
      check(hits);
    });
  }

  it('a rotated refresh token is handed back to be saved', async () => {
    serve([['POST', /oauth\/v2\/token/, () => ({ access_token: 'a1', refresh_token: 'r2' })], ['GET', /\/org$/, () => ({ org: [{ company_name: 'S' }] })], ['GET', /settings\/fields/, () => ({ fields: [] })]]);
    const saved: string[] = [];
    await crmClient('zoho', JSON.stringify({ refresh: 'r1', accounts: 'https://accounts.zoho.com', api: 'https://www.zohoapis.com' }), async (x) => { saved.push(x); }).verify();
    expect(JSON.parse(saved[0])).toMatchObject({ refresh: 'r2', api: 'https://www.zohoapis.com' });
  });

  it('a revoked sign-in pauses the sync like a bad key', async () => {
    serve([['POST', /token/, () => ({ error: 'invalid_grant' })]]);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }));
    await expect(crmClient('salesforce', JSON.stringify({ refresh: 'r1', instance: 'https://x.my.salesforce.com' })).verify()).rejects.toMatchObject({ auth: true });
  });

});
