/**
 * Which email provider a domain uses, read from its MX records, with the servers to use and short steps
 * for getting the password. Lets the user type only their email and password.
 */
export interface MailHost {
  key: string;
  name: string;
  /** Google and Microsoft: a sign-in button is the better way (Microsoft: the only lasting one). */
  signIn?: 'google' | 'microsoft';
  smtpHost: string; smtpPort: number; imapHost: string; imapPort: number;
  /** What the password field should be called for this provider. */
  passwordLabel: string;
  steps: string[];
  /** Spaces in Google's 16-letter app passwords are display only. */
  stripSpaces?: boolean;
}

const host = (key: string, name: string, smtp: string, imap: string, passwordLabel: string, steps: string[], extra: Partial<MailHost> = {}): MailHost =>
  ({ key, name, smtpHost: smtp, smtpPort: 465, imapHost: imap, imapPort: 993, passwordLabel, steps, ...extra });

export const GOOGLE_APP_PASSWORD_STEPS = [
  'Open myaccount.google.com/security and turn on 2-Step Verification (Google requires it for app passwords).',
  'Open myaccount.google.com/apppasswords.',
  'Type “Frithly” as the name and click Create.',
  'Copy the 16-letter password Google shows and paste it below. Your normal Google password won’t work here.',
];

/** Zoho runs separate data centres; the MX tells us which one (mx.zoho.eu → smtp.zoho.eu). */
const zoho = (tld: string) => host('zoho', 'Zoho Mail', `smtp.zoho.${tld}`, `imap.zoho.${tld}`, 'Zoho password', [
  'In Zoho Mail: Settings → Mail Accounts → IMAP, and turn on IMAP Access.',
  'If you use two-factor sign-in: open accounts.zoho.com → Security → App Passwords, generate one named “Frithly” and use it below.',
  'Otherwise use your normal Zoho Mail password.',
]);

export function mailHostFromMx(mx: string[]): MailHost | null {
  const all = mx.map((m) => m.toLowerCase().replace(/\.$/, ''));
  const has = (re: RegExp) => all.some((m) => re.test(m));
  if (has(/(^|\.)(google|googlemail)\.com$/)) return host('google', 'Google Workspace', 'smtp.gmail.com', 'imap.gmail.com', 'App password', GOOGLE_APP_PASSWORD_STEPS, { signIn: 'google', stripSpaces: true });
  if (has(/\.protection\.outlook\.com$|\.outlook\.com$/)) return host('microsoft', 'Microsoft 365', 'smtp.office365.com', 'outlook.office365.com', 'Password', ['Use “Continue with Microsoft” above. Microsoft is switching off password sign-in for apps, so a password would stop working.'], { signIn: 'microsoft', smtpPort: 587 });
  const z = all.map((m) => m.match(/(?:^|\.)zoho\.([a-z.]+)$/)?.[1]).find(Boolean);
  if (z) return zoho(z);
  if (has(/\.secureserver\.net$/)) return host('godaddy', 'GoDaddy Email', 'smtpout.secureserver.net', 'imap.secureserver.net', 'Email password', ['Use the password you sign in to GoDaddy webmail with.', 'If it’s refused: GoDaddy → Email & Office Dashboard → your address → turn on SMTP Authentication.']);
  if (has(/\.hostinger\.(com|in)$/)) return host('hostinger', 'Hostinger Email', 'smtp.hostinger.com', 'imap.hostinger.com', 'Email password', ['Use your mailbox password. You can reset it in hPanel → Emails → Email Accounts.']);
  if (has(/\.privateemail\.com$/)) return host('namecheap', 'Namecheap Private Email', 'mail.privateemail.com', 'mail.privateemail.com', 'Email password', ['Use your mailbox password. You can reset it in Namecheap → Private Email → Manage.']);
  if (has(/\.messagingengine\.com$/)) return host('fastmail', 'Fastmail', 'smtp.fastmail.com', 'imap.fastmail.com', 'App password', ['In Fastmail: Settings → Privacy & Security → Manage app passwords → New app password.', 'Choose access “IMAP and SMTP”, name it “Frithly” and paste it below.']);
  return null;
}

/** Steps for a mail host we don't recognise. */
export const CUSTOM_MAIL_STEPS = [
  'Ask whoever runs your email (your web host or IT) for the SMTP and IMAP server names. They’re often mail.yourdomain.com.',
  'Use the password you sign in to webmail with. If two-step sign-in is on, create an app password there instead.',
];
