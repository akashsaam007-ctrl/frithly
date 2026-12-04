import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { parseBuyer } from '@frithly/core';
import { requireUser } from '@/lib/auth';
import { Onboarding } from './view';

export default async function Page() {
  const { user, ws } = await requireUser();
  if (ws?.onboardedAt) redirect('/app');
  const p = ws?.profile, s = ws?.sending;
  // A buyer typed on the landing page fills the picks the user hasn't made yet.
  const buyer = (await cookies()).get('frithly_buyer')?.value ?? '';
  const b = parseBuyer(buyer);
  return <Onboarding microsoft={!!process.env.MS_CLIENT_ID} buyer={buyer} initial={{
    site: ws?.website ?? user.email.split('@')[1] ?? '', name: user.name ?? '', company: ws?.name ?? '', sells: p?.offer ?? '', proof: p?.proofPoint ?? '',
    industries: p?.industries?.length ? p.industries : b.industries, sizes: p?.sizes?.length ? p.sizes : b.sizes, countries: p?.countries?.length ? p.countries : b.countries, titles: p?.titles.join(', ') ?? '', roles: p?.hiringRoles.join(', ') || b.roles,
    watch: ['LEADERSHIP', 'HIRING_PAIN', 'COMPETITOR_PAIN', 'TECH_SHIFT', 'UPMARKET_PREP', 'EXPANSION'], competitors: p?.competitors?.join(', ') ?? '', companies: '',
    address: s?.postalAddress ?? '', optout: s?.optOutLine ?? 'Not relevant? Just reply “no” and I won’t email you again.', tz: s?.tz ?? '',
  }} />;
}
