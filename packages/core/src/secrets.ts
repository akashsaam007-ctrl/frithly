import { decrypt } from './crypto';

/**
 * Keys and settings the founder sets in admin → Keys instead of server settings. Stored encrypted in the database
 * and applied to process.env in every app, refreshed each minute. A value set here wins over the server's; removing
 * it falls back to the server's again. What must exist before the database can be read stays in server settings:
 * DATABASE_URL, ENCRYPTION_KEY and the admin sign-in.
 */
export type KeyApp = 'web' | 'worker' | 'admin';
export interface KeyDef { name: string; group: string; label: string; secret: boolean; apps: KeyApp[]; hint?: string }

const K = (group: string, name: string, label: string, secret: boolean, apps: KeyApp[], hint?: string): KeyDef => ({ name, group, label, secret, apps, hint });
const ALL: KeyApp[] = ['web', 'worker', 'admin'];
const prices = (['STARTER', 'STARTER_YEARLY', 'PRO', 'PRO_YEARLY', 'SCALE', 'SCALE_YEARLY', 'ADDON_OPPORTUNITIES', 'ADDON_MAILBOX', 'ADDON_SEAT', 'ADDON_LINKEDIN', 'CREDIT_PACK'] as const)
  .map((p) => K('Payments (Paddle)', `PADDLE_PRICE_${p}`, `Price: ${p.toLowerCase().replace(/_/g, ' ')}`, false, ['web'], 'pri_…'));

export const KEY_CATALOG: KeyDef[] = [
  K('Payments (Paddle)', 'PADDLE_ENV', 'Environment', false, ALL, 'sandbox or live'),
  K('Payments (Paddle)', 'PADDLE_API_KEY', 'API key', true, ['web', 'admin'], 'Developer tools → Authentication'),
  K('Payments (Paddle)', 'PADDLE_CLIENT_TOKEN', 'Client-side token', true, ['web'], 'Developer tools → Authentication'),
  K('Payments (Paddle)', 'PADDLE_WEBHOOK_SECRET', 'Webhook secret', true, ['web'], 'Notifications → your destination'),
  ...prices,
  K('Payments (Paddle)', 'PADDLE_DISCOUNT_STARTER_FIRST_MONTH', 'Starter first-month discount', false, ['web'], 'dsc_…'),
  K('Payments (Paddle)', 'PADDLE_DISCOUNT_PRO_FIRST_MONTH', 'Pro first-month discount', false, ['web'], 'dsc_…'),
  K('AI', 'ANTHROPIC_API_KEY', 'Anthropic API key', true, ['web', 'worker'], 'sk-ant-…'),
  K('AI', 'ANTHROPIC_ADMIN_KEY', 'Anthropic admin key (real costs)', true, ['worker'], 'sk-ant-admin…'),
  K('Data providers', 'LEADMAGIC_API_KEY', 'LeadMagic', true, ['worker']),
  K('Data providers', 'PROSPEO_API_KEY', 'Prospeo', true, ['worker']),
  K('Data providers', 'ICYPEAS_API_KEY', 'Icypeas', true, ['worker']),
  K('Data providers', 'THEIRSTACK_API_KEY', 'TheirStack', true, ['worker']),
  K('Data providers', 'GITHUB_TOKEN', 'GitHub token (signal scans)', true, ['worker']),
  K('Data providers', 'SEC_USER_AGENT', 'SEC user agent', false, ['worker'], 'Frithly you@frithly.com'),
  K('System email', 'SYSTEM_SMTP_HOST', 'SMTP host', false, ['web', 'worker'], 'smtp.resend.com'),
  K('System email', 'SYSTEM_SMTP_PORT', 'SMTP port', false, ['web', 'worker'], '465'),
  K('System email', 'SYSTEM_SMTP_SECURE', 'SSL (1 for port 465)', false, ['web', 'worker'], '1'),
  K('System email', 'SYSTEM_SMTP_USER', 'SMTP user', false, ['web', 'worker'], 'resend'),
  K('System email', 'SYSTEM_SMTP_PASS', 'SMTP password / API key', true, ['web', 'worker']),
  K('System email', 'SYSTEM_FROM', 'From', false, ['web', 'worker'], 'Frithly <hello@notify.frithly.com>'),
  K('Sign-in apps', 'GOOGLE_CLIENT_ID', 'Google client ID', false, ['web', 'worker']),
  K('Sign-in apps', 'GOOGLE_CLIENT_SECRET', 'Google client secret', true, ['web', 'worker']),
  K('Sign-in apps', 'MS_CLIENT_ID', 'Microsoft client ID', false, ['web', 'worker']),
  K('Sign-in apps', 'MS_CLIENT_SECRET', 'Microsoft client secret', true, ['web', 'worker']),
  K('Sign-in apps', 'SALESFORCE_CLIENT_ID', 'Salesforce client ID', false, ['web', 'worker']),
  K('Sign-in apps', 'SALESFORCE_CLIENT_SECRET', 'Salesforce client secret', true, ['web', 'worker']),
  K('Sign-in apps', 'ZOHO_CLIENT_ID', 'Zoho client ID', false, ['web', 'worker']),
  K('Sign-in apps', 'ZOHO_CLIENT_SECRET', 'Zoho client secret', true, ['web', 'worker']),
  K('Alerts', 'ALERT_SLACK_WEBHOOK', 'Slack webhook', true, ['worker'], 'https://hooks.slack.com/services/…'),
  K('Alerts', 'ALERT_EMAIL', 'Alert email', false, ['worker']),
  K('Alerts', 'HEARTBEAT_URL', 'Heartbeat URL (healthchecks.io)', true, ['worker']),
];
export const KEY_NAMES = new Set(KEY_CATALOG.map((k) => k.name));

/** Last 4 characters, for showing that a secret is set without showing it. */
export const tail4 = (v: string) => (v.length > 8 ? `…${v.slice(-4)}` : '…');

const originals = new WeakMap<object, Record<string, string | undefined>>();
/** Put the stored keys into process.env; a removed key falls back to the server's own value. Returns how many applied. */
export function applySecrets(rows: { name: string; valueEnc: string }[], env: NodeJS.ProcessEnv = process.env) {
  if (!originals.has(env)) originals.set(env, Object.fromEntries(KEY_CATALOG.map((k) => [k.name, env[k.name]])));
  const original = originals.get(env)!;
  const set = new Map<string, string>();
  for (const r of rows) {
    if (!KEY_NAMES.has(r.name)) continue; // only listed keys: never DATABASE_URL, ENCRYPTION_KEY or the admin sign-in
    try { set.set(r.name, decrypt(r.valueEnc)); } catch { /* unreadable (key rotated?): keep the server's */ }
  }
  for (const k of KEY_CATALOG) {
    const v = set.get(k.name) ?? original[k.name];
    if (v === undefined) delete env[k.name]; else env[k.name] = v;
  }
  return set.size;
}
