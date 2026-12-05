import 'server-only';
import { cache } from 'react';
import type { EmailRules, Flag } from '@frithly/core';
import { adminSettings, db, eq } from '@/lib/db';

/** Switches the founder sets in the admin app. Read once per request. */
const setting = cache(async (key: string) => (await db.select().from(adminSettings).where(eq(adminSettings.key, key)))[0]?.value ?? null);
export const emailRules = async () => ((await setting('emailRules')) as EmailRules | null) ?? {};
export const featureFlags = async () => ((await setting('flags')) as Record<string, Flag> | null) ?? {};
