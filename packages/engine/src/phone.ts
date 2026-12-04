import { getCountries, parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/max';

/**
 * Phone numbers checked for a country code before they're shown or charged for, using libphonenumber's full
 * metadata (every country, real number ranges, not just length).
 * A number that carries a code (+44…, 0044…, or LeadMagic's bare 1415…) must be valid for that country; one without
 * is read as a national number of the company's country. Anything else is rejected, which counts as "not found"
 * (nothing charged).
 */
const NAMES = new Intl.DisplayNames(['en'], { type: 'region' });
const BY_NAME = new Map<string, CountryCode>();
for (const c of getCountries()) {
  BY_NAME.set(c.toLowerCase(), c);
  const n = NAMES.of(c);
  if (n) BY_NAME.set(n.toLowerCase(), c);
}
for (const [k, c] of Object.entries({ usa: 'US', 'united states of america': 'US', uk: 'GB', 'great britain': 'GB', england: 'GB', uae: 'AE', 'south korea': 'KR', korea: 'KR', russia: 'RU', vietnam: 'VN', 'czech republic': 'CZ' }))
  BY_NAME.set(k, c as CountryCode);

export const countryCode = (country?: string | null): CountryCode | undefined => (country ? BY_NAME.get(country.trim().toLowerCase()) : undefined);

export interface Phone { e164: string; display: string; cc: string }

export function normalizePhone(raw: string | number | null | undefined, country?: string | null): Phone | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const d = s.replace(/\D/g, '');
  const plus = s.startsWith('+') || d.startsWith('00');
  const home = countryCode(country);
  // Carries a code: read it as international. No plus: the company's country first, then a bare international form.
  const tries = plus ? [`+${d.replace(/^00/, '')}`] : [...(home ? [{ s: d, c: home }] : []), `+${d}`];
  for (const t of tries) {
    const p = typeof t === 'string' ? parsePhoneNumberFromString(t) : parsePhoneNumberFromString(t.s, t.c);
    if (p?.isValid()) return { e164: p.number, display: `+${p.countryCallingCode} ${p.nationalNumber}`, cc: p.countryCallingCode };
  }
  return null;
}
