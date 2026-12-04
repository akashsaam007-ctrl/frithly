import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { CRMS, safeEqual } from '@frithly/core';
import { crmClient, crmExchangeCode } from '@frithly/engine';
import { requireWorkspace } from '@/lib/auth';
import { saveCrm } from '@/lib/crm';

const back = (q: string) => NextResponse.redirect(new URL(`/app/integrations?${q}`, process.env.APP_URL));

export async function GET(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { ws } = await requireWorkspace();
  const url = new URL(req.url);
  const jar = await cookies();
  let saved: { state?: string; provider?: string; org?: string } = {};
  try { saved = JSON.parse(jar.get('fr_crm')?.value ?? '{}'); } catch { /* treated as expired below */ }
  jar.delete('fr_crm');
  const provider = (await params).provider;
  const code = url.searchParams.get('code');
  if (!code || !saved.state || saved.provider !== provider || !safeEqual(saved.state, url.searchParams.get('state') ?? '')) return back('e=Sign-in+was+cancelled+or+expired.+Try+again.');
  if (provider !== 'salesforce' && provider !== 'zoho' && provider !== 'dynamics') return back('e=Unknown+CRM.');
  try {
    const secret = JSON.stringify(await crmExchangeCode(provider, code, `${process.env.APP_URL}/api/crm/${provider}/callback`, { org: saved.org, accountsServer: url.searchParams.get('accounts-server') }));
    let current = secret;
    const account = await crmClient(provider, secret, async (s) => { current = s; }).verify();
    await saveCrm(ws, provider, current, account);
    return back(`flash=${encodeURIComponent(`Connected to ${account}. Companies that reply start appearing there within a few minutes.`)}`);
  } catch (e) {
    console.error('crm sign-in', provider, (e as Error).message);
    return back(`e=${encodeURIComponent(`${CRMS[provider].name} didn’t let Frithly in. Check your account has API access, then try again.`)}`);
  }
}
