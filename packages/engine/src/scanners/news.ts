import * as cheerio from 'cheerio';
import { classifyNews, headlineNames, NEWS_QUERIES, type Subtype } from '@frithly/core';
import { get } from '../http';

export interface NewsItem { title: string; url: string; at: Date; source: string; kind: 'funding' | 'news' }

const FUNDING = /\b(raises?|raised|funding|series [a-e]|seed round|pre-seed|investment|backed by|secures? \$|₹\s?\d+\s?(crore|cr))/i;
const NOTABLE = /\b(launch(es|ed)?|expands?|acquires?|acquired|partners? with|opens?|appoints?|names .* (ceo|cro|vp))/i;

/** Google News RSS search for the company name. Only items from the last `days` days. */
export async function scanNews(companyName: string, domain: string, days = 45): Promise<NewsItem[]> {
  const q = encodeURIComponent(`"${companyName}"`);
  const r = await get(`https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`, { skipRobots: true });
  if (!r || r.status >= 400) return [];
  const $ = cheerio.load(r.text, { xml: true });
  const since = Date.now() - days * 86_400_000;
  const root = domain.split('.')[0].toLowerCase();
  const out: NewsItem[] = [];
  $('item').each((_, el) => {
    const title = $(el).find('title').text();
    const at = new Date($(el).find('pubDate').text());
    if (!(at.getTime() >= since)) return;
    const low = title.toLowerCase();
    if (!low.includes(companyName.toLowerCase()) && !low.includes(root)) return;
    const kind = FUNDING.test(title) ? 'funding' : NOTABLE.test(title) ? 'news' : null;
    if (!kind) return;
    out.push({ title, url: $(el).find('link').text(), at, source: $(el).find('source').text(), kind });
  });
  return out.sort((a, b) => b.at.getTime() - a.at.getTime());
}

/** One Google News RSS boolean query per category, scoped to the company name. */
export async function newsByQuery(companyName: string, domain: string, query: keyof typeof NEWS_QUERIES, days = 45) {
  const q = encodeURIComponent(`"${companyName}" ${NEWS_QUERIES[query]}`);
  let r = await get(`https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`, { skipRobots: true });
  // Google sometimes answers bots with a captcha page; Bing News RSS takes the same boolean query.
  if (!r || r.status >= 400 || !r.text.includes('<rss')) r = await get(`https://www.bing.com/news/search?q=${q}&format=rss`, { skipRobots: true });
  if (!r || r.status >= 400 || !r.text.includes('<rss')) return [];
  const $ = cheerio.load(r.text, { xml: true });
  const since = Date.now() - days * 86_400_000;
  const out: { title: string; url: string; at: Date; source: string; subtype: Subtype }[] = [];
  $('item').each((_, el) => {
    const title = $(el).find('title').text().replace(/\s+-\s+[^-]+$/, '');
    const at = new Date($(el).find('pubDate').text());
    if (!(at.getTime() >= since)) return;
    if (!headlineNames(title, companyName) && !title.toLowerCase().includes(domain.toLowerCase())) return;
    const subtype = classifyNews(title, query);
    if (subtype) out.push({ title, url: $(el).find('link').text(), at, source: $(el).find('source').text() || $(el).find('News\\:Source').text(), subtype });
  });
  return out;
}

/**
 * All of a company's recent news in ONE search (instead of one per category), each headline sorted
 * into leadership, compliance, expansion/funding or layoff afterwards. A quarter of the requests.
 */
export async function companyNews(companyName: string, domain: string, days = 45) {
  const q = encodeURIComponent(`"${companyName}"`);
  let r = await get(`https://news.google.com/rss/search?q=${q}+when:${days}d&hl=en-US&gl=US&ceid=US:en`, { skipRobots: true });
  if (!r || r.status >= 400 || !r.text.includes('<rss')) r = await get(`https://www.bing.com/news/search?q=${q}&format=rss`, { skipRobots: true });
  if (!r || r.status >= 400 || !r.text.includes('<rss')) return null; // couldn't read: not the same as "no news"
  const $ = cheerio.load(r.text, { xml: true });
  const since = Date.now() - days * 86_400_000;
  const out: { title: string; url: string; at: Date; source: string; subtype: Subtype }[] = [];
  $('item').each((_, el) => {
    const title = $(el).find('title').text().replace(/\s+-\s+[^-]+$/, '');
    const at = new Date($(el).find('pubDate').text());
    if (!(at.getTime() >= since)) return;
    if (!headlineNames(title, companyName) && !title.toLowerCase().includes(domain.toLowerCase())) return;
    for (const cat of ['layoff', 'leadership', 'compliance', 'expansion'] as const) {
      const subtype = classifyNews(title, cat);
      if (subtype) { out.push({ title, url: $(el).find('link').text(), at, source: $(el).find('source').text(), subtype }); break; }
    }
  });
  return out;
}
