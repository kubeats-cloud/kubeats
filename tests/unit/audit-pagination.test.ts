import { describe, expect, it } from 'vitest';
import { AUDIT_PAGE_SIZE,auditHref,auditWindow } from '@/lib/audit-pagination';

describe('SQL list pagination boundaries', () => {
  it('clamps invalid, empty and out-of-range pages to bounded windows', () => {
    expect(auditWindow('2',120)).toEqual({page:2,pages:3,from:50,to:99});
    expect(auditWindow('999',51)).toEqual({page:2,pages:2,from:50,to:99});
    for (const raw of ['0','-1','1.5','Infinity','NaN',undefined]) {
      expect(auditWindow(raw,0)).toEqual({page:1,pages:1,from:0,to:49});
    }
  });

  /*
   * THE SIZE ARGUMENT, ADDED FOR THE LEADS LIST (15/page).
   *
   * The assertions above are the whole point of this block: they are unchanged
   * and still pass, which is what "optional third argument" has to mean. Six
   * callers page at fifty and none of them was touched.
   */
  it('leaves the default at fifty when no size is given', () => {
    expect(AUDIT_PAGE_SIZE).toBe(50);
    expect(auditWindow('1',120)).toEqual(auditWindow('1',120,AUDIT_PAGE_SIZE));
  });

  it('pages at the size it is given', () => {
    // The leads list: 40 rows at 15 a page is three pages, the last short.
    expect(auditWindow('1',40,15)).toEqual({page:1,pages:3,from:0,to:14});
    expect(auditWindow('2',40,15)).toEqual({page:2,pages:3,from:15,to:29});
    expect(auditWindow('3',40,15)).toEqual({page:3,pages:3,from:30,to:44});
    // An exact multiple must not produce a trailing empty page.
    expect(auditWindow('2',30,15)).toEqual({page:2,pages:2,from:15,to:29});
    // And the clamp still applies against the smaller page size.
    expect(auditWindow('999',40,15)).toEqual({page:3,pages:3,from:30,to:44});
    expect(auditWindow(undefined,0,15)).toEqual({page:1,pages:1,from:0,to:14});
  });

  /*
   * A size that is not a usable page size falls back rather than producing a
   * NaN range or Infinity pages — whose symptom would be an empty list with no
   * error, which is the hardest kind of pagination bug to see.
   */
  it('falls back to the default for a nonsensical size', () => {
    for (const size of [0,-10,1.5,Number.NaN,Number.POSITIVE_INFINITY]) {
      expect(auditWindow('1',120,size)).toEqual({page:1,pages:3,from:0,to:49});
    }
  });
  it('retains search, board and owner filters across pages', () => {
    expect(auditHref('/institutes',{q:'Synthetic school',board:'NIOS|Not applicable',owner:'synthetic'},2))
      .toBe('/institutes?q=Synthetic+school&board=NIOS%7CNot+applicable&owner=synthetic&page=2');
  });
});
