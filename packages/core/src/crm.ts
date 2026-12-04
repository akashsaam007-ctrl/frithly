/** The CRMs Frithly can push to (one-way), and what the user gives us to connect each. Shared by the web app and the engine. */
export type CrmProvider = 'hubspot' | 'pipedrive' | 'salesforce' | 'zoho' | 'close';

export interface CrmField { key: string; label: string; placeholder?: string; secret?: boolean }
export interface CrmInfo {
  name: string;
  /** token: the user pastes the fields below. oauth: "Sign in with …" (needs our app keys on the server). */
  kind: 'token' | 'oauth';
  fields: CrmField[];
  /** Short numbered steps shown above the form. */
  steps: string[];
  /** oauth only: the server env var that must be set for the sign-in button to work. */
  env?: string;
}

const token = (label = 'API key'): CrmField => ({ key: 'token', label, placeholder: 'Paste it here', secret: true });

export const CRMS: Record<CrmProvider, CrmInfo> = {
  hubspot: { name: 'HubSpot', kind: 'token', fields: [token('Access token')], steps: ['In HubSpot, click the settings gear → Integrations → Private Apps → Create a private app, and name it “Frithly”.', 'Open the Scopes tab and tick crm.objects.companies, crm.objects.contacts and crm.objects.deals (read and write), plus crm.schemas.deals.read.', 'Click Create app, then copy the access token and paste it below.'] },
  pipedrive: { name: 'Pipedrive', kind: 'token', fields: [token('API token')], steps: ['In Pipedrive, click your profile picture (top right) → Personal preferences.', 'Open the API tab.', 'Copy your personal API token and paste it below.'] },
  salesforce: { name: 'Salesforce', kind: 'oauth', env: 'SALESFORCE_CLIENT_ID', fields: [], steps: ['Click Sign in with Salesforce.', 'Sign in with a Salesforce user that can create accounts, contacts and opportunities.', 'Click Allow. You’ll come back here connected.'] },
  zoho: { name: 'Zoho CRM', kind: 'oauth', env: 'ZOHO_CLIENT_ID', fields: [], steps: ['Click Sign in with Zoho CRM.', 'Sign in with your Zoho CRM user.', 'Click Accept. You’ll come back here connected.'] },
  close: { name: 'Close', kind: 'token', fields: [token()], steps: ['In Close, open Settings → Developer → API Keys.', 'Click + New API Key and name it “Frithly”.', 'Copy the key and paste it below.'] },
};

/** Fields the user typed, packed into the one encrypted secret we store. A single token stays a plain string. */
export const packCrmSecret = (f: Record<string, string>) => (Object.keys(f).length === 1 && 'token' in f ? f.token : JSON.stringify(f));
export const unpackCrmSecret = (s: string): Record<string, string> => (s.startsWith('{') ? JSON.parse(s) : { token: s });
