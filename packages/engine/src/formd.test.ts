import { describe, expect, it } from 'vitest';
import { parseFormD, parseFormIndex } from './scanners/formd';

const doc = (o: { name?: string; industry?: string; sold?: string; offered?: string; amend?: string; state?: string } = {}) => `<?xml version="1.0"?><edgarSubmission>
<primaryIssuer><cik>0001999999</cik><entityName>${o.name ?? 'Acme Robotics, Inc.'}</entityName><issuerAddress><city>Austin</city><stateOrCountry>${o.state ?? 'TX'}</stateOrCountry></issuerAddress></primaryIssuer>
<offeringData><industryGroup><industryGroupType>${o.industry ?? 'Other Technology'}</industryGroupType></industryGroup>
<typeOfFiling><newOrAmendment><isAmendment>${o.amend ?? 'false'}</isAmendment></newOrAmendment></typeOfFiling>
<offeringSalesAmounts><totalOfferingAmount>${o.offered ?? '5000000'}</totalOfferingAmount><totalAmountSold>${o.sold ?? '3200000'}</totalAmountSold></offeringSalesAmounts></offeringData></edgarSubmission>`;
const at = new Date('2026-12-03T12:00:00Z');

describe('SEC Form D', () => {
  it('reads only new D filings from the daily index', () => {
    const idx = `Form Type   Company Name                                                  CIK         Date Filed  File Name
---------------------------------------------------------------------------------------------------------------------------------------------
D           Acme Robotics, Inc.                                           1999999     20261203    edgar/data/1999999/0001999999-26-000001.txt
D/A         Old News LLC                                                  1888888     20261203    edgar/data/1888888/0001888888-26-000002.txt
10-K        Big Corp                                                      1777777     20261203    edgar/data/1777777/0001777777-26-000003.txt`;
    expect(parseFormIndex(idx)).toEqual([{ name: 'Acme Robotics, Inc.', cik: '1999999', date: '20261203', file: 'edgar/data/1999999/0001999999-26-000001.txt' }]);
  });

  it('keeps an operating company and what it actually sold', () => {
    expect(parseFormD(doc(), at, 'u')).toMatchObject({ name: 'Acme Robotics, Inc.', state: 'TX', industry: 'Technology', amount: 3_200_000 });
  });

  it('leaves out funds, amendments, other industries, tiny raises and foreign issuers', () => {
    expect(parseFormD(doc({ name: 'Acme Ventures Fund II, L.P.' }), at, 'u')).toBeNull();
    expect(parseFormD(doc({ industry: 'Pooled Investment Fund' }), at, 'u')).toBeNull();
    expect(parseFormD(doc({ industry: 'Commercial' }), at, 'u')).toBeNull();
    expect(parseFormD(doc({ amend: 'true' }), at, 'u')).toBeNull();
    expect(parseFormD(doc({ sold: '0', offered: '50000' }), at, 'u')).toBeNull();
    expect(parseFormD(doc({ state: 'A0' }), at, 'u')?.state).toBeNull();
  });

  it('nothing sold yet is a filing to raise, not a raise', () => {
    expect(parseFormD(doc({ sold: '0' }), at, 'u')?.amount).toBeNull();
  });
});
