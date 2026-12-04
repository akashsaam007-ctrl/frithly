/**
 * Phone numbers checked for a country code before they're shown or charged for.
 * A number that already carries one (+44…, 0044…, or LeadMagic's bare 1415…) must match a known code and that
 * country's length; one without is read as a national number of the company's country. Anything else is rejected,
 * which counts as "not found" (nothing charged).
 * shortcut: lengths for the markets we sell into; a code not listed is accepted on E.164 length alone. Swap for
 * libphonenumber if numbers from more countries come through.
 */
const CC: Record<string, { cc: string; len: number[] }> = {
  'united states': { cc: '1', len: [10] }, canada: { cc: '1', len: [10] }, 'united kingdom': { cc: '44', len: [10] },
  india: { cc: '91', len: [10] }, australia: { cc: '61', len: [9] }, germany: { cc: '49', len: [10, 11] }, france: { cc: '33', len: [9] },
  netherlands: { cc: '31', len: [9] }, spain: { cc: '34', len: [9] }, italy: { cc: '39', len: [9, 10] }, ireland: { cc: '353', len: [9] },
  singapore: { cc: '65', len: [8] }, 'united arab emirates': { cc: '971', len: [9] }, sweden: { cc: '46', len: [9] }, brazil: { cc: '55', len: [10, 11] },
  mexico: { cc: '52', len: [10] }, israel: { cc: '972', len: [9] }, switzerland: { cc: '41', len: [9] }, 'new zealand': { cc: '64', len: [8, 9, 10] },
  'south africa': { cc: '27', len: [9] }, japan: { cc: '81', len: [10] }, philippines: { cc: '63', len: [10] }, poland: { cc: '48', len: [9] },
  portugal: { cc: '351', len: [9] }, belgium: { cc: '32', len: [9] }, denmark: { cc: '45', len: [8] }, norway: { cc: '47', len: [8] },
  finland: { cc: '358', len: [9, 10] }, austria: { cc: '43', len: [10, 11, 12, 13] },
};
const ALIAS: Record<string, string> = { us: 'united states', usa: 'united states', uk: 'united kingdom', 'great britain': 'united kingdom', uae: 'united arab emirates' };
const BY_CODE = new Map<string, number[]>();
for (const { cc, len } of Object.values(CC)) BY_CODE.set(cc, [...new Set([...(BY_CODE.get(cc) ?? []), ...len])]);

export interface Phone { e164: string; display: string; cc: string }

const make = (cc: string, nat: string): Phone => ({ e164: `+${cc}${nat}`, display: `+${cc} ${nat}`, cc });

/** Split an international number into a known country code and a national number of the right length. */
function international(d: string): Phone | null {
  for (const n of [1, 2, 3]) {
    const cc = d.slice(0, n), lens = BY_CODE.get(cc);
    if (lens?.includes(d.length - n)) return make(cc, d.slice(n));
  }
  return null;
}

export function normalizePhone(raw: string | number | null | undefined, country?: string | null): Phone | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  let d = s.replace(/\D/g, '');
  const plus = s.startsWith('+') || d.startsWith('00');
  if (d.startsWith('00')) d = d.slice(2);
  if (d.length < 7 || d.length > 15) return null;
  const home = country ? CC[ALIAS[country.trim().toLowerCase()] ?? country.trim().toLowerCase()] : undefined;
  if (plus) {
    // Carries a code: it has to be a real one. Unlisted codes pass on E.164 length (8–15 digits).
    return international(d) ?? (d.length >= 8 && ![...BY_CODE.keys()].some((cc) => d.startsWith(cc)) ? { e164: `+${d}`, display: `+${d}`, cc: '' } : null);
  }
  // No plus: the company's country first (dropping a leading trunk 0), then a bare international form.
  if (home) {
    const nat = d.replace(/^0/, '');
    if (home.len.includes(nat.length)) return make(home.cc, nat);
  }
  return international(d);
}
