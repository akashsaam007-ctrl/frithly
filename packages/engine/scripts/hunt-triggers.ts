/**
 * Signal-first discovery: run market-wide news searches for a client's Tier 1 triggers
 * (not scoped to one company) and save every fresh headline for triage.
 * Usage: tsx src/cli/hunt-triggers.ts <triggers.json> <out.json> [days]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import * as cheerio from 'cheerio';
import { get } from '../src/http';
import { NOT_NEWS } from '@frithly/core/scoring';

type Trigger = { id: string; icp: string; signal: string; tier: number; q: string };
const [, , inFile, outFile, daysArg] = process.argv;
const triggers: Trigger[] = JSON.parse(readFileSync(inFile, 'utf8'));
const days = Number(daysArg ?? 120);
const since = Date.now() - days * 86_400_000;

async function search(q: string) {
  const enc = encodeURIComponent(q);
  let r = await get(`https://news.google.com/rss/search?q=${enc}+when:${days}d&hl=en-US&gl=US&ceid=US:en`, { skipRobots: true });
  if (!r || r.status >= 400 || !r.text.includes('<rss')) r = await get(`https://www.bing.com/news/search?q=${enc}&format=rss`, { skipRobots: true });
  if (!r || !r.text.includes('<rss')) return [];
  const $ = cheerio.load(r.text, { xml: true });
  return $('item').map((_, el) => ({
    title: $(el).find('title').text().replace(/\s+-\s+[^-]+$/, ''),
    url: $(el).find('link').text(),
    at: new Date($(el).find('pubDate').text()),
    source: $(el).find('source').text(),
  })).get().filter((i) => i.at.getTime() >= since && !NOT_NEWS.test(i.title));
}

const out: unknown[] = [];
const seen = new Set<string>();
for (const t of triggers) {
  const items = await search(t.q);
  let kept = 0;
  for (const i of items) {
    const key = i.title.toLowerCase().slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key); kept++;
    out.push({ trigger: t.id, icp: t.icp, signal: t.signal, tier: t.tier, ...i, at: i.at.toISOString().slice(0, 10) });
  }
  console.log(`${t.id.padEnd(22)} ${String(items.length).padStart(3)} found, ${kept} new`);
}
writeFileSync(outFile, JSON.stringify(out, null, 1));
console.log(`saved ${out.length} headlines`);
