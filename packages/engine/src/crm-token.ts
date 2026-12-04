/**
 * CRMs connected with a pasted API key. Same contract as HubSpot/Pipedrive in crm.ts: find-or-create the company
 * (by domain where the CRM can search it, else by name), the person (by email) and one deal whose stage follows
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
const host = (raw: string) => raw.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');

/* ---------- Freshsales (Freshworks CRM) ---------- */

export function freshsales(domain: string, token: string, base = process.env.FRESHSALES_API_URL ?? `https://${host(domain)}/crm/sales/api`): Crm {
  const req = client('Freshsales', base, { Authorization: `Token token=${token}` });
  const lookup = async (kind: 'sales_account' | 'contact', field: string, value: string) => {
    const r = await req<Record<string, Record<string, { id: number }[]>>>('GET', `/lookup?q=${q(value)}&f=${field}&entities=${kind}`);
    return r[`${kind}s`]?.[`${kind}s`]?.[0]?.id ?? null;
  };
  const stages = lazy(async () => {
    const { deal_stages: all } = await req<{ deal_stages: { id: number; position: number; forecast_type?: string; deal_pipeline_id?: number }[] }>('GET', '/selector/deal_stages');
    const pipe = Math.min(...all.map((s) => s.deal_pipeline_id ?? 0));
    const st = all.filter((s) => (s.deal_pipeline_id ?? 0) === pipe).sort((a, b) => a.position - b.position);
    const type = (s: { forecast_type?: string }) => (s.forecast_type ?? '').toLowerCase();
    return { open: st.filter((s) => !/won|lost|closed/.test(type(s))).map((s) => s.id), won: st.find((s) => type(s).includes('won'))?.id, lost: st.find((s) => type(s).includes('lost'))?.id };
  });
  const stageId = async (stage: DealStage) => { const s = await stages(); return stage === 'won' ? s.won : stage === 'lost' ? s.lost : openStage(s.open, stage); };
  return {
    async verify() { await stages(); return `Freshsales · ${host(domain)}`; },
    async company(c) {
      return String((await lookup('sales_account', 'website', c.domain)) ?? (await req<{ sales_account: { id: number } }>('POST', '/sales_accounts', { sales_account: { name: c.name, website: c.domain } })).sales_account.id);
    },
    async person(p, companyId) {
      const { first, last } = split(p.name);
      return String((await lookup('contact', 'email', p.email)) ?? (await req<{ contact: { id: number } }>('POST', '/contacts', { contact: { first_name: first, last_name: last || first, email: p.email, job_title: p.title ?? undefined, sales_account_id: Number(companyId) } })).contact.id);
    },
    async deal(d) {
      const deal_stage_id = await stageId(d.stage);
      if (d.existingId) { await req('PUT', `/deals/${d.existingId}`, { deal: { deal_stage_id } }); return d.existingId; }
      return String((await req<{ deal: { id: number } }>('POST', '/deals', { deal: { name: d.title, sales_account_id: Number(d.companyId), deal_stage_id, ...(d.personId ? { contacts_added_list: [Number(d.personId)] } : {}) } })).deal.id);
    },
    async note(n) {
      const [targetable_type, targetable_id] = n.dealId ? ['Deal', n.dealId] : n.personId ? ['Contact', n.personId] : ['SalesAccount', n.companyId];
      return String((await req<{ note: { id: number } }>('POST', '/notes', { note: { description: n.text, targetable_type, targetable_id: Number(targetable_id) } })).note.id);
    },
  };
}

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

/* ---------- Copper ---------- */

export function copper(email: string, token: string, base = process.env.COPPER_API_URL ?? 'https://api.copper.com/developer_api/v1'): Crm {
  const req = client('Copper', base, { 'X-PW-AccessToken': token, 'X-PW-Application': 'developer_api', 'X-PW-UserEmail': email.trim() });
  const pipeline = lazy(async () => {
    const [p] = await req<{ id: number; stages: { id: number }[] }[]>('GET', '/pipelines');
    if (!p) throw new CrmError('Copper: no opportunity pipeline found', 400);
    return p;
  });
  return {
    async verify() { const a = await req<{ name: string }>('GET', '/account'); await pipeline(); return `Copper · ${a.name}`; },
    async company(c) {
      const [hit] = await req<{ id: number }[]>('POST', '/companies/search', { email_domains: c.domain, page_size: 1 });
      return String(hit?.id ?? (await req<{ id: number }>('POST', '/companies', { name: c.name, email_domain: c.domain, websites: [{ url: `https://${c.domain}`, category: 'work' }] })).id);
    },
    async person(p, companyId) {
      const hit = await req<{ id: number }>('POST', '/people/fetch_by_email', { email: p.email }).catch((e) => { if (e instanceof CrmError && e.status === 404) return null; throw e; });
      return String(hit?.id ?? (await req<{ id: number }>('POST', '/people', { name: p.name, title: p.title ?? undefined, company_id: Number(companyId), emails: [{ email: p.email, category: 'work' }] })).id);
    },
    async deal(d) {
      const p = await pipeline();
      const body = d.stage === 'won' || d.stage === 'lost' ? { status: d.stage === 'won' ? 'Won' : 'Lost' } : { status: 'Open', pipeline_stage_id: openStage(p.stages, d.stage)?.id };
      if (d.existingId) { await req('PUT', `/opportunities/${d.existingId}`, body); return d.existingId; }
      // Copper requires a primary contact on every opportunity.
      if (!d.personId) throw new CrmError('Copper needs a person on every opportunity', 422);
      return String((await req<{ id: number }>('POST', '/opportunities', { name: d.title, company_id: Number(d.companyId), primary_contact_id: Number(d.personId), pipeline_id: p.id, pipeline_stage_id: openStage(p.stages, 'replied')?.id, ...body })).id);
    },
    async note(n) {
      const parent = n.dealId ? { type: 'opportunity', id: Number(n.dealId) } : n.personId ? { type: 'person', id: Number(n.personId) } : { type: 'company', id: Number(n.companyId) };
      // Activity type 0 in the "user" category is Copper's built-in Note.
      return String((await req<{ id: number }>('POST', '/activities', { parent, type: { category: 'user', id: 0 }, details: n.text, activity_date: Math.floor(n.at.getTime() / 1000) })).id);
    },
  };
}

/* ---------- Attio ---------- */

export function attio(token: string, base = process.env.ATTIO_API_URL ?? 'https://api.attio.com/v2'): Crm {
  const req = client('Attio', base, { Authorization: `Bearer ${token}` });
  type Rec = { data: { id: { record_id: string } } };
  const stages = lazy(async () => {
    const { data } = await req<{ data: { title: string; is_archived: boolean }[] }>('GET', '/objects/deals/attributes/stage/statuses');
    const live = data.filter((s) => !s.is_archived).map((s) => s.title);
    return { open: live.filter((t) => !/won|lost/i.test(t)), won: live.find((t) => /won/i.test(t)), lost: live.find((t) => /lost/i.test(t)) };
  });
  const me = lazy(() => req<{ workspace_name: string; authorized_by_workspace_member_id?: string }>('GET', '/self'));
  return {
    async verify() { const s = await me(); await stages(); return `Attio · ${s.workspace_name}`; },
    async company(c) {
      return (await req<Rec>('PUT', '/objects/companies/records?matching_attribute=domains', { data: { values: { domains: [c.domain], name: c.name } } })).data.id.record_id;
    },
    async person(p, companyId) {
      const { first, last } = split(p.name);
      return (await req<Rec>('PUT', '/objects/people/records?matching_attribute=email_addresses', { data: { values: {
        email_addresses: [p.email], name: [{ first_name: first, last_name: last, full_name: p.name }],
        ...(p.title ? { job_title: p.title } : {}), company: [{ target_object: 'companies', target_record_id: companyId }],
      } } })).data.id.record_id;
    },
    async deal(d) {
      const s = await stages();
      const stage = d.stage === 'won' ? s.won : d.stage === 'lost' ? s.lost : openStage(s.open, d.stage);
      if (d.existingId) { await req('PATCH', `/objects/deals/records/${d.existingId}`, { data: { values: { stage } } }); return d.existingId; }
      const owner = (await me()).authorized_by_workspace_member_id;
      return (await req<Rec>('POST', '/objects/deals/records', { data: { values: {
        name: d.title, stage,
        ...(owner ? { owner: [{ referenced_actor_type: 'workspace-member', referenced_actor_id: owner }] } : {}),
        associated_company: [{ target_object: 'companies', target_record_id: d.companyId }],
        ...(d.personId ? { associated_people: [{ target_object: 'people', target_record_id: d.personId }] } : {}),
      } } })).data.id.record_id;
    },
    async note(n) {
      const [parent_object, parent_record_id] = n.dealId ? ['deals', n.dealId] : n.personId ? ['people', n.personId] : ['companies', n.companyId];
      const [title, ...rest] = n.text.split('\n');
      return (await req<{ data: { id: { note_id: string } } }>('POST', '/notes', { data: { parent_object, parent_record_id, title, format: 'plaintext', content: rest.join('\n').trim(), created_at: n.at.toISOString() } })).data.id.note_id;
    },
  };
}

/* ---------- Capsule ---------- */

export function capsule(token: string, base = process.env.CAPSULE_API_URL ?? 'https://api.capsulecrm.com/api/v2'): Crm {
  const req = client('Capsule', base, { Authorization: `Bearer ${token}` });
  type Party = { id: number; type: string; name?: string; emailAddresses?: { address: string }[] };
  const user = lazy(async () => (await req<{ user: { id: number; name: string } }>('GET', '/users/current')).user);
  const milestones = lazy(async () => {
    const { milestones: all } = await req<{ milestones: { id: number; probability: number; complete: boolean; displayOrder?: number }[] }>('GET', '/milestones');
    const st = [...all].sort((a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0));
    return { open: st.filter((m) => !m.complete).map((m) => m.id), won: st.find((m) => m.complete && m.probability === 100)?.id, lost: st.find((m) => m.complete && m.probability === 0)?.id };
  });
  const search = async (term: string) => (await req<{ parties: Party[] }>('GET', `/parties/search?q=${q(term)}&perPage=10&embed=`)).parties;
  return {
    async verify() { const u = await user(); await milestones(); return `Capsule · ${u.name}`; },
    async company(c) {
      const hit = (await search(c.name)).find((x) => x.type === 'organisation' && x.name?.toLowerCase() === c.name.toLowerCase());
      return String(hit?.id ?? (await req<{ party: Party }>('POST', '/parties', { party: { type: 'organisation', name: c.name, websites: [{ service: 'URL', address: `https://${c.domain}` }] } })).party.id);
    },
    async person(p, companyId) {
      const hit = (await search(p.email)).find((x) => x.type === 'person' && x.emailAddresses?.some((e) => e.address.toLowerCase() === p.email.toLowerCase()));
      const { first, last } = split(p.name);
      return String(hit?.id ?? (await req<{ party: Party }>('POST', '/parties', { party: { type: 'person', firstName: first, lastName: last, jobTitle: p.title ?? undefined, emailAddresses: [{ address: p.email }], organisation: { id: Number(companyId) } } })).party.id);
    },
    async deal(d) {
      const m = await milestones();
      const milestone = { id: d.stage === 'won' ? m.won : d.stage === 'lost' ? m.lost : openStage(m.open, d.stage) };
      if (d.existingId) { await req('PUT', `/opportunities/${d.existingId}`, { opportunity: { milestone } }); return d.existingId; }
      return String((await req<{ opportunity: { id: number } }>('POST', '/opportunities', { opportunity: { name: d.title, party: { id: Number(d.companyId) }, milestone, owner: { id: (await user()).id } } })).opportunity.id);
    },
    async note(n) {
      const on = n.dealId ? { opportunity: { id: Number(n.dealId) } } : { party: { id: Number(n.personId ?? n.companyId) } };
      return String((await req<{ entry: { id: number } }>('POST', '/entries', { entry: { type: 'note', content: n.text, entryAt: n.at.toISOString(), ...on } })).entry.id);
    },
  };
}

/* ---------- Insightly ---------- */

export function insightly(url: string, token: string, base = process.env.INSIGHTLY_API_URL ?? `https://${host(url || 'api.na1.insightly.com')}/v3.1`): Crm {
  const req = client('Insightly', base, { Authorization: basic(token) });
  const stages = lazy(async () => {
    const pipes = await req<{ PIPELINE_ID: number; FOR_OPPORTUNITIES: boolean }[]>('GET', '/Pipelines');
    const pipe = pipes.find((p) => p.FOR_OPPORTUNITIES);
    if (!pipe) return { pipe: null, open: [] as number[] };
    const st = (await req<{ STAGE_ID: number; PIPELINE_ID: number; STAGE_ORDER: number }[]>('GET', '/PipelineStages')).filter((s) => s.PIPELINE_ID === pipe.PIPELINE_ID).sort((a, b) => a.STAGE_ORDER - b.STAGE_ORDER);
    return { pipe: pipe.PIPELINE_ID, open: st.map((s) => s.STAGE_ID) };
  });
  const find = async (obj: string, field: string, value: string, id: string) =>
    (await req<Record<string, number>[]>('GET', `/${obj}/Search?field_name=${field}&field_value=${q(value)}&top=1`))[0]?.[id] ?? null;
  return {
    async verify() { const me = await req<{ FIRST_NAME?: string; EMAIL_ADDRESS: string }>('GET', '/Users/Me'); return `Insightly · ${me.EMAIL_ADDRESS}`; },
    async company(c) {
      return String((await find('Organisations', 'ORGANISATION_NAME', c.name, 'ORGANISATION_ID')) ?? (await req<{ ORGANISATION_ID: number }>('POST', '/Organisations', { ORGANISATION_NAME: c.name, WEBSITE: `https://${c.domain}` })).ORGANISATION_ID);
    },
    async person(p, companyId) {
      const { first, last } = split(p.name);
      return String((await find('Contacts', 'EMAIL_ADDRESS', p.email, 'CONTACT_ID')) ?? (await req<{ CONTACT_ID: number }>('POST', '/Contacts', { FIRST_NAME: first, LAST_NAME: last, EMAIL_ADDRESS: p.email, TITLE: p.title ?? undefined, ORGANISATION_ID: Number(companyId) })).CONTACT_ID);
    },
    async deal(d) {
      const s = await stages();
      const fields = d.stage === 'won' || d.stage === 'lost'
        ? { OPPORTUNITY_STATE: d.stage === 'won' ? 'WON' : 'LOST' }
        : { OPPORTUNITY_STATE: 'OPEN', ...(s.pipe ? { PIPELINE_ID: s.pipe, STAGE_ID: openStage(s.open, d.stage) } : {}) };
      if (d.existingId) { await req('PUT', '/Opportunities', { OPPORTUNITY_ID: Number(d.existingId), ...fields }); return d.existingId; }
      const { OPPORTUNITY_ID: id } = await req<{ OPPORTUNITY_ID: number }>('POST', '/Opportunities', { OPPORTUNITY_NAME: d.title, ORGANISATION_ID: Number(d.companyId), ...fields });
      if (d.personId) await req('POST', `/Opportunities/${id}/Links`, { LINK_OBJECT_NAME: 'Contact', LINK_OBJECT_ID: Number(d.personId) });
      return String(id);
    },
    async note(n) {
      const [obj, id] = n.dealId ? ['Opportunities', n.dealId] : n.personId ? ['Contacts', n.personId] : ['Organisations', n.companyId];
      const [title, ...rest] = n.text.split('\n');
      return String((await req<{ NOTE_ID: number }>('POST', `/${obj}/${id}/Notes`, { TITLE: title.slice(0, 250), BODY: rest.join('\n').trim() })).NOTE_ID);
    },
  };
}

/* ---------- Keap (deals and notes must belong to a person) ---------- */

export function keap(token: string, base = process.env.KEAP_API_URL ?? 'https://api.infusionsoft.com/crm/rest/v1'): Crm {
  const req = client('Keap', base, { 'X-Keap-API-Key': token });
  const stages = lazy(async () => {
    const all = await req<{ id: number; name: string; stage_order: number }[]>('GET', '/opportunity/stage_pipeline');
    const st = [...all].sort((a, b) => a.stage_order - b.stage_order);
    return { open: st.filter((s) => !/won|lost|closed/i.test(s.name)).map((s) => s.id), won: st.find((s) => /won/i.test(s.name))?.id, lost: st.find((s) => /lost/i.test(s.name))?.id };
  });
  const needPerson = (id?: string | null) => { if (!id) throw new CrmError('Keap needs a person on every deal and note', 422); return Number(id); };
  return {
    async verify() { const a = await req<{ name?: string; email?: string }>('GET', '/account/profile'); await stages(); return `Keap · ${a.name ?? a.email ?? 'connected'}`; },
    async company(c) {
      const { companies } = await req<{ companies: { id: number; company_name: string }[] }>('GET', `/companies?company_name=${q(c.name)}&limit=5`);
      const hit = companies.find((x) => x.company_name.toLowerCase() === c.name.toLowerCase());
      return String(hit?.id ?? (await req<{ id: number }>('POST', '/companies', { company_name: c.name, website: `https://${c.domain}` })).id);
    },
    async person(p, companyId) {
      const { contacts } = await req<{ contacts: { id: number }[] }>('GET', `/contacts?email=${q(p.email)}&limit=1`);
      const { first, last } = split(p.name);
      return String(contacts[0]?.id ?? (await req<{ id: number }>('POST', '/contacts', { given_name: first, family_name: last, job_title: p.title ?? undefined, email_addresses: [{ email: p.email, field: 'EMAIL1' }], company: { id: Number(companyId) } })).id);
    },
    async deal(d) {
      const s = await stages();
      const id = d.stage === 'won' ? s.won : d.stage === 'lost' ? s.lost : openStage(s.open, d.stage);
      if (d.existingId) { await req('PATCH', `/opportunities/${d.existingId}`, { stage: { id } }); return d.existingId; }
      return String((await req<{ id: number }>('POST', '/opportunities', { opportunity_title: d.title, contact: { id: needPerson(d.personId) }, stage: { id } })).id);
    },
    async note(n) {
      const [title, ...rest] = n.text.split('\n');
      return String((await req<{ id: number }>('POST', '/notes', { contact_id: needPerson(n.personId), title: title.slice(0, 100), body: rest.join('\n').trim(), type: 'Other' })).id);
    },
  };
}
