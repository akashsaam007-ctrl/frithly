import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CrmError, hubspot, pipedrive } from './crm';

type Rec = Record<string, unknown> & { id: string };
/** In-memory fake of the endpoints we call; records every request. */
function server(handle: (m: string, path: string, q: URLSearchParams, body: any) => [number, unknown]) {
  const log: string[] = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      const u = new URL(req.url!, 'http://x'); log.push(`${req.method} ${u.pathname}`);
      const [code, out] = handle(req.method!, u.pathname, u.searchParams, b ? JSON.parse(b) : null);
      res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(code === 204 ? '' : JSON.stringify(out));
    });
  });
  return { srv, log };
}

let hs: ReturnType<typeof server>, pd: ReturnType<typeof server>, hsUrl = '', pdUrl = '';
const H: Record<string, Rec[]> = { companies: [], contacts: [], deals: [], notes: [] };
const P: Record<string, Rec[]> = { organizations: [], persons: [], deals: [], notes: [] };
let n = 0;
beforeAll(async () => {
  hs = server((m, path, _q, body) => {
    if (path === '/account-info/v3/details') return [200, { portalId: 4242 }];
    if (path === '/crm/v3/objects/contacts' && m === 'GET') return [200, { results: [] }];
    if (path === '/crm/v3/pipelines/deals') return [200, { results: [{ id: 'default', displayOrder: 0, stages: [
      { id: 'appointmentscheduled', displayOrder: 0, metadata: { isClosed: 'false', probability: '0.2' } }, { id: 'qualifiedtobuy', displayOrder: 1, metadata: { isClosed: 'false', probability: '0.4' } },
      { id: 'closedwon', displayOrder: 5, metadata: { isClosed: 'true', probability: '1.0' } }, { id: 'closedlost', displayOrder: 6, metadata: { isClosed: 'true', probability: '0.0' } }] }] }];
    let mm = path.match(/^\/crm\/v3\/objects\/(\w+)\/search$/);
    if (mm) { const f = body.filterGroups[0].filters[0]; return [200, { results: H[mm[1]].filter((r) => (r.properties as any)[f.propertyName] === f.value) }]; }
    mm = path.match(/^\/crm\/v3\/objects\/(\w+)$/);
    if (mm && m === 'POST') { const r = { id: String(++n), properties: body.properties }; H[mm[1]].push(r); return [201, r]; }
    mm = path.match(/^\/crm\/v3\/objects\/deals\/(\w+)$/);
    if (mm && m === 'PATCH') { const d = H.deals.find((x) => x.id === mm![1])!; Object.assign(d.properties as object, body.properties); return [200, d]; }
    if (path.startsWith('/crm/v4/')) return [200, {}];
    return [404, {}];
  });
  pd = server((m, path, q, body) => {
    if (q.get('api_token') !== 'good') return [401, { error: 'unauthorized' }];
    if (path === '/users/me') return [200, { data: { company_name: 'Acme' } }];
    if (path === '/stages') return [200, { data: [{ id: 2, pipeline_id: 1, order_nr: 2 }, { id: 1, pipeline_id: 1, order_nr: 1 }, { id: 9, pipeline_id: 3, order_nr: 1 }] }];
    let mm = path.match(/^\/(organizations|persons)\/search$/);
    if (mm) { const t = q.get('term'); const hit = P[mm[1]].filter((r) => (mm![1] === 'persons' ? (r.email as any[])[0].value : r.name) === t); return [200, { data: { items: hit.map((item) => ({ item })) } }]; }
    mm = path.match(/^\/(organizations|persons|deals|notes)$/);
    if (mm && m === 'POST') { const r = { id: ++n, ...body }; P[mm[1]].push(r); return [201, { data: r }]; }
    mm = path.match(/^\/deals\/(\d+)$/);
    if (mm && m === 'PUT') { const d = P.deals.find((x) => String(x.id) === mm![1])!; Object.assign(d, body); return [200, { data: d }]; }
    return [404, {}];
  });
  for (const s of [hs, pd]) await new Promise<void>((r) => s.srv.listen(0, '127.0.0.1', r));
  hsUrl = `http://127.0.0.1:${(hs.srv.address() as any).port}`; pdUrl = `http://127.0.0.1:${(pd.srv.address() as any).port}`;
});
afterAll(() => { hs.srv.close(); pd.srv.close(); });

describe('HubSpot', () => {
  it('creates company, contact and deal once, then only moves the stage', async () => {
    const c = hubspot('t', hsUrl);
    expect(await c.verify()).toBe('HubSpot account 4242');
    const co = await c.company({ domain: 'halden.com', name: 'Halden' });
    const pe = await c.person({ email: 'dana@halden.com', name: 'Dana Ruiz', title: 'Head of Ops' }, co);
    const deal = await c.deal({ title: 'Halden: Frithly', stage: 'replied', companyId: co, personId: pe });
    expect((H.deals[0].properties as any).dealstage).toBe('appointmentscheduled');
    // Second pass: found, not duplicated.
    expect(await c.company({ domain: 'halden.com', name: 'Halden' })).toBe(co);
    expect(await c.person({ email: 'dana@halden.com', name: 'Dana Ruiz' }, co)).toBe(pe);
    await c.deal({ title: 'x', stage: 'meeting', companyId: co, existingId: deal });
    expect((H.deals[0].properties as any).dealstage).toBe('qualifiedtobuy');
    await c.deal({ title: 'x', stage: 'won', companyId: co, existingId: deal });
    expect((H.deals[0].properties as any).dealstage).toBe('closedwon');
    expect([H.companies.length, H.contacts.length, H.deals.length]).toEqual([1, 1, 1]);
    expect((H.contacts[0].properties as any)).toMatchObject({ firstname: 'Dana', lastname: 'Ruiz', jobtitle: 'Head of Ops' });
    await c.note({ text: 'Reply: sounds good', at: new Date(), companyId: co, personId: pe, dealId: deal });
    expect(H.notes).toHaveLength(1);
  });
});

describe('Pipedrive', () => {
  it('creates organization, person and deal once, in the first pipeline', async () => {
    const c = pipedrive('good', pdUrl);
    expect(await c.verify()).toBe('Pipedrive · Acme');
    const org = await c.company({ domain: 'halden.com', name: 'Halden' });
    const pe = await c.person({ email: 'dana@halden.com', name: 'Dana Ruiz' }, org);
    const deal = await c.deal({ title: 'Halden: Frithly', stage: 'replied', companyId: org, personId: pe });
    expect(P.deals[0]).toMatchObject({ stage_id: 1, org_id: Number(org), person_id: Number(pe) });
    expect(await c.company({ domain: 'halden.com', name: 'Halden' })).toBe(org);
    expect(await c.person({ email: 'dana@halden.com', name: 'Dana Ruiz' }, org)).toBe(pe);
    await c.deal({ title: 'x', stage: 'meeting', companyId: org, existingId: deal });
    expect(P.deals[0].stage_id).toBe(2);
    await c.deal({ title: 'x', stage: 'lost', companyId: org, existingId: deal });
    expect(P.deals[0].status).toBe('lost');
    expect([P.organizations.length, P.persons.length, P.deals.length]).toEqual([1, 1, 1]);
  });
  it('a wrong token is an auth error', async () => {
    const e = await pipedrive('bad', pdUrl).verify().catch((x) => x);
    expect(e).toBeInstanceOf(CrmError);
    expect(e.auth).toBe(true);
  });
});
