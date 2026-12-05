'use server';
import { companies, db, eq, members, sequences, users, workspaces } from '@/lib/db';
import { PLANS, SEQ_PRESETS, SUBTYPES, type PlanKey, type Subtype } from '@frithly/core';
import { carryPreview, pickedPlan } from '@/lib/preview';
import { BUYER_INDUSTRIES, BUYER_REGIONS, BUYER_SIZES, cleanPicks, parseBuyer, type IcpSuggestion } from '@frithly/core';
import { inferIcp, readBrand, scanSite, summarizeSite } from '@frithly/engine';
import { requireUser } from '@/lib/auth';
import { importCompanies, normDomain } from '@/lib/companies';
import { enqueue } from '@/lib/queue';
import { allow } from '@/lib/guard';

/** Read the user's own site so "what you sell" starts filled in. */
export async function readSite(raw: string): Promise<{ name?: string; sells?: string }> {
  if (!(await aiOk())) return {};
  const d = normDomain(raw);
  if (!d) return {};
  const s = await scanSite(d).catch(() => null);
  if (!s?.ok) return {};
  const sells = process.env.ANTHROPIC_API_KEY ? await summarizeSite(d, s.text).catch(() => '') : '';
  return { name: s.name, sells };
}

type Suggested = { err?: string } & Partial<IcpSuggestion> & { site?: string; name?: string };

/** Who they sell to, from any of their own words. The AI reads it when there's a key; the plain reader fills any gap. */
/** Onboarding's AI reads: 30 an hour per user, then the plain reader only. */
async function aiOk() {
  const { user } = await requireUser();
  return allow(`onboard:u:${user.id}`, 30, 3600, { userId: user.id });
}

async function suggest(source: string, plainFallback: boolean): Promise<IcpSuggestion> {
  const plain = plainFallback ? parseBuyer(source) : { industries: [], sizes: [], countries: [], roles: '' };
  const ai = process.env.ANTHROPIC_API_KEY && (await aiOk())
    ? cleanPicks(await inferIcp(source, { industries: BUYER_INDUSTRIES, sizes: BUYER_SIZES, regions: BUYER_REGIONS }).catch(() => ({})))
    : cleanPicks({});
  return {
    industries: ai.industries.length ? ai.industries : plain.industries,
    sizes: ai.sizes.length ? ai.sizes : plain.sizes,
    countries: ai.countries.length ? ai.countries : plain.countries,
    roles: ai.roles || plain.roles,
    titles: ai.titles,
    sells: ai.sells,
  };
}

/** Welcome option 1: read their website. Site text describes the seller, so without AI we don't guess the buyer from it. */
export async function icpFromSite(raw: string): Promise<Suggested> {
  await requireUser();
  const d = normDomain(raw);
  if (!d) return { err: 'Enter your website, like acme.com.' };
  const s = await scanSite(d).catch(() => null);
  if (!s?.ok) return { err: 'We couldn’t read that website. Check the address, or describe your buyers in words instead.', site: d };
  return { ...(await suggest(s.text, false)), site: d, name: s.name };
}

/** Welcome option 2: their buyer in plain words. */
export async function icpFromText(raw: string): Promise<Suggested> {
  await requireUser();
  const t = raw.trim().slice(0, 2000);
  if (t.length < 8) return { err: 'Tell us a little more, like “US logistics firms, 20 to 100 staff, hiring ops leads”.' };
  return suggest(t, true);
}

const MAX_PDF = 10 * 1024 * 1024;

/** Welcome option 3: an ICP document, persona sheet or sales deck as a PDF. */
export async function icpFromPdf(fd: FormData): Promise<Suggested> {
  await requireUser();
  const f = fd.get('file');
  if (!(f instanceof File) || !f.size) return { err: 'Choose a PDF first.' };
  if (f.size > MAX_PDF) return { err: 'That PDF is over 10 MB. Try a shorter version.' };
  const bytes = new Uint8Array(await f.arrayBuffer());
  // Check the file itself, not just its name: every PDF starts with %PDF.
  if (String.fromCharCode(...bytes.slice(0, 4)) !== '%PDF') return { err: 'That file isn’t a PDF.' };
  try {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const { text } = await extractText(await getDocumentProxy(bytes), { mergePages: true });
    if (!text.trim()) return { err: 'We couldn’t find any text in this PDF. It may be scanned pages; try describing your buyers in words.' };
    return suggest(text, true);
  } catch {
    return { err: 'We couldn’t read this PDF. Try another file, or describe your buyers in words.' };
  }
}

/** The customer's postal address and logo from their own site, offered for them to confirm. */
export async function readBrandForSignup(raw: string): Promise<{ address?: string; addressFrom?: string; country?: string; logo?: string }> {
  await requireUser();
  const d = normDomain(raw);
  if (!d) return {};
  const b = await readBrand(d).catch(() => null);
  return b ? { address: b.address, addressFrom: b.addressFrom, country: b.country, logo: b.logo } : {};
}

/** A logo the client sends back: a small image data URL, and no scripts inside SVGs. */
function safeLogo(v?: string) {
  if (!v || v.length > 210_000) return undefined;
  const m = /^data:(image\/(?:png|jpeg|jpg|gif|webp|svg\+xml|x-icon|vnd\.microsoft\.icon));base64,([A-Za-z0-9+/=]+)$/.exec(v);
  if (!m) return undefined;
  if (m[1] === 'image/svg+xml' && /<script|on\w+\s*=|javascript:/i.test(Buffer.from(m[2], 'base64').toString('utf8'))) return undefined;
  return v;
}

export interface OnboardInput {
  site: string; name: string; company: string; sells: string; proof: string;
  industries: string[]; sizes: string[]; countries: string[]; titles: string; roles: string;
  watch: string[]; competitors: string; companies: string;
  address: string; optout: string; tz: string;
  logo?: string; brandCountry?: string;
}
const list = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);

export async function finishOnboarding(f: OnboardInput): Promise<{ err?: string; plan?: string | null; found?: number }> {
  const { user, ws } = await requireUser();
  if (!f.sells.trim()) return { err: 'Tell us what you sell.' };
  if (!f.address.trim()) return { err: 'Add your business postal address. Anti-spam law needs it in every email.' };
  const site = normDomain(f.site);
  const company = f.company.trim() || (site ? site.split('.')[0].replace(/\b\w/g, (m) => m.toUpperCase()) : 'My company');
  const profile = {
    offer: f.sells.trim(), proofPoint: f.proof.trim(), industries: f.industries, sizes: f.sizes, countries: f.countries,
    titles: list(f.titles), hiringRoles: list(f.roles), competitors: list(f.competitors), keywords: [],
  };
  const sending = { signature: `${f.name.trim()}\n${company}`, postalAddress: f.address.trim(), optOutLine: f.optout.trim() || 'Not relevant? Just reply “no” and I won’t email you again.', tz: f.tz || 'UTC', days: [1, 2, 3, 4, 5], startHour: 9, endHour: 17 };
  // Watching is chosen by kind of signal; everything in an unchosen kind is switched off.
  const brand = { logo: safeLogo(f.logo), country: f.brandCountry?.slice(0, 60) || undefined };
  const unwatched = (Object.keys(SUBTYPES) as Subtype[]).filter((k) => SUBTYPES[k].category !== 'DISQUALIFIER' && !f.watch.includes(SUBTYPES[k].category));
  await db.update(users).set({ name: f.name.trim() || null }).where(eq(users.id, user.id));
  let wsId = ws?.id;
  if (!wsId) {
    const [n] = await db.insert(workspaces).values({ name: company, website: site, brand, ownerId: user.id, plan: 'trial', trialEndsAt: new Date(Date.now() + (PLANS.trial.trialDays ?? 14) * 86_400_000), profile, sending, prefs: { approval: 'every', unwatched } }).returning();
    wsId = n.id;
    await db.insert(members).values({ workspaceId: wsId, userId: user.id, role: 'owner' });
    await db.insert(sequences).values({ workspaceId: wsId, name: SEQ_PRESETS.mix.name, steps: SEQ_PRESETS.mix.steps, isDefault: true });
  } else {
    await db.update(workspaces).set({ name: company, website: site, brand: { ...(ws!.brand ?? {}), ...brand }, profile, sending, prefs: { ...ws!.prefs, unwatched } }).where(eq(workspaces.id, wsId));
  }
  if (f.companies.trim()) await importCompanies(wsId, f.companies, 'onboarding');
  for (const c of await db.select({ id: companies.id }).from(companies).where(eq(companies.workspaceId, wsId))) await enqueue('scan-company', { companyId: c.id }, c.id).catch(() => null);
  // Start filling the list from the ICP right away instead of waiting for tonight's run.
  await enqueue('discover-workspace', { wsId }, wsId).catch(() => null);
  await db.update(workspaces).set({ onboardedAt: new Date() }).where(eq(workspaces.id, wsId));
  const [now] = await db.select({ plan: workspaces.plan }).from(workspaces).where(eq(workspaces.id, wsId));
  const found = await carryPreview(wsId, now.plan as PlanKey, sending.tz).catch(() => 0);
  return { plan: await pickedPlan(), found };
}
