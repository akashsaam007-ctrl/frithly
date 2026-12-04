export const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
export const usd2 = (n: number) => `$${n.toFixed(2)}`;
export const pct = (n: number) => `${Math.round(n * 100)}%`;
export const day = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export function ago(d: Date | string | null | undefined) {
  if (!d) return 'never';
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
}
/** Plain names for the worker's queues. */
export const QUEUE: Record<string, string> = {
  'scan-tick': 'Signal scans (every 20 min)', 'scan-company': 'Scan one company', 'release-tick': 'Daily list release', 'enrich-opportunity': 'Find person + write email',
  'send-tick': 'Sending (every minute)', 'poll-tick': 'Replies & bounces (every 5 min)', 'find-email': 'Find email (on request)', 'find-phone': 'Find phone (on request)',
  'lookup-company': 'Company lookup (on request)', 'discover-tick': 'Nightly discovery', 'discover-workspace': 'Discovery per workspace', 'fit-check': 'ICP fit check',
  'learn-tick': 'Nightly re-tuning', 'learn-workspace': 'Re-tune one workspace', 'crm-tick': 'CRM sync', 'integrations-tick': 'Slack, Zapier, calendars', 'pool-tick': 'SEC Form D pool feed', 'calendar-sync': 'Calendar push sync',
};
export const PLAN_NAME: Record<string, string> = { trial: 'Trial', starter: 'Starter', pro: 'Pro', agency: 'Scale', expired: 'Expired' };
