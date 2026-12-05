/** Prints the three env lines for the founder sign-in. Reads the password from stdin so it never lands in shell history. */
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { base32, hashPassword, totp } from '@frithly/core';

const rl = createInterface({ input: process.stdin, output: process.stdout });
const email = (await rl.question('Your admin email: ')).trim().toLowerCase();
const pw = await rl.question('Choose a password (12+ characters): ');
rl.close();
if (pw.length < 12) throw new Error('Use at least 12 characters.');
const secret = base32(randomBytes(20));
console.log(`\nAdd these to the admin app's environment (Vercel → admin project → Environment Variables):\n
ADMIN_EMAIL=${email}
ADMIN_PASSWORD_HASH=${hashPassword(pw)}
ADMIN_TOTP_SECRET=${secret}

Then add the secret to your authenticator app (Google Authenticator, 1Password, Authy):
  otpauth://totp/Frithly%20Admin:${encodeURIComponent(email)}?secret=${secret}&issuer=Frithly%20Admin
  or type the key by hand: ${secret}
Check it shows ${totp(secret)} right now.`);
