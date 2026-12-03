/** Live check: read full posts for back-office roles and show which job-post signals fire. Usage: tsx scripts/detail-check.ts provider:slug ... */
import { fetchJobs, jobDetail, type AtsRef } from '../src/scanners/ats';
import { isBackOffice, jobSignals, stackMentions } from '@frithly/core/scoring';
for (const arg of process.argv.slice(2)) {
  const i = arg.indexOf(':'); const ref = { provider: arg.slice(0, i), slug: arg.slice(i + 1) } as AtsRef;
  const jobs = await fetchJobs(ref);
  const pick = jobs.filter((j) => isBackOffice(j.title)).slice(0, 5);
  let read = 0; const fired: string[] = []; const tools = new Set<string>();
  for (const j of pick) {
    if (!j.text) { const d = await jobDetail(ref, j); if (d) { j.text = d.text; j.postedAt ??= d.postedAt; read++; } }
    stackMentions(`${j.title}. ${j.text ?? ''}`).forEach((t) => tools.add(t));
    for (const s of jobSignals({ id: j.id, title: j.title, text: j.text, firstSeen: new Date(), postedAt: j.postedAt ?? undefined }, { competitors: [], roles: [] }))
      if (s.subtype !== 'ROLE_MATCH') fired.push(`${s.subtype}: ${j.title} — ${s.evidence.slice(0, 90)}`);
  }
  console.log(`\n${arg}  jobs=${jobs.length} back-office=${pick.length} details-read=${read} textlen=${pick.map((j) => j.text?.length ?? 0).join('/')}`);
  console.log('  tools:', [...tools].join(', ') || '-');
  fired.slice(0, 4).forEach((f) => console.log('  ' + f));
}
