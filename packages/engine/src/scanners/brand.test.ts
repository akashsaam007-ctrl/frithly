import { describe, expect, it } from 'vitest';
import { addressFromText } from './brand';

describe('addressFromText', () => {
  it('reads a US footer address', () => {
    const r = addressFromText('Glassdoor\n200 West 6th Street, Floor 36, Austin, TX 78701\nCopyright © 2008-2026, Indeed, Inc.');
    expect(r?.address).toBe('200 West 6th Street, Floor 36, Austin, TX 78701');
    expect(r?.country).toBe('United States');
  });
  it('joins an address split over lines', () => {
    const r = addressFromText('Contact\n1 Canada Square\nLondon E14 5AB\nUnited Kingdom\nhello@acme.co.uk');
    expect(r?.address).toMatch(/^1 Canada Square, London E14 5AB/);
    expect(r?.country).toBe('United Kingdom');
  });
  it('reads an Indian address with a PIN code', () => {
    const r = addressFromText('Visit us\nNo. 12, 3rd Cross Road, Indiranagar, Bengaluru 560038\nCall us');
    expect(r?.address).toBe('12, 3rd Cross Road, Indiranagar, Bengaluru 560038');
    expect(r?.country).toBe('India');
  });
  it('ignores text without a street and postcode', () => {
    expect(addressFromText('We are a remote-first team across 12 countries. © 2026 Acme Inc. All rights reserved.')).toBeNull();
    expect(addressFromText('Call 080 4567 8910 for support')).toBeNull();
  });
});

describe('addressFromText, postcodes are not house numbers', () => {
  it('picks the first real address on a multi-office page', () => {
    const t = 'Estancia IT Park,\nPlot no. 140, 151,\nGST Road, Vallancheri,\nChengalpattu District - 603 202, India\n\nPhone\n : 044 - 69656070\n\nRenigunta\n16-237, Srikalahasti Road,\nRenigunta,\nAndhra Pradesh 517520, India\n\nDelhi (NCR)\n2nd Floor, P';
    const r = addressFromText(t);
    expect(r?.address).toMatch(/^151, GST Road, Vallancheri, Chengalpattu District - 603 202/);
    expect(r?.address).not.toMatch(/^517520/);
  });
});
