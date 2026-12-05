import * as cheerio from 'cheerio';
import { isPublicUrl } from '../ssrf';
import { get } from '../http';

/**
 * A customer's own business details, read from their website at signup: postal address and logo.
 * Both are suggestions the customer confirms; nothing here is used unseen.
 */
export interface Brand {
  address?: string;
  /** Where the address was found, so the user can check it. */
  addressFrom?: string;
  country?: string;
  logoUrl?: string;
  /** The logo as a small data URL, so the app never hotlinks the customer's site. */
  logo?: string;
}

const PAGES = ['/', '/contact', '/contact-us', '/about', '/about-us', '/imprint', '/impressum', '/legal', '/privacy', '/privacy-policy'];

type Addr = { streetAddress?: string; addressLocality?: string; addressRegion?: string; postalCode?: string; addressCountry?: string | { name?: string } };

function fromJsonLd($: cheerio.CheerioAPI): { addr?: Addr; logo?: string } {
  const out: { addr?: Addr; logo?: string } = {};
  const visit = (n: unknown) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) { n.forEach(visit); return; }
    const o = n as Record<string, unknown>;
    const t = String(o['@type'] ?? '');
    if (!out.addr && (t === 'PostalAddress' || o.streetAddress) && (o.streetAddress || o.postalCode)) out.addr = o as Addr;
    if (!out.addr && o.address && typeof o.address === 'object') visit(o.address);
    if (!out.logo && /Organization|Corporation|LocalBusiness|Brand/.test(t) && o.logo) {
      const l = o.logo as string | { url?: string };
      out.logo = typeof l === 'string' ? l : l.url;
    }
    for (const v of Object.values(o)) if (v && typeof v === 'object') visit(v);
  };
  $('script[type="application/ld+json"]').each((_, el) => { try { visit(JSON.parse($(el).text())); } catch { /* broken JSON-LD is common */ } });
  return out;
}

function fromMicrodata($: cheerio.CheerioAPI): Addr | undefined {
  const s = $('[itemprop="streetAddress"]').first().text().trim();
  if (!s) return undefined;
  return {
    streetAddress: s,
    addressLocality: $('[itemprop="addressLocality"]').first().text().trim(),
    addressRegion: $('[itemprop="addressRegion"]').first().text().trim(),
    postalCode: $('[itemprop="postalCode"]').first().text().trim(),
    addressCountry: $('[itemprop="addressCountry"]').first().text().trim(),
  };
}

const join = (a: Addr) => {
  const country = typeof a.addressCountry === 'object' ? a.addressCountry?.name : a.addressCountry;
  return [a.streetAddress, a.addressLocality, [a.addressRegion, a.postalCode].filter(Boolean).join(' '), country]
    .map((x) => (x ?? '').toString().replace(/\s+/g, ' ').trim()).filter(Boolean).join(', ');
};

/** Postcode shapes for the markets we sell to. Each needs a street-looking word nearby to count. */
const POSTCODES: [string, RegExp][] = [
  ['United States', /\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/],
  ['United Kingdom', /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/],
  ['India', /\b\d{3}\s?\d{3}\b/],
  ['Canada', /\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/],
  ['Germany', /\b\d{5}\s+[A-ZÄÖÜ][a-zäöüß]+/],
  ['Australia', /\b(?:NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\s+\d{4}\b/],
];
const STREET = /(?<![\d-])\b(\d{1,4}(?:[-/]\d{1,4})?[A-Za-z]{0,2},?\s+(?:\d{1,4}[A-Za-z]{0,2}\s+)?[A-Za-z].{2,40}?\b(street|st|road|rd|avenue|ave|lane|ln|boulevard|blvd|drive|dr|way|place|pl|court|ct|square|sq|floor|suite|ste|building|tower|park|nagar|layout|main|cross|marg|straße|strasse|str)\b\.?)/i;

/** A postal address written as plain text in a page's footer or contact section. */
export function addressFromText(text: string): { address: string; country: string } | null {
  // Lines often end in a comma; strip it so joined lines read "151, GST Road", not "151,, GST Road".
  const chunks = text.split(/\s{2,}|\n|\||•|·/).map((s) => s.trim().replace(/^[:,]\s*|[,;]\s*$/g, '').trim()).filter((s) => s.length > 3 && s.length < 220);
  for (let i = 0; i < chunks.length; i++) {
    // An address is often split across two or three neighbouring chunks; look at small windows.
    for (const span of [1, 2, 3]) {
      const w = chunks.slice(i, i + span).join(', ');
      if (w.length > 200 || /©|copyright|all rights|cookie|privacy|terms/i.test(w)) continue;
      const street = STREET.exec(w);
      if (!street) continue;
      for (const [country, re] of POSTCODES) {
        const m = re.exec(w.slice(street.index));
        if (m) {
          const end = street.index + m.index + m[0].length;
          let a = w.slice(street.index, end).replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').trim();
          if (/\b(united states|usa|united kingdom|uk|india|canada|germany|australia)\b/i.test(w.slice(end, end + 20))) a += ', ' + w.slice(end).match(/[A-Za-z ]+/)?.[0].trim();
          return { address: a, country };
        }
      }
    }
  }
  return null;
}

function logoFromHtml($: cheerio.CheerioAPI, base: string): string | undefined {
  const abs = (u?: string) => { if (!u) return undefined; try { return new URL(u, base).href; } catch { return undefined; } };
  const root = new URL(base).hostname.replace(/^www\./, '').split('.')[0].toLowerCase();
  const ok = (_: number, el: Parameters<cheerio.CheerioAPI>[0]) => !/sprite|placeholder|data:image\/gif/i.test($(el).attr('src') ?? '');
  // Strongest first: the image inside the link back to the home page, then one named after the company,
  // then anything called a logo. Menus often hold product logos, so a bare "logo" match comes last.
  const candidates = [
    $('header a[href="/"] img, nav a[href="/"] img, a[href="/"] img, header a[href="' + base + '"] img').filter(ok).first().attr('src'),
    $('img').filter((i, el) => {
      if (!ok(i, el)) return false;
      // Judge by the file name and alt text, not the full address: CDNs carry the company name for every image.
      const file = ($(el).attr('src') ?? '').split('?')[0].split('/').pop() ?? '';
      const named = `${$(el).attr('alt') ?? ''} ${file}`;
      return new RegExp(root, 'i').test(named) && /logo|brand/i.test(`${named} ${$(el).attr('class') ?? ''}`);
    }).first().attr('src'),
    $('header [class*="logo" i] img, header img[class*="logo" i], header img[alt*="logo" i]').filter(ok).first().attr('src'),
  ];
  const img = candidates.find(Boolean);
  if (img) return abs(img);
  const touch = $('link[rel="apple-touch-icon"], link[rel="apple-touch-icon-precomposed"]').last().attr('href');
  if (touch) return abs(touch);
  const icons = $('link[rel~="icon"]').toArray().map((el) => ({ href: $(el).attr('href'), size: Number(($(el).attr('sizes') ?? '0').split('x')[0]) || ($(el).attr('href')?.endsWith('.svg') ? 512 : 16) }));
  const best = icons.sort((a, b) => b.size - a.size)[0];
  return abs(best?.href) ?? abs('/favicon.ico');
}

const MAX_LOGO_BYTES = 150_000;

/** Download a logo and keep it as a data URL. Images only, small files only. */
export async function fetchLogo(url: string): Promise<string | undefined> {
  try {
    // Followed by hand so a redirect can't lead into this server's own network.
    let u = new URL(url), r: Response | null = null;
    for (let hop = 0; hop < 4 && !r; hop++) {
      if (!(await isPublicUrl(u))) return undefined;
      const x = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'FrithlyBot/1.0 (+https://frithly.com/bot)' } });
      const loc = x.status >= 300 && x.status < 400 ? x.headers.get('location') : null;
      if (loc) u = new URL(loc, u); else r = x;
    }
    if (!r) return undefined;
    const type = (r.headers.get('content-type') ?? '').split(';')[0].trim();
    if (!r.ok || !/^image\/(png|jpeg|jpg|gif|webp|svg\+xml|x-icon|vnd\.microsoft\.icon)$/.test(type)) return undefined;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > MAX_LOGO_BYTES) return undefined;
    // SVG can carry scripts; only keep ones without them.
    if (type === 'image/svg+xml' && /<script|on\w+\s*=|javascript:/i.test(buf.toString('utf8'))) return undefined;
    return `data:${type};base64,${buf.toString('base64')}`;
  } catch {
    return undefined;
  }
}

export async function readBrand(domain: string): Promise<Brand> {
  const out: Brand = {};
  for (const path of PAGES) {
    if (out.address && out.logoUrl) break;
    const r = await get(`https://${domain}${path}`).catch(() => null);
    if (!r || r.status >= 400 || !r.text) continue;
    const $ = cheerio.load(r.text);
    const ld = fromJsonLd($);
    if (!out.logoUrl) out.logoUrl = (ld.logo && new URL(ld.logo, `https://${domain}/`).href) || (path === '/' ? logoFromHtml($, `https://${domain}/`) : undefined);
    if (!out.address) {
      const a = ld.addr ?? fromMicrodata($);
      // A street line is required: a postcode or a city alone isn't a postal address.
      if (a?.streetAddress && String(a.streetAddress).trim().length > 4 && join(a).length > 15) {
        out.address = join(a);
        out.addressFrom = path;
        const c = typeof a.addressCountry === 'object' ? a.addressCountry?.name : a.addressCountry;
        if (c) out.country = c;
        continue;
      }
      $('script,style,noscript,svg').remove();
      // Keep element boundaries as line breaks, or "6th StreetAustin" runs together.
      $('br,p,div,li,span,a,address,td,h1,h2,h3,h4,h5,h6').after('\n');
      const tagged = $('address').first().text();
      const area = path === '/' ? $('footer').text() || $('body').text().slice(-3000) : $('main').text() || $('body').text();
      const t = addressFromText(tagged.replace(/[ \t]+/g, ' ')) ?? addressFromText(area.replace(/[ \t]+/g, ' '));
      if (t) { out.address = t.address; out.addressFrom = path; out.country = t.country; }
    }
  }
  if (out.logoUrl) out.logo = await fetchLogo(out.logoUrl);
  // Home page unreadable or its logo unusable: the site icon is better than nothing.
  if (!out.logo) { out.logoUrl = `https://${domain}/favicon.ico`; out.logo = await fetchLogo(out.logoUrl); if (!out.logo) out.logoUrl = undefined; }
  return out;
}
