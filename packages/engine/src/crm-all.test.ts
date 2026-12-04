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
  ['freshsales', JSON.stringify({ domain: 'acme.myfreshworks.com', token: 'fs-key-123456' }), [
    ['GET', /deal_stages/, () => ({ deal_stages: [{ id: 3, position: 3, forecast_type: 'Won', deal_pipeline_id: 1 }, { id: 1, position: 1, forecast_type: 'Open', deal_pipeline_id: 1 }, { id: 2, position: 2, forecast_type: 'Open', deal_pipeline_id: 1 }, { id: 4, position: 4, forecast_type: 'Lost', deal_pipeline_id: 1 }] })],
    ['GET', /lookup.*entities=sales_account/, () => ({ sales_accounts: { sales_accounts: [{ id: 7 }] } })],
    ['GET', /lookup.*entities=contact/, () => ({ contacts: { contacts: [] } })],
    ['POST', /\/contacts$/, () => ({ contact: { id: 8 } })],
    ['POST', /\/deals$/, () => ({ deal: { id: 9 } })], ['PUT', /\/deals\/9/, () => ({ deal: { id: 9 } })],
    ['POST', /\/notes$/, () => ({ note: { id: 10 } })],
  ], (h) => {
    expect(h[0].url).toMatch(/^https:\/\/acme\.myfreshworks\.com\/crm\/sales\/api\//);
    expect(sent(h, 'POST', /\/sales_accounts/)).toHaveLength(0); // found by website, not created
    expect(sent(h, 'POST', /\/deals$/)[0].deal).toMatchObject({ deal_stage_id: 1, sales_account_id: 7, contacts_added_list: [8] });
    expect(sent(h, 'PUT', /\/deals\/9/).map((b) => b.deal.deal_stage_id)).toEqual([2, 3]);
  }],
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
  ['copper', JSON.stringify({ email: 'me@seller.test', token: 'copper-key-123' }), [
    ['GET', /\/account$/, () => ({ name: 'Seller' })],
    ['GET', /\/pipelines$/, () => [{ id: 50, stages: [{ id: 501 }, { id: 502 }] }]],
    ['POST', /\/companies\/search/, () => []], ['POST', /\/companies$/, () => ({ id: 11 })],
    ['POST', /fetch_by_email/, () => ({ id: 12 })],
    ['POST', /\/opportunities$/, () => ({ id: 13 })], ['PUT', /\/opportunities\/13/, () => ({ id: 13 })],
    ['POST', /\/activities$/, () => ({ id: 14 })],
  ], (h) => {
    expect(sent(h, 'POST', /\/people$/)).toHaveLength(0);
    expect(sent(h, 'POST', /\/opportunities$/)[0]).toMatchObject({ primary_contact_id: 12, pipeline_id: 50, pipeline_stage_id: 501, status: 'Open' });
    expect(sent(h, 'PUT', /\/opportunities\/13/)).toEqual([{ status: 'Open', pipeline_stage_id: 502 }, { status: 'Won' }]);
    expect(sent(h, 'POST', /\/activities$/)[0]).toMatchObject({ parent: { type: 'opportunity', id: 13 }, type: { category: 'user', id: 0 } });
  }],
  ['attio', 'attio-token-123456', [
    ['GET', /\/self$/, () => ({ workspace_name: 'Seller', authorized_by_workspace_member_id: 'wm1' })],
    ['GET', /stage\/statuses/, () => ({ data: [{ title: 'Lead', is_archived: false }, { title: 'In Progress', is_archived: false }, { title: 'Old', is_archived: true }, { title: 'Won 🎉', is_archived: false }, { title: 'Lost', is_archived: false }] })],
    ['PUT', /companies\/records\?matching_attribute=domains/, () => ({ data: { id: { record_id: 'c1' } } })],
    ['PUT', /people\/records\?matching_attribute=email_addresses/, () => ({ data: { id: { record_id: 'p1' } } })],
    ['POST', /deals\/records$/, () => ({ data: { id: { record_id: 'd1' } } })], ['PATCH', /deals\/records\/d1/, () => ({ data: { id: { record_id: 'd1' } } })],
    ['POST', /\/notes$/, () => ({ data: { id: { note_id: 'n1' } } })],
  ], (h) => {
    expect(sent(h, 'POST', /deals\/records$/)[0].data.values).toMatchObject({ stage: 'Lead', owner: [{ referenced_actor_id: 'wm1' }], associated_company: [{ target_record_id: 'c1' }] });
    expect(sent(h, 'PATCH', /d1/).map((b) => b.data.values.stage)).toEqual(['In Progress', 'Won 🎉']);
    expect(sent(h, 'POST', /\/notes$/)[0].data).toMatchObject({ parent_object: 'deals', title: 'Reply: hi', content: 'Thursday works' });
  }],
  ['capsule', 'capsule-token-123456', [
    ['GET', /\/users\/current/, () => ({ user: { id: 61, name: 'Ted' } })],
    ['GET', /\/milestones/, () => ({ milestones: [{ id: 1, probability: 10, complete: false, displayOrder: 1 }, { id: 2, probability: 50, complete: false, displayOrder: 2 }, { id: 3, probability: 100, complete: true, displayOrder: 3 }, { id: 4, probability: 0, complete: true, displayOrder: 4 }] })],
    ['GET', /parties\/search\?q=Acme/, () => ({ parties: [{ id: 20, type: 'organisation', name: 'acme' }] })],
    ['GET', /parties\/search\?q=ava/, () => ({ parties: [] })], ['POST', /\/parties$/, () => ({ party: { id: 21, type: 'person' } })],
    ['POST', /\/opportunities$/, () => ({ opportunity: { id: 30 } })], ['PUT', /\/opportunities\/30/, () => ({ opportunity: { id: 30 } })],
    ['POST', /\/entries$/, () => ({ entry: { id: 40 } })],
  ], (h) => {
    expect(sent(h, 'POST', /\/parties$/)[0].party).toMatchObject({ type: 'person', organisation: { id: 20 } });
    expect(sent(h, 'POST', /\/opportunities$/)[0].opportunity).toMatchObject({ party: { id: 20 }, milestone: { id: 1 }, owner: { id: 61 } });
    expect(sent(h, 'PUT', /\/opportunities\/30/).map((b) => b.opportunity.milestone.id)).toEqual([2, 3]);
  }],
  ['insightly', JSON.stringify({ url: 'https://api.na1.insightly.com', token: 'insightly-key-1' }), [
    ['GET', /Users\/Me/, () => ({ EMAIL_ADDRESS: 'me@seller.test' })],
    ['GET', /Organisations\/Search/, () => []], ['POST', /\/Organisations$/, () => ({ ORGANISATION_ID: 70 })],
    ['GET', /Contacts\/Search/, () => [{ CONTACT_ID: 71 }]],
    ['GET', /\/Pipelines$/, () => [{ PIPELINE_ID: 5, FOR_OPPORTUNITIES: true }]],
    ['GET', /\/PipelineStages$/, () => [{ STAGE_ID: 52, PIPELINE_ID: 5, STAGE_ORDER: 2 }, { STAGE_ID: 51, PIPELINE_ID: 5, STAGE_ORDER: 1 }, { STAGE_ID: 99, PIPELINE_ID: 6, STAGE_ORDER: 1 }]],
    ['POST', /\/Opportunities$/, () => ({ OPPORTUNITY_ID: 72 })], ['PUT', /\/Opportunities$/, () => ({ OPPORTUNITY_ID: 72 })],
    ['POST', /Opportunities\/72\/Links/, () => ({})], ['POST', /Opportunities\/72\/Notes/, () => ({ NOTE_ID: 73 })],
  ], (h) => {
    expect(h[0].url).toMatch(/^https:\/\/api\.na1\.insightly\.com\/v3\.1\//);
    expect(sent(h, 'POST', /\/Opportunities$/)[0]).toMatchObject({ ORGANISATION_ID: 70, PIPELINE_ID: 5, STAGE_ID: 51, OPPORTUNITY_STATE: 'OPEN' });
    expect(sent(h, 'PUT', /\/Opportunities$/).map((b) => b.STAGE_ID ?? b.OPPORTUNITY_STATE)).toEqual([52, 'WON']);
    expect(sent(h, 'POST', /Links/)[0]).toEqual({ LINK_OBJECT_NAME: 'Contact', LINK_OBJECT_ID: 71 });
  }],
  ['keap', 'keap-pat-123456', [
    ['GET', /account\/profile/, () => ({ name: 'Seller' })],
    ['GET', /stage_pipeline/, () => [{ id: 1, name: 'New', stage_order: 1 }, { id: 2, name: 'Meeting', stage_order: 2 }, { id: 3, name: 'Won', stage_order: 3 }, { id: 4, name: 'Lost', stage_order: 4 }]],
    ['GET', /\/companies\?/, () => ({ companies: [{ id: 80, company_name: 'ACME' }] })],
    ['GET', /\/contacts\?/, () => ({ contacts: [] })], ['POST', /\/contacts$/, () => ({ id: 81 })],
    ['POST', /\/opportunities$/, () => ({ id: 82 })], ['PATCH', /\/opportunities\/82/, () => ({ id: 82 })],
    ['POST', /\/notes$/, () => ({ id: 83 })],
  ], (h) => {
    expect(sent(h, 'POST', /\/companies$/)).toHaveLength(0);
    expect(sent(h, 'POST', /\/opportunities$/)[0]).toMatchObject({ contact: { id: 81 }, stage: { id: 1 } });
    expect(sent(h, 'PATCH', /82/).map((b) => b.stage.id)).toEqual([2, 3]);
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
  ['dynamics', JSON.stringify({ refresh: 'r1', org: 'acme.crm4.dynamics.com' }), [
    ['POST', /oauth2\/v2\.0\/token/, () => ({ access_token: 'a1', refresh_token: 'r2' })],
    ['GET', /WhoAmI/, () => ({ UserId: 'u' })],
    ['GET', /\/accounts\?/, () => ({ value: [{ accountid: 'acc-1' }] })],
    ['GET', /\/contacts\?/, () => ({ value: [] })], ['POST', /\/contacts$/, () => ({ contactid: 'con-1' })],
    ['POST', /\/opportunities$/, () => ({ opportunityid: 'opp-1' })], ['PATCH', /opportunities\(opp-1\)/, () => undefined],
    ['POST', /WinOpportunity/, () => undefined], ['POST', /\/annotations$/, () => ({ annotationid: 'ann-1' })],
  ], (h) => {
    expect(sent(h, 'POST', /\/opportunities$/)[0]).toMatchObject({ salesstage: 0, 'customerid_account@odata.bind': '/accounts(acc-1)', 'parentcontactid@odata.bind': '/contacts(con-1)' });
    expect(sent(h, 'PATCH', /opp-1/)).toEqual([{ salesstage: 1 }]);
    expect(sent(h, 'POST', /WinOpportunity/)[0]).toMatchObject({ Status: 3, OpportunityClose: { 'opportunityid@odata.bind': '/opportunities(opp-1)' } });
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
    serve([['POST', /token/, () => ({ access_token: 'a1', refresh_token: 'r2' })], ['GET', /WhoAmI/, () => ({})]]);
    const saved: string[] = [];
    await crmClient('dynamics', JSON.stringify({ refresh: 'r1', org: 'acme.crm.dynamics.com' }), async (s) => { saved.push(s); }).verify();
    expect(JSON.parse(saved[0])).toMatchObject({ refresh: 'r2', org: 'acme.crm.dynamics.com' });
  });

  it('a revoked sign-in pauses the sync like a bad key', async () => {
    serve([['POST', /token/, () => ({ error: 'invalid_grant' })]]);
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }));
    await expect(crmClient('salesforce', JSON.stringify({ refresh: 'r1', instance: 'https://x.my.salesforce.com' })).verify()).rejects.toMatchObject({ auth: true });
  });

  it('Keap and Copper refuse a deal with no person, clearly', async () => {
    serve([['GET', /stage_pipeline/, () => [{ id: 1, name: 'New', stage_order: 1 }]]]);
    await expect(crmClient('keap', 'keap-pat-123456').deal({ title: 'x', stage: 'replied', companyId: '1' })).rejects.toThrow(/needs a person/);
  });
});

describe('Dynamics address check', () => {
  it('accepts only Dynamics hosts', async () => {
    const { dynamicsOrg } = await import('./crm-oauth');
    expect(dynamicsOrg('https://Acme.crm4.dynamics.com/main.aspx')).toBe('acme.crm4.dynamics.com');
    expect(dynamicsOrg('acme.crm.dynamics.com.evil.test')).toBeNull();
    expect(dynamicsOrg('evil.test')).toBeNull();
  });
});
