/** The CRMs Frithly can push to (one-way), and what the user gives us to connect each. Shared by the web app and the engine. */
export type CrmProvider = 'hubspot' | 'pipedrive' | 'salesforce' | 'zoho' | 'close';

export interface CrmField { key: string; label: string; placeholder?: string; secret?: boolean }
export interface CrmInfo {
  name: string;
  /** token: the user pastes the fields below. oauth: "Sign in with …" (needs our app keys on the server). */
  kind: 'token' | 'oauth';
  fields: CrmField[];
  how: string;
  /** oauth only: the server env var that must be set for the sign-in button to work. */
  env?: string;
}

const token = (label = 'API key'): CrmField => ({ key: 'token', label, placeholder: 'Paste it here', secret: true });

export const CRMS: Record<CrmProvider, CrmInfo> = {
  hubspot: { name: 'HubSpot', kind: 'token', fields: [token('Access token')], how: 'In HubSpot: Settings → Integrations → Private apps → Create a private app. Under Scopes, tick CRM companies, contacts and deals (read and write) and deals schemas (read). Create it, then copy the access token.' },
  pipedrive: { name: 'Pipedrive', kind: 'token', fields: [token('API token')], how: 'In Pipedrive: click your profile picture → Personal preferences → API, then copy your personal API token.' },
  salesforce: { name: 'Salesforce', kind: 'oauth', env: 'SALESFORCE_CLIENT_ID', fields: [], how: 'You’ll sign in to Salesforce and allow Frithly to add accounts, contacts, opportunities and tasks.' },
  zoho: { name: 'Zoho CRM', kind: 'oauth', env: 'ZOHO_CLIENT_ID', fields: [], how: 'You’ll sign in to Zoho and allow Frithly to add accounts, contacts, deals and notes.' },
  close: { name: 'Close', kind: 'token', fields: [token()], how: 'In Close: Settings → Developer → API Keys → New API Key, then copy it.' },
};

/** Fields the user typed, packed into the one encrypted secret we store. A single token stays a plain string. */
export const packCrmSecret = (f: Record<string, string>) => (Object.keys(f).length === 1 && 'token' in f ? f.token : JSON.stringify(f));
export const unpackCrmSecret = (s: string): Record<string, string> => (s.startsWith('{') ? JSON.parse(s) : { token: s });
