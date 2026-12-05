import 'server-only';
import { adminSettings, db, eq } from './db';

export interface Sending { all?: boolean; providers?: string[]; reason?: string }

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const [r] = await db.select().from(adminSettings).where(eq(adminSettings.key, key));
  return (r?.value as T) ?? fallback;
}
export async function putSetting(key: string, value: unknown, by: string) {
  await db.insert(adminSettings).values({ key, value, updatedBy: by }).onConflictDoUpdate({ target: adminSettings.key, set: { value, updatedBy: by, updatedAt: new Date() } });
}
