/**
 * Handle a deletion request that arrived outside a reply (e.g. an email to privacy@frithly.com):
 *   pnpm --filter @frithly/worker erase person@company.com
 */
import { erasePerson } from '../lib';

const email = process.argv[2];
if (!email?.includes('@')) { console.log('Usage: erase person@company.com'); process.exit(1); }
const n = await erasePerson(email, 'erasure request (privacy inbox)');
console.log(`Erased ${n} contact record(s) for ${email}; added to the global do-not-contact list.`);
process.exit(0);
