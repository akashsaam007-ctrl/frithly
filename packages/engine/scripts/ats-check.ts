/** Live check: find each company's job board and count its open roles. Usage: tsx scripts/ats-check.ts domain[:Name] ... */
import { detectAts, fetchJobs } from '../src/scanners/ats';
for (const arg of process.argv.slice(2)) {
  const [domain, name] = arg.split(':');
  const t = Date.now();
  const ref = await detectAts(domain, name);
  const jobs = ref ? await fetchJobs(ref).catch((e) => { console.log(`   unreadable: ${e.message}`); return []; }) : [];
  const dated = jobs.filter((j) => j.postedAt).length;
  console.log(`${domain.padEnd(28)} ${ref ? `${ref.provider}:${ref.slug}`.slice(0, 60).padEnd(62) : '-'.padEnd(62)} jobs=${String(jobs.length).padStart(3)} dated=${dated} ${((Date.now() - t) / 1000).toFixed(0)}s  ${jobs.slice(0, 2).map((j) => j.title).join(' | ').slice(0, 70)}`);
}
