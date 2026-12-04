'use client';
import type { Account } from '@/lib/accounts';

export const CHIP: Record<string, string> = { LEADERSHIP: 'lav', EXPANSION: 'pin', HIRING_PAIN: 'pea', TECH_SHIFT: 'mint', COMPETITOR_PAIN: 'li', UPMARKET_PREP: 'gray', DISQUALIFIER: 'pin' };
export const tcls = (t: string) => (t === 'Act today' ? 'pin' : t === 'This week' ? 'pea' : 'gray');
export const STATUS: Record<string, [string, string]> = {
  new: ['New', 'gray'], saved: ['Saved', 'gray'], approved: ['Queued', 'mint'], sequencing: ['Sequence running', 'mint'], replied: ['Replied', 'lav'],
  meeting: ['Meeting', 'lav'], won: ['Won', 'mint'], lost: ['Lost', 'gray'], skipped: ['Skipped', 'gray'], nofit: ['Not a fit', 'gray'],
};
export const fmt = (n: number) => n.toLocaleString('en-US');
export const money = (n: number) => '$' + fmt(n);
export const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
export const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function Av({ a, s = 34 }: { a: Pick<Account, 'company' | 'main'>; s?: number }) {
  return <span className={`av ${CHIP[a.main?.category ?? ''] ?? 'gray'}`} style={{ width: s, height: s, fontSize: Math.round(s * 0.42) }}>{a.company.name[0]?.toUpperCase()}</span>;
}
export function EmailOk({ status, confidence }: { status: string; confidence?: string | null }) {
  const m: Record<string, [string, string]> = { valid: ['✓ Email checked', 'var(--ok)'], catch_all: ['Email unconfirmed (catch-all)', 'var(--warn)'], unknown: ['Couldn’t confirm email', 'var(--warn)'], invalid: ['No valid email', 'var(--bad)'], none: ['Finding email…', 'var(--mut)'] };
  // The mailbox exists; confidence says whether it's this person's.
  const why: Record<string, string> = {
    medium: 'The mailbox exists and is probably theirs. Check before approving.',
    low: 'The mailbox exists but may be someone else’s, so it won’t be sent. Pick another person or enter their email.',
  };
  const [t, c] = status === 'valid' && confidence === 'medium' ? ['✓ Email checked · probably theirs', 'var(--warn)']
    : status === 'valid' && confidence === 'low' ? ['Email may not be theirs', 'var(--bad)']
    : m[status] ?? m.none;
  return <span className="xs b" style={{ color: c }} title={confidence ? why[confidence] : undefined}>{t}</span>;
}

/** Links inside setup steps (only these hosts become links). */
const STEP_LINK = /\b((?:myaccount\.google\.com|accounts\.zoho\.com|api\.slack\.com)(?:\/[\w/-]*)?)/g;

/** Short numbered "how to connect" steps, closed until the user clicks the title. */
export function Steps({ steps, title = 'How to connect' }: { steps: string[]; title?: string }) {
  return (
    <details className="howto" style={{ background: 'var(--sf2)', border: '1px solid var(--line)', borderRadius: 10, padding: '8px 12px' }}>
      <summary className="xs b" style={{ cursor: 'pointer', color: 'var(--acct)' }}>{title}</summary>
      <ol className="xs mut" style={{ margin: '8px 0 2px', paddingLeft: 18, display: 'grid', gap: 4, lineHeight: 1.5 }}>
        {steps.map((s, i) => (
          <li key={i}>{s.split(STEP_LINK).map((part, j) => (j % 2 ? <a key={j} href={`https://${part}`} target="_blank" rel="noreferrer" style={{ color: 'var(--acct)', textDecoration: 'underline' }}>{part}</a> : part))}</li>
        ))}
      </ol>
    </details>
  );
}
