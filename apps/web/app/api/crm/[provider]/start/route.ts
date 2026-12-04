import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { CRMS, token, type CrmProvider } from '@frithly/core';
import { crmAuthUrl, dynamicsOrg } from '@frithly/engine';
import { requireWorkspace } from '@/lib/auth';

const back = (e: string) => NextResponse.redirect(new URL(`/app/integrations?e=${encodeURIComponent(e)}`, process.env.APP_URL));

/** "Sign in with Salesforce / Zoho / Microsoft" for the CRM sync. */
export async function GET(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { ws } = await requireWorkspace();
  const provider = (await params).provider as CrmProvider;
  const info = CRMS[provider];
  if (!info || info.kind !== 'oauth' || (provider !== 'salesforce' && provider !== 'zoho' && provider !== 'dynamics')) return back('Unknown CRM.');
  if (!process.env[info.env!]) return back(`${info.name} isn’t set up on this server yet.`);
  if (ws.crm && ws.crm.provider !== provider) return back('Disconnect your current CRM first. Frithly syncs to one CRM at a time.');
  let org = '';
  if (provider === 'dynamics') {
    org = dynamicsOrg(new URL(req.url).searchParams.get('org') ?? '') ?? '';
    if (!org) return back('Use your Dynamics address, like yourcompany.crm.dynamics.com.');
  }
  const state = token(16);
  (await cookies()).set('fr_crm', JSON.stringify({ state, provider, org }), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 600, path: '/' });
  return NextResponse.redirect(crmAuthUrl(provider, state, `${process.env.APP_URL}/api/crm/${provider}/callback`, org));
}
