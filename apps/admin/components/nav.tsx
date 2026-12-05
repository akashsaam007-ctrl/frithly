'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const ITEMS = [['/', 'Overview'], ['/growth', 'Growth'], ['/customers', 'Customers'], ['/engine', 'Signal engine'], ['/sending', 'Sending & QA'], ['/jobs', 'Jobs & integrations'], ['/audit', 'Audit log'], ['/settings', 'Settings'], ['/keys', 'Keys']] as const;

export function Nav() {
  const p = usePathname();
  return <>{ITEMS.map(([h, l]) => <Link key={h} href={h} className={`nv${(h === '/' ? p === '/' : p.startsWith(h)) ? ' on' : ''}`}>{l}</Link>)}</>;
}

/** A submit button that asks first. For actions that stop things for real customers. */
export function Confirm({ msg, children, className = 'btn d' }: { msg: string; children: React.ReactNode; className?: string }) {
  return <button className={className} onClick={(e) => { if (!confirm(msg)) e.preventDefault(); }}>{children}</button>;
}
