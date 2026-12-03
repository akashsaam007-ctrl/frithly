import { get, getJson } from '../http';

/**
 * Job boards. Finds where a company posts its jobs (17 platforms plus the careers page's own
 * schema.org JobPosting data) and reads every open role, so hiring signals work for mid-market
 * firms on ADP, Paylocity, UKG or Workday as well as startups on Greenhouse or Lever.
 */
export type AtsProvider =
  | 'greenhouse' | 'lever' | 'ashby' | 'workable' | 'smartrecruiters'
  | 'workday' | 'paylocity' | 'ukg' | 'adp' | 'adp_wfn' | 'bamboohr' | 'jazzhr' | 'breezy' | 'recruitee'
  | 'rippling' | 'teamtailor' | 'jobvite' | 'icims' | 'site' | 'theirstack';
/** `slug` holds whatever the provider needs: a board name, a GUID, or `host|tenant|site` for Workday and UKG. */
export type AtsRef = { provider: AtsProvider; slug: string };
/** `postedAt` is null when the board gives no date; callers then use the date we first saw the job. */
export interface Job { id: string; title: string; location: string; postedAt: Date | null; url: string; text?: string }

/** Strip HTML (and HTML-escaped HTML, which Greenhouse returns) to plain text. */
export const plain = (html = '') =>
  html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/<(br|\/p|\/li|\/h\d)[^>]*>/gi, '. ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

const date = (v: unknown) => { const d = v == null || v === '' ? null : new Date(typeof v === 'number' ? v : String(v)); return d && !Number.isNaN(d.getTime()) ? d : null; };
const NOT_A_SLUG = new Set(['www', 'app', 'api', 'embed', 'jobs', 'marketing', 'assets-cdn', 'help', 'support', 'blog', 'wday', 'career', 'cdn']);

/* ---------- Finding the board ---------- */

type Rule = { provider: AtsProvider; re: RegExp; slug: (m: RegExpMatchArray) => string };
/** Most specific first. Each regex runs over the raw HTML of the homepage and careers pages. */
const RULES: Rule[] = [
  { provider: 'workday', re: /([a-z0-9-]+)\.(wd\d+)\.myworkday(?:jobs|site)\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?(?:recruiting\/[a-z0-9_-]+\/)?([A-Za-z0-9_-]+)/i, slug: (m) => `${m[1]}.${m[2]}.myworkdayjobs.com|${m[1]}|${m[3]}` },
  { provider: 'ukg', re: /(recruiting2?\.ultipro\.com|[a-z0-9-]+\.rec\.pro\.ukg\.net)\/([A-Z0-9_]+)\/JobBoard\/([0-9a-f-]{36})/i, slug: (m) => `${m[1]}|${m[2]}|${m[3]}` },
  { provider: 'paylocity', re: /recruiting\.paylocity\.com\/recruiting\/jobs\/(?:all|list)\/([0-9a-f-]{36})/i, slug: (m) => m[1] },
  { provider: 'adp', re: /myjobs\.adp\.com\/([a-z0-9_-]+)\/cx/i, slug: (m) => m[1] },
  { provider: 'adp_wfn', re: /workforcenow\.adp\.com\/[^"'\s<>]*?cid=([0-9a-f-]{36})/i, slug: (m) => m[1] },
  { provider: 'greenhouse', re: /(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/(?:embed\/job_board(?:\/js)?\?for=|embed\/job_app\?for=)?([a-z0-9_-]+)/i, slug: (m) => m[1] },
  { provider: 'lever', re: /jobs\.(?:eu\.)?lever\.co\/([a-z0-9_-]+)/i, slug: (m) => m[1] },
  { provider: 'ashby', re: /jobs\.ashbyhq\.com\/([a-z0-9_.-]+)/i, slug: (m) => m[1] },
  { provider: 'workable', re: /apply\.workable\.com\/([a-z0-9_-]+)/i, slug: (m) => m[1] },
  { provider: 'smartrecruiters', re: /(?:jobs|careers)\.smartrecruiters\.com\/([a-z0-9_-]+)/i, slug: (m) => m[1] },
  { provider: 'rippling', re: /ats\.rippling\.com\/(?:api\/v2\/board\/)?([a-z0-9_-]+)/i, slug: (m) => m[1] },
  { provider: 'bamboohr', re: /([a-z0-9-]+)\.bamboohr\.com\/(?:careers|jobs)/i, slug: (m) => m[1] },
  { provider: 'jazzhr', re: /([a-z0-9-]+)\.applytojob\.com/i, slug: (m) => m[1] },
  { provider: 'breezy', re: /([a-z0-9-]+)\.breezy\.hr/i, slug: (m) => m[1] },
  { provider: 'recruitee', re: /([a-z0-9-]+)\.recruitee\.com/i, slug: (m) => m[1] },
  { provider: 'teamtailor', re: /([a-z0-9-]+\.teamtailor\.com)/i, slug: (m) => m[1] },
  { provider: 'jobvite', re: /jobs\.jobvite\.com\/([a-z0-9_-]+)/i, slug: (m) => m[1] },
  { provider: 'icims', re: /((?:careers-)?[a-z0-9-]+\.icims\.com)/i, slug: (m) => m[1] },
];
/** A Paylocity job page links to one job; its listing GUID is on that page. */
const PAYLOCITY_JOB = /recruiting\.paylocity\.com\/recruiting\/jobs\/details\/(\d+)/i;

/** Every board a page points at, most specific platform first. */
export function matchBoards(html: string): AtsRef[] {
  const t = html.replace(/\\\//g, '/');
  const out: AtsRef[] = [];
  for (const r of RULES) {
    for (const m of t.matchAll(new RegExp(r.re.source, 'gi'))) {
      const slug = r.slug(m);
      const head = slug.split(/[|.]/)[0].toLowerCase();
      if (NOT_A_SLUG.has(head) || (r.provider === 'icims' && /^(www|community|developer)\./i.test(slug))) continue;
      if (!out.some((o) => o.provider === r.provider && o.slug.toLowerCase() === slug.toLowerCase())) out.push({ provider: r.provider, slug });
    }
  }
  return out;
}
export const matchBoard = (html: string): AtsRef | null => matchBoards(html)[0] ?? null;

const CAREER_LINK = /career|jobs?\b|join[-_ ]?(us|our|the)|employment|work[-_ ]?(with|for|at)[-_ ]?us|opportunit|hiring|openings|vacanc/i;
const OPENINGS_LINK = /open(ings|[-_ ]positions)|current|view[-_ ](all[-_ ])?jobs|search[-_ ]jobs|see[-_ ]jobs|apply|positions/i;

function links(html: string, base: string, re: RegExp) {
  const out = new Set<string>();
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
    if (!re.test(m[1]) && !re.test(plain(m[2]))) continue;
    try { const u = new URL(m[1], base); if (/^https?:$/.test(u.protocol)) out.add(u.href); } catch { /* bad href */ }
  }
  return [...out];
}

const sameSite = (u: string, domain: string) => { try { return new URL(u).hostname.replace(/^www\./, '').endsWith(domain.replace(/^www\./, '')); } catch { return false; } };

/**
 * Homepage → careers links (one hop, then one more hop for "view openings") → known default paths.
 * Links that point straight at a job board are matched without fetching them. A board with open
 * roles wins over one that is empty (sites often still link an old board). If nothing links
 * anywhere: guess the board name on platforms that allow it, then read schema.org JobPosting data
 * on the careers page, then (if THEIRSTACK_API_KEY is set) look the domain up in TheirStack, which
 * aggregates jobs from Indeed, LinkedIn and company sites.
 */
export async function detectAts(domain: string, name?: string): Promise<AtsRef | null> {
  const seen = new Set<string>();
  const pages: { url: string; html: string }[] = [];
  const tried = new Map<string, number>();
  let fallback: AtsRef | null = null;

  /** Returns the board if it has open roles; remembers an empty one in case nothing better turns up. */
  const accept = async (refs: AtsRef[]) => {
    for (const ref of refs) {
      const key = `${ref.provider}:${ref.slug}`.toLowerCase();
      if (tried.has(key) || tried.size >= 6) continue;
      const jobs = await fetchJobs(ref).catch(() => null); // null: dead or blocked board, never kept
      tried.set(key, jobs?.length ?? -1);
      if (jobs?.length) return ref;
      if (jobs) fallback ??= ref;
    }
    return null;
  };
  const fetchPage = async (url: string) => {
    if (seen.has(url) || seen.size >= 9) return null;
    seen.add(url);
    const r = await get(url);
    if (!r || r.status >= 400) return null;
    const p = { url: r.url, html: r.text };
    pages.push(p);
    return p;
  };
  const boardsOn = async (p: { url: string; html: string } | null) => {
    if (!p) return [];
    const refs = [...matchBoards(p.url), ...matchBoards(p.html)];
    const job = p.html.match(PAYLOCITY_JOB);
    if (job && !refs.some((r) => r.provider === 'paylocity')) {
      const r = await get(`https://recruiting.paylocity.com/Recruiting/Jobs/Details/${job[1]}`, { skipRobots: true });
      const g = r?.text.match(/jobs\/all\/([0-9a-f-]{36})/i);
      if (g) refs.push({ provider: 'paylocity', slug: g[1] });
    }
    return refs;
  };

  const home = await fetchPage(`https://${domain}/`);
  let hit = await accept(await boardsOn(home));
  if (hit) return hit;
  const level1 = home ? links(home.html, home.url, CAREER_LINK) : [];
  if ((hit = await accept(level1.flatMap((u) => matchBoards(u))))) return hit;
  const careerPages = [...level1.filter((u) => sameSite(u, domain)).slice(0, 3), ...['/careers', '/jobs', '/careers/', '/about/careers', '/company/careers'].map((p) => `https://${domain}${p}`)];
  for (const u of careerPages) {
    const p = await fetchPage(u);
    if ((hit = await accept(await boardsOn(p)))) return hit;
    if (!p) continue;
    const next = links(p.html, p.url, OPENINGS_LINK);
    if ((hit = await accept(next.flatMap((u2) => matchBoards(u2))))) return hit;
    for (const u2 of next.filter((x) => sameSite(x, domain)).slice(0, 2)) {
      if ((hit = await accept(await boardsOn(await fetchPage(u2))))) return hit;
    }
    if (pages.length >= 6) break;
  }
  if (fallback) return fallback;

  if ((hit = await guessBoard(domain, name))) return hit;
  const withPostings = pages.find((p) => jsonLdJobs(p.html, p.url).length > 0);
  if (withPostings) return { provider: 'site', slug: withPostings.url };
  if (process.env.THEIRSTACK_API_KEY && (await fetchJobs({ provider: 'theirstack', slug: domain }).catch(() => [])).length) return { provider: 'theirstack', slug: domain };
  return null;
}

/** Board names that are safe to guess: the full domain stem, and the company name with no spaces. */
export function slugGuesses(domain: string, name?: string) {
  const stem = domain.replace(/^www\./, '').split('.')[0].toLowerCase();
  const n = (name ?? '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
  return [...new Set([stem, n].filter((s) => s.length >= 5))];
}

async function guessBoard(domain: string, name?: string): Promise<AtsRef | null> {
  for (const slug of slugGuesses(domain, name)) {
    for (const provider of ['greenhouse', 'lever', 'ashby', 'bamboohr', 'recruitee', 'rippling', 'workable', 'breezy'] as const) {
      const jobs = await fetchJobs({ provider, slug }).catch(() => []);
      if (jobs.length) return { provider, slug };
    }
  }
  return null;
}

/* ---------- Reading the board ---------- */

/** Workday says "Posted Today", "Posted 3 Days Ago" or "Posted 30+ Days Ago". */
export function workdayPosted(s = '', now = new Date()) {
  const t = s.toLowerCase();
  const day = 86_400_000;
  if (t.includes('today')) return now;
  if (t.includes('yesterday')) return new Date(now.getTime() - day);
  const n = t.match(/(\d+)\+?\s*days?/);
  return n ? new Date(now.getTime() - Number(n[1]) * day) : null;
}

/** schema.org JobPosting entries in a page, whether alone, in an array or in an @graph. */
export function jsonLdJobs(html: string, pageUrl: string): Job[] {
  const out: Job[] = [];
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try { data = JSON.parse(m[1].trim()); } catch { continue; }
    const items: Record<string, unknown>[] = [];
    const walk = (x: unknown) => {
      if (Array.isArray(x)) x.forEach(walk);
      else if (x && typeof x === 'object') {
        const o = x as Record<string, unknown>;
        if (o['@type'] === 'JobPosting' || (Array.isArray(o['@type']) && (o['@type'] as string[]).includes('JobPosting'))) items.push(o);
        if (o['@graph']) walk(o['@graph']);
        if (o.itemListElement) walk(o.itemListElement);
        if (o.item) walk(o.item);
      }
    };
    walk(data);
    for (const j of items) {
      const loc = (Array.isArray(j.jobLocation) ? j.jobLocation[0] : j.jobLocation) as { address?: { addressLocality?: string; addressRegion?: string } } | undefined;
      const url = String(j.url ?? pageUrl);
      out.push({
        id: String((j.identifier as { value?: string })?.value ?? j.identifier ?? url + String(j.title)),
        title: plain(String(j.title ?? '')), location: [loc?.address?.addressLocality, loc?.address?.addressRegion].filter(Boolean).join(', '),
        postedAt: date(j.datePosted), url, text: plain(String(j.description ?? '')),
      });
    }
  }
  return out.filter((j) => j.title);
}

/** The board could not be read (blocked, down, changed). Callers must not read this as "no open roles". */
export class BoardUnreadable extends Error {
  constructor(public ref: AtsRef, why: string) { super(`${ref.provider}:${ref.slug} unreadable (${why})`); }
}

/** Every open role on the board. Throws BoardUnreadable when the board can't be read, so an outage never looks like zero jobs. */
export async function fetchJobs(ref: AtsRef): Promise<Job[]> {
  const s = ref.slug;
  const json = async <T>(url: string, o: Parameters<typeof getJson>[1] = {}) => {
    const d = await getJson<T>(url, o);
    if (d == null) throw new BoardUnreadable(ref, 'no JSON');
    return d;
  };
  const page = async (url: string) => {
    const r = await get(url, { skipRobots: true });
    if (!r || r.status >= 400) throw new BoardUnreadable(ref, `HTTP ${r?.status ?? 'error'}`);
    return r;
  };
  switch (ref.provider) {
    case 'greenhouse': {
      const d = await json<{ jobs: { id: number; title: string; location?: { name: string }; updated_at: string; first_published?: string; absolute_url: string; content?: string }[] }>(
        `https://boards-api.greenhouse.io/v1/boards/${s}/jobs?content=true`);
      return (d?.jobs ?? []).map((j) => ({ id: String(j.id), title: j.title, location: j.location?.name ?? '', postedAt: date(j.first_published ?? j.updated_at), url: j.absolute_url, text: plain(j.content) }));
    }
    case 'lever': {
      const d = await json<{ id: string; text: string; categories?: { location?: string }; createdAt: number; hostedUrl: string; descriptionPlain?: string; lists?: { text: string; content: string }[] }[]>(
        `https://api.lever.co/v0/postings/${s}?mode=json`);
      return (Array.isArray(d) ? d : []).map((j) => ({
        id: j.id, title: j.text, location: j.categories?.location ?? '', postedAt: date(j.createdAt), url: j.hostedUrl,
        text: [j.descriptionPlain ?? '', ...(j.lists ?? []).map((l) => `${l.text}: ${plain(l.content)}`)].join(' '),
      }));
    }
    case 'ashby': {
      const d = await json<{ jobs: { id: string; title: string; location?: string; publishedAt?: string; jobUrl: string; descriptionPlain?: string }[] }>(
        `https://api.ashbyhq.com/posting-api/job-board/${s}`);
      return (d?.jobs ?? []).map((j) => ({ id: j.id, title: j.title, location: j.location ?? '', postedAt: date(j.publishedAt), url: j.jobUrl, text: j.descriptionPlain }));
    }
    case 'workable': {
      const d = await json<{ jobs: { shortcode: string; title: string; city?: string; country?: string; published_on?: string; created_at?: string; url: string; description?: string }[] }>(
        `https://apply.workable.com/api/v1/widget/accounts/${s}?details=true`);
      return (d?.jobs ?? []).map((j) => ({ id: j.shortcode, title: j.title, location: [j.city, j.country].filter(Boolean).join(', '), postedAt: date(j.published_on ?? j.created_at), url: j.url, text: plain(j.description) }));
    }
    case 'smartrecruiters': {
      const d = await json<{ content: { id: string; name: string; releasedDate?: string; location?: { city?: string; country?: string } }[] }>(
        `https://api.smartrecruiters.com/v1/companies/${s}/postings?limit=100`);
      return (d?.content ?? []).map((j) => ({ id: j.id, title: j.name, location: [j.location?.city, j.location?.country].filter(Boolean).join(', '), postedAt: date(j.releasedDate), url: `https://jobs.smartrecruiters.com/${s}/${j.id}` }));
    }
    case 'workday': {
      const [host, tenant, site] = s.split('|');
      const out: Job[] = [];
      for (let offset = 0; offset < 200; offset += 20) {
        const d = await json<{ total?: number; jobPostings?: { title: string; externalPath: string; locationsText?: string; postedOn?: string; bulletFields?: string[] }[] }>(
          `https://${host}/wday/cxs/${tenant}/${site}/jobs`, { method: 'POST', body: { limit: 20, offset, searchText: '', appliedFacets: {} } });
        const page = d?.jobPostings ?? [];
        out.push(...page.map((j) => ({ id: j.bulletFields?.[0] ?? j.externalPath, title: j.title, location: j.locationsText ?? '', postedAt: workdayPosted(j.postedOn), url: `https://${host}/${site}${j.externalPath}` })));
        if (page.length < 20 || out.length >= (d?.total ?? 0)) break;
      }
      return out;
    }
    case 'paylocity': {
      const r = await page(`https://recruiting.paylocity.com/Recruiting/Jobs/All/${s}`);
      const m = r?.text.match(/window\.pageData\s*=\s*(\{[\s\S]*?\});\s*\n/);
      if (!m) throw new BoardUnreadable(ref, 'no pageData');
      try {
        const d = JSON.parse(m[1]) as { Jobs?: { JobId: number; JobTitle: string; PublishedDate?: string; Description?: string; JobLocation?: { City?: string; State?: string }; IsInternal?: boolean }[] };
        return (d.Jobs ?? []).filter((j) => !j.IsInternal).map((j) => ({
          id: String(j.JobId), title: j.JobTitle, location: [j.JobLocation?.City, j.JobLocation?.State].filter(Boolean).join(', '),
          postedAt: date(j.PublishedDate), url: `https://recruiting.paylocity.com/Recruiting/Jobs/Details/${j.JobId}`, text: plain(j.Description),
        }));
      } catch { throw new BoardUnreadable(ref, 'bad pageData'); }
    }
    case 'ukg': {
      const [host, tenant, board] = s.split('|');
      const d = await json<{ opportunities?: { Id: string; Title: string; PostedDate?: string; BriefDescription?: string; Locations?: { Address?: { City?: string; State?: { Code?: string } } }[] }[] }>(
        `https://${host}/${tenant}/JobBoard/${board}/JobBoardView/LoadSearchResults`,
        { method: 'POST', body: { opportunitySearch: { Top: 100, Skip: 0, QueryString: '', OrderBy: [{ Value: 'postedDateDesc', PropertyName: 'PostedDate', Ascending: false }], Filters: [] }, matchCriteria: { PreferredJobs: [], Educations: [], LicenseAndCertifications: [], Skills: [], hasNoLicenses: false, SkippedSkills: [] } } });
      return (d?.opportunities ?? []).map((j) => ({
        id: j.Id, title: j.Title, location: [j.Locations?.[0]?.Address?.City, j.Locations?.[0]?.Address?.State?.Code].filter(Boolean).join(', '),
        postedAt: date(j.PostedDate), url: `https://${host}/${tenant}/JobBoard/${board}/OpportunityDetail?opportunityId=${j.Id}`, text: plain(j.BriefDescription),
      }));
    }
    case 'adp': {
      const site = await json<{ orgoid?: string }>(`https://myjobs.adp.com/public/staffing/v1/career-site/${s}`);
      if (!site.orgoid) throw new BoardUnreadable(ref, 'no orgoid');
      const d = await json<{ jobRequisitions?: { reqId: string; jobTitle?: string; requisitionTitle?: string; postDate?: string; requisitionLocations?: { address?: { cityName?: string; countrySubdivisionLevel1?: { codeValue?: string } } }[] }[] }>(
        `https://myjobs.adp.com/public/staffing/v1/job-requisitions?$top=200`, { headers: { orgoid: site.orgoid, 'accept-language': 'en-US' } });
      return (d?.jobRequisitions ?? []).map((j) => ({
        id: j.reqId, title: j.jobTitle ?? j.requisitionTitle ?? '', postedAt: date(j.postDate),
        location: [j.requisitionLocations?.[0]?.address?.cityName, j.requisitionLocations?.[0]?.address?.countrySubdivisionLevel1?.codeValue].filter(Boolean).join(', '),
        url: `https://myjobs.adp.com/${s}/cx/job-details?reqId=${j.reqId}`,
      })).filter((j) => j.title);
    }
    case 'adp_wfn': {
      const d = await json<{ jobRequisitions?: { itemID: string; requisitionTitle: string; postDate?: string; requisitionLocations?: { nameCode?: { shortName?: string } }[] }[] }>(
        `https://workforcenow.adp.com/mascsr/default/careercenter/public/events/staffing/v1/job-requisitions?cid=${s}&lang=en_US&iccFlag=yes&eccFlag=yes&$top=200`);
      return (d?.jobRequisitions ?? []).map((j) => ({
        id: j.itemID, title: j.requisitionTitle, location: j.requisitionLocations?.[0]?.nameCode?.shortName ?? '', postedAt: date(j.postDate),
        url: `https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=${s}&jobId=${j.itemID}`,
      }));
    }
    case 'bamboohr': {
      const d = await json<{ result?: { id: string; jobOpeningName: string; location?: { city?: string; state?: string } }[] }>(`https://${s}.bamboohr.com/careers/list`);
      return (d?.result ?? []).map((j) => ({ id: j.id, title: j.jobOpeningName, location: [j.location?.city, j.location?.state].filter(Boolean).join(', '), postedAt: null, url: `https://${s}.bamboohr.com/careers/${j.id}` }));
    }
    case 'jazzhr': {
      const r = await page(`https://${s}.applytojob.com/apply`);
      const out = new Map<string, Job>();
      for (const m of (r?.text ?? '').matchAll(/href="(https:\/\/[a-z0-9-]+\.applytojob\.com\/apply\/([A-Za-z0-9]+)\/[^"?]*)[^"]*"[^>]*>([^<]+)</g)) {
        if (!out.has(m[2])) out.set(m[2], { id: m[2], title: plain(m[3]), location: '', postedAt: null, url: m[1] });
      }
      return [...out.values()].filter((j) => j.title && !/^apply/i.test(j.title));
    }
    case 'breezy': {
      const d = await json<{ id: string; name: string; published_date?: string; url: string; location?: { name?: string } }[]>(`https://${s}.breezy.hr/json`);
      return (Array.isArray(d) ? d : []).map((j) => ({ id: j.id, title: j.name, location: j.location?.name ?? '', postedAt: date(j.published_date), url: j.url }));
    }
    case 'recruitee': {
      const d = await json<{ offers?: { id: number; title: string; published_at?: string; careers_url: string; location?: string; description?: string }[] }>(`https://${s}.recruitee.com/api/offers/`);
      return (d?.offers ?? []).map((j) => ({ id: String(j.id), title: j.title, location: j.location ?? '', postedAt: date(j.published_at), url: j.careers_url, text: plain(j.description) }));
    }
    case 'rippling': {
      const d = await json<{ items?: { id: string; name: string; url: string; locations?: { name?: string }[] }[] }>(`https://ats.rippling.com/api/v2/board/${s}/jobs?page=0&pageSize=100`);
      return (d?.items ?? []).map((j) => ({ id: j.id, title: j.name, location: j.locations?.[0]?.name ?? '', postedAt: null, url: j.url }));
    }
    case 'teamtailor': {
      const r = await page(`https://${s}/jobs.rss`);
      return [...(r?.text ?? '').matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
        const tag = (t: string) => (m[1].match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) ?? [])[1]?.replace(/<!\[CDATA\[|\]\]>/g, '') ?? '';
        return { id: tag('guid') || tag('link'), title: plain(tag('title')), location: plain(tag('tt:city')), postedAt: date(tag('pubDate')), url: tag('link'), text: plain(tag('description')) };
      }).filter((j) => j.title);
    }
    case 'jobvite': {
      const r = await page(`https://jobs.jobvite.com/${s}/jobs`);
      const out = new Map<string, Job>();
      for (const m of (r?.text ?? '').matchAll(/href="(\/[a-z0-9_-]+\/job\/([A-Za-z0-9]+))[^"]*"[^>]*>([\s\S]{1,200}?)<\/a>/gi)) {
        if (!out.has(m[2])) out.set(m[2], { id: m[2], title: plain(m[3]), location: '', postedAt: null, url: `https://jobs.jobvite.com${m[1]}` });
      }
      return [...out.values()].filter((j) => j.title);
    }
    case 'icims': {
      const r = await page(`https://${s}/jobs/search?ss=1&in_iframe=1&pr=0`);
      const out = new Map<string, Job>();
      for (const m of (r?.text ?? '').matchAll(/href="(https?:\/\/[^"]*\/jobs\/(\d+)\/([^/"]+)\/job)[^"]*"/gi)) {
        if (!out.has(m[2])) out.set(m[2], { id: m[2], title: decodeURIComponent(m[3]).replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), location: '', postedAt: null, url: m[1] });
      }
      return [...out.values()];
    }
    case 'theirstack': {
      // Paid: TheirStack charges per job returned, so ask only for the last 60 days and at most 40.
      const key = process.env.THEIRSTACK_API_KEY;
      if (!key) throw new BoardUnreadable(ref, 'no TheirStack key');
      const d = await json<{ data?: { id: number; job_title: string; url?: string; final_url?: string; date_posted?: string; location?: string; description?: string }[] }>(
        'https://api.theirstack.com/v1/jobs/search',
        { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: { company_domain_or: [s], posted_at_max_age_days: 60, limit: 40, page: 0 }, timeoutMs: 30000 });
      return (d?.data ?? []).map((j) => ({ id: String(j.id), title: j.job_title, location: j.location ?? '', postedAt: date(j.date_posted), url: j.final_url ?? j.url ?? '', text: plain(j.description) }));
    }
    case 'site': {
      const r = await page(s);
      return jsonLdJobs(r.text, r.url);
    }
  }
}

/** Page text without scripts, styles and navigation, for boards whose pages carry no JobPosting data. */
function pageText(html: string) {
  const main = html.match(/<main[\s\S]*?<\/main>/i)?.[0] ?? html.match(/<body[\s\S]*?<\/body>/i)?.[0] ?? html;
  return plain(main.replace(/<(script|style|nav|header|footer|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')).slice(0, 8000);
}

/**
 * The full description (and a date, if the list had none) for one job. Used for boards that list
 * titles only, and only for roles worth reading. Returns null when the page can't be read.
 */
export async function jobDetail(ref: AtsRef, job: Job): Promise<{ text: string; postedAt: Date | null } | null> {
  if (ref.provider === 'bamboohr') {
    const d = await getJson<{ result?: { jobOpening?: { description?: string; datePosted?: string } } }>(`https://${ref.slug}.bamboohr.com/careers/${job.id}/detail`);
    const o = d?.result?.jobOpening;
    return o ? { text: plain(o.description), postedAt: date(o.datePosted) } : null;
  }
  if (ref.provider === 'workday') {
    const [host, tenant, site] = ref.slug.split('|');
    const path = job.url.split(`/${site}`)[1];
    if (!path) return null;
    const d = await getJson<{ jobPostingInfo?: { jobDescription?: string; startDate?: string } }>(`https://${host}/wday/cxs/${tenant}/${site}${path}`);
    const o = d?.jobPostingInfo;
    return o ? { text: plain(o.jobDescription), postedAt: date(o.startDate) } : null;
  }
  if (!job.url) return null;
  const r = await get(job.url, { skipRobots: ref.provider !== 'site' });
  if (!r || r.status >= 400) return null;
  const ld = jsonLdJobs(r.text, r.url)[0];
  if (ld?.text) return { text: ld.text, postedAt: ld.postedAt };
  const text = pageText(r.text);
  return text.length > 200 ? { text, postedAt: null } : null;
}

/** Group fresh postings that match the roles the user cares about into one signal. */
export function hiringSignal(jobs: Job[], roles: string[], maxAgeDays = 30) {
  const since = Date.now() - maxAgeDays * 86_400_000;
  const re = roles.length ? new RegExp(roles.map((r) => r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i') : null;
  const hits = jobs.filter((j) => (j.postedAt?.getTime() ?? Date.now()) >= since && (!re || re.test(j.title)));
  if (!hits.length) return null;
  const top = hits.slice(0, 3).map((j) => j.title);
  const label = hits.length === 1 ? `Hiring a ${hits[0].title}` : `Hiring ${hits.length} roles incl. ${top[0]}`;
  return {
    label,
    detail: `${hits.length} open role${hits.length > 1 ? 's' : ''} posted in the last ${maxAgeDays} days: ${top.join(', ')}${hits.length > 3 ? '…' : ''}`,
    url: hits[0].url,
    fingerprint: `hiring:${hits.map((h) => h.id).sort().join(',')}`,
  };
}
