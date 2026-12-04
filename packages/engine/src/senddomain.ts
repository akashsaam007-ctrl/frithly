import { DKIM_SELECTORS, dnsHostFromNs, healthOf, sendingDnsPlan, type DnsHealth } from '@frithly/core';
import { sendingDnsFacts } from './dns';

export type SavedDns = DnsHealth & { items: ReturnType<typeof sendingDnsPlan>; host: { name: string; url: string } | null };

/**
 * Check a mailbox's sending domain. Null when DNS couldn't be read at all (every real domain has nameservers),
 * so a resolver hiccup never looks like "records missing" and never puts sending on hold.
 * Gives up after `timeoutMs` so a slow resolver can't hold up a page.
 */
export async function checkSendingDomain(email: string, timeoutMs = 6000): Promise<SavedDns | null> {
  const domain = email.split('@')[1]?.toLowerCase();
  if (!domain) return null;
  const facts = await Promise.race([sendingDnsFacts(domain, DKIM_SELECTORS), new Promise<null>((r) => setTimeout(() => r(null), timeoutMs))]);
  if (!facts || !facts.ns.length) return null;
  const items = sendingDnsPlan(facts, email);
  return { ...healthOf(items), items, host: dnsHostFromNs(facts.ns) };
}
