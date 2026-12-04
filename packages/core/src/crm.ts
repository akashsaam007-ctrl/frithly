/** The CRMs Frithly can push to (one-way), and what the user gives us to connect each. Shared by the web app and the engine. */
export type CrmProvider =
  | 'hubspot' | 'pipedrive' | 'salesforce' | 'zoho' | 'dynamics'
  | 'freshsales' | 'close' | 'copper' | 'attio' | 'capsule' | 'insightly' | 'keap';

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
  salesforce: { name: 'Salesforce', kind: 'oauth', env: 'SALESFORCE_CLIENT_ID', fields: [], how: 'You’ll sign in to Salesforce and allow Frithly to add accounts, contacts, opportunities and tasks.' },
  hubspot: { name: 'HubSpot', kind: 'token', fields: [token('Access token')], how: 'In HubSpot: Settings → Integrations → Private apps → Create a private app. Under Scopes, tick CRM companies, contacts and deals (read and write) and deals schemas (read). Create it, then copy the access token.' },
  zoho: { name: 'Zoho CRM', kind: 'oauth', env: 'ZOHO_CLIENT_ID', fields: [], how: 'You’ll sign in to Zoho and allow Frithly to add accounts, contacts, deals and notes.' },
  dynamics: { name: 'Microsoft Dynamics 365', kind: 'oauth', env: 'MS_CLIENT_ID', fields: [{ key: 'org', label: 'Your Dynamics address', placeholder: 'yourcompany.crm.dynamics.com' }], how: 'Enter the address you open Dynamics 365 Sales at, then sign in with Microsoft.' },
  pipedrive: { name: 'Pipedrive', kind: 'token', fields: [token('API token')], how: 'In Pipedrive: click your profile picture → Personal preferences → API, then copy your personal API token.' },
  freshsales: { name: 'Freshsales', kind: 'token', fields: [{ key: 'domain', label: 'Your Freshsales address', placeholder: 'yourcompany.myfreshworks.com' }, token()], how: 'In Freshsales: click your profile picture → Settings → API Settings, then copy your API key. The address is the one in your browser’s address bar.' },
  close: { name: 'Close', kind: 'token', fields: [token()], how: 'In Close: Settings → Developer → API Keys → New API Key, then copy it.' },
  copper: { name: 'Copper', kind: 'token', fields: [{ key: 'email', label: 'Your Copper login email', placeholder: 'you@company.com' }, token()], how: 'In Copper: Settings → Integrations → API Keys → Generate API Key, then copy it. Use the email you sign in to Copper with.' },
  attio: { name: 'Attio', kind: 'token', fields: [token('Access token')], how: 'In Attio: Workspace settings → Developers → New access token. Give it read-write access to records and notes, and read access to object configuration, then copy it.' },
  capsule: { name: 'Capsule', kind: 'token', fields: [token('API token')], how: 'In Capsule: My Preferences → API Authentication Tokens → Generate new API token, then copy it.' },
  insightly: { name: 'Insightly', kind: 'token', fields: [{ key: 'url', label: 'API URL', placeholder: 'https://api.na1.insightly.com' }, token()], how: 'In Insightly: click your profile picture → User Settings → API. Copy both the API key and the API URL shown there.' },
  keap: { name: 'Keap', kind: 'token', fields: [token('Personal access token')], how: 'In Keap: Settings → API → Personal Access Tokens → create one, then copy it. Keap needs a person on every deal and note, so companies without a contact are skipped.' },
};

/** Fields the user typed, packed into the one encrypted secret we store. A single token stays a plain string. */
export const packCrmSecret = (f: Record<string, string>) => (Object.keys(f).length === 1 && 'token' in f ? f.token : JSON.stringify(f));
export const unpackCrmSecret = (s: string): Record<string, string> => (s.startsWith('{') ? JSON.parse(s) : { token: s });
