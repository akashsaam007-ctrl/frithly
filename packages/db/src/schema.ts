import { sql } from 'drizzle-orm';
import {
  boolean, date, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid,
} from 'drizzle-orm/pg-core';

const id = () => uuid('id').primaryKey().defaultRandom();
const created = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const planEnum = pgEnum('plan', ['trial', 'starter', 'pro', 'agency', 'expired']);
export const emailStatusEnum = pgEnum('email_status', ['valid', 'catch_all', 'invalid', 'unknown', 'none']);
export const oppStatusEnum = pgEnum('opp_status', ['new', 'saved', 'skipped', 'nofit', 'approved', 'sequencing', 'replied', 'meeting', 'won', 'lost']);
export const enrollStatusEnum = pgEnum('enroll_status', ['waiting_mailbox', 'active', 'paused', 'stopped', 'done']);
export const mailboxProviderEnum = pgEnum('mailbox_provider', ['smtp', 'microsoft', 'google']);

/* ---------- Auth ---------- */
export const users = pgTable('users', {
  id: id(),
  email: text('email').notNull().unique(),
  name: text('name'),
  /** Last time they used the app (updated at most every 10 minutes). */
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  createdAt: created(),
});

export const otpCodes = pgTable('otp_codes', {
  id: id(),
  email: text('email').notNull(),
  codeHash: text('code_hash').notNull(),
  attempts: integer('attempts').notNull().default(0),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: created(),
}, (t) => [index('otp_email_idx').on(t.email)]);

export const sessions = pgTable('sessions', {
  /** sha256 of the cookie token */
  id: text('id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  /** Set when the founder opened this session from the admin app ("View as user"). */
  impersonatedBy: text('impersonated_by'),
  /** Impersonation starts read-only: the customer app refuses changes until the founder unlocks them. */
  readOnly: boolean('read_only').notNull().default(false),
  createdAt: created(),
});

/* ---------- Workspace ---------- */
export interface Profile {
  offer: string;
  proofPoint: string;
  industries: string[];
  sizes: string[];
  countries: string[];
  keywords: string[];
  titles: string[];
  hiringRoles: string[];
  /** Competitor product names to look for in job posts. */
  competitors?: string[];
  /** Trigger searches for this ICP (AI-proposed, user can switch each off). Used to find new companies. */
  triggers?: IcpTrigger[];
  triggersAt?: string;
  /** Promotion gate overrides; defaults are 60 points across 2 categories. */
  gate?: { minScore?: number; minCategories?: number; strongSingle?: number; allowCombos?: boolean; allowSingle?: boolean };
}
export interface IcpTrigger { id: string; label: string; query: string; enabled: boolean }
export interface Sending {
  signature: string;
  postalAddress: string;
  optOutLine: string;
  tz: string;
  days: number[];
  startHour: number;
  endHour: number;
}

export const workspaces = pgTable('workspaces', {
  id: id(),
  name: text('name').notNull(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  plan: planEnum('plan').notNull().default('trial'),
  trialEndsAt: timestamp('trial_ends_at', { withTimezone: true }),
  periodEndsAt: timestamp('period_ends_at', { withTimezone: true }),
  billingCustomerId: text('billing_customer_id'),
  billingSubscriptionId: text('billing_subscription_id'),
  addons: jsonb('addons').$type<Record<string, number>>().notNull().default({}),
  profile: jsonb('profile').$type<Profile>(),
  sending: jsonb('sending').$type<Sending>(),
  onboardedAt: timestamp('onboarded_at', { withTimezone: true }),
  prefs: jsonb('prefs').$type<Prefs>().notNull().default({}),
  website: text('website'),
  /** Slack, Zapier, Calendly and Google Calendar. Secrets are encrypted. */
  integrations: jsonb('integrations').$type<WorkspaceIntegrations>(),
  /** Connected CRM (one per workspace). The token is encrypted; sync is one-way, Frithly → CRM. */
  crm: jsonb('crm').$type<WorkspaceCrm>(),
  /** The customer's own logo and country, read from their website at signup. Shown in their workspace, never in emails. */
  brand: jsonb('brand').$type<WorkspaceBrand>(),
  /** Set by the founder: the workspace stops (plan held at expired) and its users see a notice. plan: what to restore. */
  suspended: jsonb('suspended').$type<{ at: string; reason: string; by: string; plan: string } | null>(),
  /** Add-ons granted for free from the admin app. Already counted inside addons; kept so a Paddle sync adds them back. */
  bonus: jsonb('bonus').$type<Record<string, number>>().notNull().default({}),
  createdAt: created(),
});

/** provider: a CrmProvider from @frithly/core. */
export interface Hook { enc: string; addedAt: string; lastError?: string | null }
export interface WorkspaceIntegrations {
  slack?: Hook;
  zapier?: Hook;
  /** enc: personal access token; user: the Calendly user URI. */
  calendly?: Hook & { user: string; account: string };
  /** enc: refresh token. write: allowed to create events (invites). watch: the push channel, renewed before it expires. */
  google?: Hook & { account: string; checkedAt?: string; write?: boolean; watch?: { id: string; resourceId: string; expires: string } };
  /** Cal.com. enc: API key. hook: our webhook's id; hookSecret: enc secret it signs with. */
  calcom?: Hook & { account: string; checkedAt?: string; hook?: string; hookSecret?: string };
  /** Outlook calendar. enc: refresh token (Microsoft rotates it). sub: the Graph change subscription. */
  microsoft?: Hook & { account: string; checkedAt?: string; sub?: { id: string; expires: string } };
  /** Pasted into replies with one click (Calendly or any booking page). */
  bookingLink?: string;
}

export interface WorkspaceCrm { provider: string; tokenEnc: string; account: string; connectedAt: string; lastSyncAt?: string; lastError?: string | null; paused?: boolean }

export interface WorkspaceBrand { logo?: string; logoUrl?: string; country?: string }

export interface Prefs {
  /** 'every' = approve each follow-up too; 'first' = follow-ups send on their own */
  approval?: 'every' | 'first' | 'auto';
  /** Signal subtypes switched off by the user */
  unwatched?: string[];
  notesClearedAt?: string;
  /** Learned from the user's actions: weight multipliers per signal subtype, and what "Not a fit" taught. */
  tuning?: { subtypes?: Record<string, number>; avoid?: string[]; updatedAt?: string; tunedAt?: string };
  /** Signal subtypes the user boosted from Analytics (×1.3 on top of learned weights). */
  boosted?: string[];
  /** Companies the engine may add to the watch list per day (fit checks). */
  discoveryPerDay?: number;
}

export const members = pgTable('members', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: text('role').notNull().default('owner'),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })]);

/* ---------- Companies, signals, contacts ---------- */
export const companies = pgTable('companies', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  domain: text('domain').notNull(),
  name: text('name').notNull(),
  industry: text('industry'),
  size: text('size'),
  country: text('country'),
  source: text('source').notNull().default('import'),
  /** e.g. { provider: 'greenhouse', slug: 'acme' } */
  ats: jsonb('ats').$type<{ provider: string; slug: string } | null>(),
  githubOrg: text('github_org'),
  icpTier: text('icp_tier'),
  /** No new outreach to this company until this date. */
  cooldownUntil: timestamp('cooldown_until', { withTimezone: true }),
  isAgency: boolean('is_agency').notNull().default(false),
  siteHash: text('site_hash'),
  tech: jsonb('tech').$type<string[]>().notNull().default([]),
  /** ICP fit for this workspace: yes | maybe | no (no = never scanned). null = not checked (own imports). */
  fit: text('fit'),
  fitReasons: text('fit_reasons'),
  fitCheckedAt: timestamp('fit_checked_at', { withTimezone: true }),
  /** How often it's watched: hot (daily), warm (weekly), cold (monthly). */
  tier: text('tier').notNull().default('warm'),
  /** Headline, list or lookalike that brought it in. */
  discoveredVia: text('discovered_via'),
  lastScannedAt: timestamp('last_scanned_at', { withTimezone: true }),
  createdAt: created(),
}, (t) => [uniqueIndex('company_ws_domain').on(t.workspaceId, t.domain)]);

export const signals = pgTable('signals', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  label: text('label').notNull(),
  detail: text('detail'),
  url: text('url'),
  fingerprint: text('fingerprint').notNull(),
  category: text('category'),
  subtype: text('subtype'),
  /** Exact quote from the job post, DNS record, certificate or headline. */
  evidence: text('evidence'),
  /** When it actually happened (publication date), which drives time decay. */
  eventDate: timestamp('event_date', { withTimezone: true }),
  baseWeight: integer('base_weight'),
  /** null = waiting for triage, true = confirmed, false = rejected as a false positive */
  verified: boolean('verified'),
  meta: jsonb('meta').$type<Record<string, string>>(),
  seenAt: timestamp('seen_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('signal_fp').on(t.workspaceId, t.fingerprint), index('signal_company').on(t.companyId)]);

export const contacts = pgTable('contacts', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  role: text('role'),
  email: text('email'),
  emailStatus: emailStatusEnum('email_status').notNull().default('none'),
  /** How sure we are the address is this person's: high sends, medium needs the user to confirm, low never sends. */
  emailConfidence: text('email_confidence').$type<'high' | 'medium' | 'low'>(),
  linkedinUrl: text('linkedin_url'),
  phone: text('phone'),
  /** Set when a phone lookup ran (found or not), so it isn't run or charged twice. */
  phoneCheckedAt: timestamp('phone_checked_at', { withTimezone: true }),
  phoneSource: text('phone_source'),
  source: text('source'),
  createdAt: created(),
}, (t) => [index('contact_company').on(t.companyId)]);

/** Shared across workspaces: facts about a company, fetched once and reused by everyone. */
export const orgs = pgTable('orgs', {
  domain: text('domain').primaryKey(),
  name: text('name'),
  summary: text('summary'),
  industry: text('industry'),
  model: text('model'),
  size: text('size'),
  country: text('country'),
  tech: jsonb('tech').$type<string[]>().notNull().default([]),
  ats: jsonb('ats').$type<{ provider: string; slug: string } | null>(),
  /** Redirect target, when this domain is an alias of another. */
  canonical: text('canonical'),
  siteOk: boolean('site_ok'),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  /* The shared pool: every company any workspace watches, plus new ones from daily feeds. */
  /** Where it entered the pool: scan | sec_form_d | news. */
  source: text('source'),
  /** Latest known raise (SEC Form D filing date and amount in USD). */
  fundedAt: timestamp('funded_at', { withTimezone: true }),
  fundingAmount: integer('funding_amount'),
  fundingUrl: text('funding_url'),
  /** Last time a scan or a feed saw it alive. */
  lastSeen: timestamp('last_seen', { withTimezone: true }),
  status: text('status').$type<'active' | 'retired'>().notNull().default('active'),
  retiredReason: text('retired_reason'),
  isAgency: boolean('is_agency').notNull().default(false),
  /** Site fetches failed in a row; 3 retires it. */
  failCount: integer('fail_count').notNull().default(0),
}, (t) => [index('orgs_pool').on(t.status, t.fundedAt)]);

/** Shared fetch results (job board, site, DNS, certificates, GitHub, news, AI triage): fetched once per TTL, reused by every workspace. */
export const fetchCache = pgTable('fetch_cache', {
  key: text('key').primaryKey(),
  payload: jsonb('payload').notNull(),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Companies a workspace never wants added: customers, open deals, competitors, do-not-contact. */
export const exclusions = pgTable('exclusions', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  domain: text('domain').notNull(),
  reason: text('reason').notNull().default('excluded'),
  createdAt: created(),
}, (t) => [uniqueIndex('excl_ws_domain').on(t.workspaceId, t.domain)]);

/** Delta memory: one row each time a source's content changes for a company. Unchanged = skipped, no AI spent. */
export const snapshots = pgTable('snapshots', {
  id: id(),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  source: text('source').notNull(), // ats | ats_count | dns | ssl | github | news | site
  hash: text('hash').notNull(),
  payload: jsonb('payload').$type<unknown>().notNull(),
  capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('snap_company_source').on(t.companyId, t.source, t.capturedAt)]);

/** Every job post we've seen, so we know how long roles stay open and when they're reposted. */
export const jobPostings = pgTable('job_postings', {
  id: id(),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  extId: text('ext_id').notNull(),
  title: text('title').notNull(),
  location: text('location'),
  url: text('url'),
  textHash: text('text_hash'),
  postedAt: timestamp('posted_at', { withTimezone: true }),
  firstSeen: timestamp('first_seen', { withTimezone: true }).notNull().defaultNow(),
  lastSeen: timestamp('last_seen', { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
}, (t) => [uniqueIndex('job_company_ext').on(t.companyId, t.extId)]);

/** Landing-page searches: cached per described buyer for a day, carried into the workspace at sign-up. */
export const previews = pgTable('previews', {
  id: id(),
  /** The parsed buyer (industries, sizes, countries, roles), so the same description reuses one search. */
  key: text('key').notNull(),
  buyer: text('buyer').notNull(),
  /** why: the plain-words note for the visitor's own product (top result only). */
  results: jsonb('results').$type<{ name: string; domain: string; signal: string; title: string; url: string; source: string; at: string; why?: string }[]>().notNull(),
  /** Hashed visitor IP, only to limit fresh searches per visitor. */
  ipHash: text('ip_hash'),
  createdAt: created(),
}, (t) => [index('preview_key').on(t.key, t.createdAt)]);

/** What the integrations job already did, so nothing posts twice. key: "opp:<id>:<status>" or "cal:<event id>". */
export const eventLog = pgTable('event_log', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  at: created(),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.key] })]);

/** Which CRM record a Frithly record became, so a sync never creates it twice. state: the deal stage last pushed. */
export const crmLinks = pgTable('crm_links', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull().$type<'company' | 'person' | 'deal' | 'message'>(),
  localId: uuid('local_id').notNull(),
  remoteId: text('remote_id').notNull(),
  state: text('state'),
  createdAt: created(),
}, (t) => [uniqueIndex('crm_links_local').on(t.workspaceId, t.kind, t.localId)]);

/** How each email source performs once we send: addresses found, emails sent, bounces. Slow sources move down the order. */
export const finderStats = pgTable('finder_stats', {
  source: text('source').primaryKey(),
  found: integer('found').notNull().default(0),
  sent: integer('sent').notNull().default(0),
  bounced: integer('bounced').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Global cache of what we learned about a domain's mail server. */
export const domainMail = pgTable('domain_mail', {
  domain: text('domain').primaryKey(),
  mx: text('mx'),
  catchAll: boolean('catch_all'),
  pattern: text('pattern'),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
});

/* ---------- Opportunities and outreach ---------- */
export const opportunities = pgTable('opportunities', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
  signalId: uuid('signal_id').references(() => signals.id, { onDelete: 'set null' }),
  score: integer('score').notNull().default(0),
  status: oppStatusEnum('status').notNull().default('new'),
  releasedOn: date('released_on'),
  activeSignals: integer('active_signals').notNull().default(0),
  combo: text('combo'),
  /** combo | single | stack: which route got it onto the list */
  promotedBy: text('promoted_by'),
  persona: text('persona'),
  hypothesis: text('hypothesis'),
  angle: text('angle'),
  /** Plain-words note to the user: what happened, what it usually causes, where their product helps. */
  whyNow: text('why_now'),
  evaluatedAt: timestamp('evaluated_at', { withTimezone: true }),
  /** When the user last acted on it (approve, skip), for the activity log. */
  actedAt: timestamp('acted_at', { withTimezone: true }),
  createdAt: created(),
}, (t) => [index('opp_ws_status').on(t.workspaceId, t.status), uniqueIndex('opp_ws_company').on(t.workspaceId, t.companyId)]);

export const drafts = pgTable('drafts', {
  id: id(),
  opportunityId: uuid('opportunity_id').notNull().references(() => opportunities.id, { onDelete: 'cascade' }),
  stepIndex: integer('step_index').notNull().default(0),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  /** Follow-up written around something new found at the company since the last email. */
  fresh: boolean('fresh').notNull().default(false),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  createdAt: created(),
}, (t) => [uniqueIndex('draft_opp_step').on(t.opportunityId, t.stepIndex)]);

export const sequences = pgTable('sequences', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  steps: jsonb('steps').$type<{ channel: string; day: number; brief: string; sameThread?: boolean; kind?: 'first' | 'nudge' | 'angle' | 'close' }[]>().notNull(),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: created(),
});

export const mailboxes = pgTable('mailboxes', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  fromName: text('from_name'),
  provider: mailboxProviderEnum('provider').notNull(),
  /** host/port/secure/user for SMTP and IMAP; tenant info for Microsoft */
  config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
  /** encrypted password or OAuth refresh token */
  secretEnc: text('secret_enc').notNull(),
  warmupStartedAt: timestamp('warmup_started_at', { withTimezone: true }).notNull().defaultNow(),
  capMax: integer('cap_max').notNull().default(40),
  /** Last SPF / DKIM / DMARC check of the sending domain; null until checked. */
  dns: jsonb('dns').$type<{ spf: boolean; dkim: boolean; dmarc: boolean; at: string; items?: { key: 'spf' | 'dkim' | 'dmarc'; label: string; ok: boolean; problem: string | null; fix: { type: 'TXT' | 'CNAME'; host: string; value: string | null }[]; steps: string[] }[]; host?: { name: string; url: string } | null } | null>(),
  sentDay: date('sent_day'),
  sentToday: integer('sent_today').notNull().default(0),
  nextSendAt: timestamp('next_send_at', { withTimezone: true }),
  status: text('status').notNull().default('active'),
  lastError: text('last_error'),
  imapCursor: integer('imap_cursor'),
  lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
  createdAt: created(),
}, (t) => [uniqueIndex('mailbox_ws_email').on(t.workspaceId, t.email)]);

export const enrollments = pgTable('enrollments', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  opportunityId: uuid('opportunity_id').notNull().references(() => opportunities.id, { onDelete: 'cascade' }),
  sequenceId: uuid('sequence_id').notNull().references(() => sequences.id),
  mailboxId: uuid('mailbox_id').references(() => mailboxes.id, { onDelete: 'set null' }),
  stepIndex: integer('step_index').notNull().default(0),
  nextRunAt: timestamp('next_run_at', { withTimezone: true }),
  status: enrollStatusEnum('status').notNull().default('active'),
  stoppedReason: text('stopped_reason'),
  threadMessageId: text('thread_message_id'),
  unsubToken: text('unsub_token').notNull().unique(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  createdAt: created(),
}, (t) => [index('enroll_due').on(t.status, t.nextRunAt), uniqueIndex('enroll_opp').on(t.opportunityId)]);

export const messages = pgTable('messages', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  enrollmentId: uuid('enrollment_id').references(() => enrollments.id, { onDelete: 'set null' }),
  mailboxId: uuid('mailbox_id').references(() => mailboxes.id, { onDelete: 'set null' }),
  direction: text('direction').notNull(), // 'out' | 'in'
  messageId: text('message_id'),
  /** Provider's own id (Microsoft Graph message id), used to reply in-thread. */
  providerId: text('provider_id'),
  inReplyTo: text('in_reply_to'),
  fromAddr: text('from_addr').notNull(),
  toAddr: text('to_addr').notNull(),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  classification: text('classification'),
  /** Outgoing follow-up written around something new at the company (analytics: fresh-news lift). */
  fresh: boolean('fresh'),
  readAt: timestamp('read_at', { withTimezone: true }),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('msg_ws_dir').on(t.workspaceId, t.direction, t.at), uniqueIndex('msg_mid').on(t.workspaceId, t.messageId)]);

/** Meetings with prospects only (matched on a calendar, or sent from Frithly). Nothing else from the calendar is stored. */
export const meetings = pgTable('meetings', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  opportunityId: uuid('opportunity_id').notNull().references(() => opportunities.id, { onDelete: 'cascade' }),
  /** google | microsoft | calendly | frithly (an invite sent from the inbox) */
  provider: text('provider').notNull(),
  extId: text('ext_id').notNull(),
  title: text('title').notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  joinUrl: text('join_url'),
  attendee: text('attendee'),
  /** Set after the call: held | no_show | rescheduled | won | lost */
  outcome: text('outcome'),
  createdAt: created(),
}, (t) => [uniqueIndex('meeting_ext').on(t.workspaceId, t.provider, t.extId), index('meeting_ws_start').on(t.workspaceId, t.startsAt)]);

export const tasks = pgTable('tasks', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  opportunityId: uuid('opportunity_id').references(() => opportunities.id, { onDelete: 'cascade' }),
  enrollmentId: uuid('enrollment_id').references(() => enrollments.id, { onDelete: 'cascade' }),
  type: text('type').notNull(), // linkedin_invite | linkedin_message | call_task | custom
  title: text('title').notNull(),
  note: text('note'),
  dueAt: timestamp('due_at', { withTimezone: true }).notNull().defaultNow(),
  doneAt: timestamp('done_at', { withTimezone: true }),
  createdAt: created(),
}, (t) => [index('task_ws_open').on(t.workspaceId, t.doneAt)]);

/** workspace_id NULL = global suppression (opt-outs shared across every workspace). */
export const suppressions = pgTable('suppressions', {
  id: id(),
  workspaceId: uuid('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  reason: text('reason').notNull(),
  createdAt: created(),
}, (t) => [
  uniqueIndex('supp_ws_email').on(t.workspaceId, t.email).where(sql`${t.workspaceId} is not null`),
  uniqueIndex('supp_global_email').on(t.email).where(sql`${t.workspaceId} is null`),
]);

/** Deals pipeline: Replied → Meeting → Proposal → Won / Lost. */
export const deals = pgTable('deals', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  opportunityId: uuid('opportunity_id').references(() => opportunities.id, { onDelete: 'set null' }),
  stage: text('stage').notNull().default('Replied'),
  valueUsd: integer('value_usd').notNull().default(0),
  note: text('note'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: created(),
}, (t) => [index('deal_ws').on(t.workspaceId), uniqueIndex('deal_ws_company').on(t.workspaceId, t.companyId)]);

/** Lookup credits: negative = spent, positive = refunded. Balance = plan credits + this month's sum. */
export const credits = pgTable('credits', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  delta: integer('delta').notNull(),
  reason: text('reason').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('credit_ws_at').on(t.workspaceId, t.at)]);

export const invites = pgTable('invites', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  role: text('role').notNull().default('member'),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  createdAt: created(),
}, (t) => [uniqueIndex('invite_ws_email').on(t.workspaceId, t.email)]);

/** Companies the user looked up by hand (Find & enrich). */
export const lookups = pgTable('lookups', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
});

/** Teaser-page waitlist. */
export const waitlist = pgTable('waitlist', {
  id: id(),
  email: text('email').notNull().unique(),
  source: text('source'),
  createdAt: created(),
});

export const usage = pgTable('usage', {
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  month: text('month').notNull(), // YYYY-MM
  opportunities: integer('opportunities').notNull().default(0),
  /** Calls to paid email providers this month, capped per plan so included emails never cost more than the plan earns. */
  paidLookups: integer('paid_lookups').notNull().default(0),
  lookups: integer('lookups').notNull().default(0),
  aiDrafts: integer('ai_drafts').notNull().default(0),
}, (t) => [primaryKey({ columns: [t.workspaceId, t.month] })]);

export const billingEvents = pgTable('billing_events', {
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  createdAt: created(),
});

/* ---------- Founder admin app (admin.frithly.com) ---------- */
/** Admin sign-ins, separate from customer sessions. id: sha256 of the cookie token. */
export const adminSessions = pgTable('admin_sessions', {
  id: text('id').primaryKey(),
  email: text('email').notNull(),
  ip: text('ip'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  lastSeen: timestamp('last_seen', { withTimezone: true }).notNull().defaultNow(),
  /** Keys page: set for a few seconds after a fresh authenticator code; the next page view spends it. */
  keysUnlockUntil: timestamp('keys_unlock_until', { withTimezone: true }),
  /** The opened Keys page's one form token, so saving needs the page that the code unlocked. */
  keysNonce: text('keys_nonce'),
  keysNonceUntil: timestamp('keys_nonce_until', { withTimezone: true }),
  createdAt: created(),
});

/** Every admin action with before and after. The database refuses updates and deletes on this table. */
export const adminAudit = pgTable('admin_audit', {
  id: id(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  admin: text('admin').notNull(),
  action: text('action').notNull(),
  workspaceId: uuid('workspace_id'),
  target: text('target'),
  before: jsonb('before'),
  after: jsonb('after'),
  ip: text('ip'),
}, (t) => [index('admin_audit_at').on(t.at), index('admin_audit_ws').on(t.workspaceId, t.at)]);

export const adminNotes = pgTable('admin_notes', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  admin: text('admin').notNull(),
  body: text('body').notNull(),
  createdAt: created(),
}, (t) => [index('admin_notes_ws').on(t.workspaceId, t.createdAt)]);

/** Platform switches the worker reads each run: sending (pause all or per provider), blockedDomains, costs. */
export const adminSettings = pgTable('admin_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedBy: text('updated_by'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** One-time "View as user" tickets: made by the admin app, spent once by the customer app within 2 minutes. */
export const adminImpersonations = pgTable('admin_impersonations', {
  id: text('id').primaryKey(),
  admin: text('admin').notNull(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: created(),
});

/** Pages signed-in users open in the app (first-party, no visitor tracking). Kept 180 days. */
export const activity = pgTable('activity', {
  id: id(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  path: text('path').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('activity_ws_at').on(t.workspaceId, t.at), index('activity_at').on(t.at)]);

/** API keys and settings set in admin → Keys. Encrypted with ENCRYPTION_KEY; applied to every app's process.env. */
export const appSecrets = pgTable('app_secrets', {
  name: text('name').primaryKey(),
  valueEnc: text('value_enc').notNull(),
  /** Shown instead of the value: last 4 characters of a secret, or the whole value of a plain setting. */
  preview: text('preview').notNull(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Fixed-window counters for rate limits and daily caps (no Redis needed). key = what is limited + who. */
export const rateLimits = pgTable('rate_limits', {
  key: text('key').primaryKey(),
  windowStart: timestamp('window_start', { withTimezone: true }).notNull().defaultNow(),
  count: integer('count').notNull().default(0),
});

/** Customer-side security events (wrong codes, limits hit, exports, top-up grants, AI caps). Kept 180 days. */
export const securityEvents = pgTable('security_events', {
  id: id(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  kind: text('kind').notNull(),
  workspaceId: uuid('workspace_id'),
  userId: uuid('user_id'),
  ip: text('ip'),
  detail: jsonb('detail'),
}, (t) => [index('security_events_at').on(t.at), index('security_events_kind').on(t.kind, t.at)]);
