import { and, companies, count, db, desc, eq, exclusions, gte, invites, isNotNull, isNull, members, suppressions, users } from '@/lib/db';
import { planLimits } from '@frithly/core';
import { requireWorkspace } from '@/lib/auth';
import { planKey } from '@/lib/ctx';
import { SettingsView } from './view';

export default async function Settings({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { user, ws } = await requireWorkspace();
  const sp = await searchParams;
  const [dnc, team, inv] = await Promise.all([
    db.select().from(suppressions).where(eq(suppressions.workspaceId, ws.id)).orderBy(desc(suppressions.createdAt)).limit(500),
    db.select({ u: users, r: members.role }).from(members).innerJoin(users, eq(users.id, members.userId)).where(eq(members.workspaceId, ws.id)),
    db.select().from(invites).where(and(eq(invites.workspaceId, ws.id), isNull(invites.acceptedAt))),
  ]);
  const owner = await db.select().from(users).where(eq(users.id, ws.ownerId));
  // Coverage for the Finding companies tab.
  const week = new Date(Date.now() - 7 * 86_400_000);
  const [byTier, byFit, bySource, boards, excl] = await Promise.all([
    db.select({ k: companies.tier, n: count() }).from(companies).where(eq(companies.workspaceId, ws.id)).groupBy(companies.tier),
    db.select({ k: companies.fit, n: count() }).from(companies).where(eq(companies.workspaceId, ws.id)).groupBy(companies.fit),
    db.select({ k: companies.source, n: count() }).from(companies).where(and(eq(companies.workspaceId, ws.id), gte(companies.createdAt, week))).groupBy(companies.source),
    db.select({ n: count() }).from(companies).where(and(eq(companies.workspaceId, ws.id), isNotNull(companies.ats))),
    db.select().from(exclusions).where(eq(exclusions.workspaceId, ws.id)).orderBy(desc(exclusions.createdAt)).limit(500),
  ]);
  const tally = (rows: { k: string | null; n: number }[]) => Object.fromEntries(rows.map((r) => [r.k ?? 'unchecked', Number(r.n)]));
  return <SettingsView tab={sp.tab ?? 'profile'} me={user.id} ownerId={ws.ownerId} seats={planLimits(planKey(ws), ws.addons).seats}
    ws={{ name: ws.name, website: ws.website ?? '', profile: ws.profile, sending: ws.sending, unwatched: ws.prefs?.unwatched ?? [], sender: owner[0]?.name ?? '' }}
    dnc={dnc.map((d) => ({ id: d.id, email: d.email, reason: d.reason, at: d.createdAt.toISOString() }))}
    team={team.map((t) => ({ id: t.u.id, name: t.u.name ?? t.u.email.split('@')[0], email: t.u.email, role: t.u.id === ws.ownerId ? 'Owner' : t.r === 'owner' ? 'Owner' : 'Member' }))}
    invites={inv.map((i) => ({ id: i.id, email: i.email }))}
    finding={{
      perDay: ws.prefs?.discoveryPerDay ?? ({ trial: 25, starter: 60, pro: 150, agency: 300 } as Record<string, number>)[ws.plan] ?? 25,
      triggers: ws.profile?.triggers ?? [], triggersAt: ws.profile?.triggersAt ?? null,
      tiers: tally(byTier), fits: tally(byFit), addedWeek: tally(bySource), boards: Number(boards[0]?.n ?? 0),
      tuning: ws.prefs?.tuning ?? null,
      exclusions: excl.map((e) => ({ id: e.id, domain: e.domain, reason: e.reason })),
    }} />;
}
