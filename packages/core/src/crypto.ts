import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

/** AES-256-GCM for mailbox passwords and OAuth tokens at rest. Key: 32 bytes, base64, in ENCRYPTION_KEY. */
function key() {
  const k = Buffer.from(process.env.ENCRYPTION_KEY ?? '', 'base64');
  if (k.length !== 32) throw new Error('ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)');
  return k;
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
}

export function decrypt(blob: string): string {
  const [v, iv, tag, data] = blob.split(':');
  if (v !== 'v1') throw new Error('Unknown ciphertext version');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const token = (bytes = 24) => randomBytes(bytes).toString('base64url');

/** 6-digit numeric code. */
export const otpCode = () => (randomBytes(4).readUInt32BE() % 1_000_000).toString().padStart(6, '0');

/** A value only this server can produce: `${id}.${signature}`. Used to prove a calendar push really is for this workspace. */
export function signId(purpose: string, id: string) {
  return `${id}.${createHmac('sha256', key()).update(`${purpose}:${id}`).digest('base64url').slice(0, 32)}`;
}
/** The id inside a signed value, or null when the signature doesn't match. */
export function verifySigned(purpose: string, value: string | null | undefined) {
  const id = (value ?? '').split('.')[0] ?? '';
  return id && safeEqual(signId(purpose, id), value ?? '') ? id : null;
}

/* ---------- Founder admin sign-in ---------- */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(buf: Buffer) {
  let bits = '', out = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  for (let i = 0; i + 5 <= bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}
function unbase32(s: string) {
  const bits = s.toUpperCase().replace(/[^A-Z2-7]/g, '').split('').map((c) => B32.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g)?.map((b) => parseInt(b, 2)) ?? []);
}

/** RFC 6238 code (SHA-1, 30 s steps) for an authenticator-app secret. */
export function totp(secret: string, step = Math.floor(Date.now() / 30_000), digits = 6) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 0xf;
  return ((h.readUInt32BE(o) & 0x7fffffff) % 10 ** digits).toString().padStart(digits, '0');
}
/** The step a code matches (now ± 30 s), or null. The caller refuses a step it already accepted. */
export function totpStep(secret: string, code: string, now = Date.now()) {
  const s = Math.floor(now / 30_000), c = code.replace(/\D/g, '');
  for (const d of [0, -1, 1]) if (c.length === 6 && safeEqual(totp(secret, s + d), c)) return s + d;
  return null;
}

/** "salt:hash" (scrypt, hex) for ADMIN_PASSWORD_HASH. */
export function hashPassword(pw: string) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(pw, salt, 64).toString('hex')}`;
}
export function checkPassword(pw: string, stored: string) {
  const [salt, hash] = stored.split(':');
  return !!salt && !!hash && safeEqual(scryptSync(pw, salt, 64).toString('hex'), hash);
}

/** Paddle-Signature = "ts=…;h1=…": HMAC-SHA256 of `${ts}:${raw body}` with the webhook secret, hex. Older than 5 minutes = refused. */
export function verifyPaddle(raw: string, header: string, secret: string, now = Date.now()) {
  const parts = header.split(';').map((p) => p.trim());
  const ts = Number(parts.find((p) => p.startsWith('ts='))?.slice(3));
  if (!secret || !ts || Math.abs(now / 1000 - ts) > 300) return false;
  const want = createHmac('sha256', secret).update(`${ts}:${raw}`).digest('hex');
  return parts.filter((p) => p.startsWith('h1=')).map((p) => p.slice(3)).some((h) => safeEqual(h, want));
}
