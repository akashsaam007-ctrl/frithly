import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { CRMS, token, type CrmProvider } from '@frithly/core';
import { crmAuthUrl } from '@frithly/engine';
import { requireWorkspace } from '@/lib/auth';

const back = (e: string) => NextResponse.redirect(new URL(`/app/integrations?e=${encodeURIComponent(e)}`, process.env.APP_URL));

/** "Sign in with Salesforce / Zoho" for the CRM sync. */
export async function GET(_req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { ws } = await requireWorkspace();
  const provider = (await params).provider as CrmProvider;
  const info = CRMS[provider];
  if (!info || info.kind !== 'oauth' || (provider !== 'salesforce' && provider !== 'zoho')) return back('Unknown CRM.');
  if (!process.env[info.env!]) return back(`${info.name} isn’t set up on this server yet.`);
  if (ws.crm && ws.crm.provider !== provider) return back('Disconnect your current CRM first. Frithly syncs to one CRM at a time.');
  const state = token(16);
  (await cookies()).set('fr_crm', JSON.stringify({ state, provider }), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 600, path: '/' });
  return NextResponse.redirect(crmAuthUrl(provider, state, `${process.env.APP_URL}/api/crm/${provider}/callback`));
}
