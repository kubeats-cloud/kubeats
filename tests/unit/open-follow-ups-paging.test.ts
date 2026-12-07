import { beforeEach,describe,expect,it,vi } from 'vitest';
import { readFileSync } from 'node:fs';

/*
 * /pending's open-institutes list, after the team-scale fix.
 *
 * WHAT BROKE, so these assertions read as something other than trivia: the
 * list ran a `count:'exact'` head request and then the page, and PostgREST
 * counts by running the same query again without the LIMIT. Over
 * `audit_open_follow_ups` that meant materialising every open institute in the
 * team twice over - per-institute laterals and all - and at team scale BOTH
 * halves were cancelled by the hosted `authenticated` statement_timeout. The
 * page then rendered a hard error where the whole section had been, even though
 * the cards above it had loaded from the cheap `follow_up_tasks` table.
 *
 * So two things are pinned here. The list asks for ONE ROW MORE than it shows
 * instead of counting, and a failure degrades instead of blanking the section.
 * Migration 0091 is the other half of the fix and is proved in SQL.
 */

type Answer = {data: unknown[] | null; error: {message: string} | null; count?: number};

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  range: vi.fn(),
  eq: vi.fn(),
  answer: {data:[],error:null} as {data: unknown[] | null; error: {message: string} | null; count?: number},
}));

vi.mock('@/lib/supabase/server',() => ({
  createClient: async () => ({
    from: () => {
      const builder = {
        select: (...args: unknown[]) => {mocks.select(...args); return builder;},
        eq: (...args: unknown[]) => {mocks.eq(...args); return builder;},
        order: () => builder,
        range: (...args: unknown[]) => {mocks.range(...args); return mocks.answer;},
      };
      return builder;
    },
  }),
}));

import { getOpenFollowUps } from '@/lib/visits';
import { AUDIT_PAGE_SIZE,auditPeek } from '@/lib/audit-pagination';

const VIEWER = '00000000-0000-4000-8000-000000000001';

function row(n: number) {
  return {
    institute_id:`i${n}`,institute_name:`Synthetic School ${n}`,city:'Synthetic City',
    status:'First meeting done',status_source:'visit',visit_status:'First meeting done',
    call_status:null,owner:VIEWER,owner_name:'Synthetic Rep',
    attribution_id:`v${n}`,attribution_source:'visit',member:VIEWER,
    member_name:'Synthetic Rep',set_on:'2026-11-02',follow_up_date:'2026-11-09',
    expected_date:null,notes:null,
  };
}

function answer(count: number,total: number | null = null) {
  const next: Answer = {
    data:Array.from({length:count},(_,i) => row(i + 1)),
    error:null,
    ...(total === null ? {} : {count:total}),
  };
  Object.assign(mocks.answer,{count:undefined},next);
}

beforeEach(() => {
  vi.clearAllMocks();
  answer(0);
});

describe('the open-institutes list does not count the team',() => {
  it('asks for no count at all on the default (unfiltered) read',async () => {
    answer(10);
    const result = await getOpenFollowUps(VIEWER);
    expect(result.ok).toBe(true);
    // One query, not two: the old code ran a head request first.
    expect(mocks.range).toHaveBeenCalledTimes(1);
    expect(mocks.select).toHaveBeenCalledTimes(1);
    // ⚠ THE ASSERTION. A second argument here is a count pass, and an
    // unfiltered count pass is the timeout.
    expect(mocks.select.mock.calls[0][1]).toBeUndefined();
  });

  it('fetches one row more than it shows, and reports the extra as hasNext',async () => {
    answer(AUDIT_PAGE_SIZE + 1);
    const result = await getOpenFollowUps(VIEWER);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // range() is inclusive on both ends, so (0, 50) is 51 rows.
    expect(mocks.range).toHaveBeenCalledWith(0,AUDIT_PAGE_SIZE);
    expect(result.items).toHaveLength(AUDIT_PAGE_SIZE);
    expect(result.hasNext).toBe(true);
    // The 51st row is a probe and must never reach the screen.
    expect(result.items.at(-1)?.instituteName).toBe(`Synthetic School ${AUDIT_PAGE_SIZE}`);
  });

  it('says there is no next page when the extra row does not come back',async () => {
    answer(AUDIT_PAGE_SIZE);
    const result = await getOpenFollowUps(VIEWER);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.items).toHaveLength(AUDIT_PAGE_SIZE);
    expect(result.hasNext).toBe(false);
  });

  it('leaves total null rather than guessing one when it was not asked for',async () => {
    answer(AUDIT_PAGE_SIZE + 1);
    const result = await getOpenFollowUps(VIEWER);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Null, not 0 and not items.length: a caller reading it without asking
    // gets nothing to render rather than a convincing wrong number.
    expect(result.total).toBeNull();
  });

  it('pages without a total, and still clamps nonsense to the first page',async () => {
    answer(3);
    const second = await getOpenFollowUps(VIEWER,'2');
    expect(second.ok && second.page).toBe(2);
    expect(mocks.range).toHaveBeenLastCalledWith(AUDIT_PAGE_SIZE,AUDIT_PAGE_SIZE * 2);
    for (const raw of ['0','-1','1.5','NaN','Infinity','two',undefined]) {
      const result = await getOpenFollowUps(VIEWER,raw);
      expect(result.ok && result.page).toBe(1);
      expect(mocks.range).toHaveBeenLastCalledWith(0,AUDIT_PAGE_SIZE);
    }
  });

  it('still counts when the read is filtered to one owner, because that is cheap',async () => {
    answer(5,212);
    const result = await getOpenFollowUps(VIEWER,undefined,{owner:VIEWER,withTotal:true});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mocks.select.mock.calls[0][1]).toEqual({count:'exact'});
    expect(result.total).toBe(212);
    // On the same request as the page, not a second round trip.
    expect(mocks.range).toHaveBeenCalledTimes(1);
    expect(mocks.eq).toHaveBeenCalledWith('owner',VIEWER);
  });

  it('reports a soft miss on a database error rather than throwing',async () => {
    Object.assign(mocks.answer,{data:null,error:{message:'canceling statement due to statement timeout'},count:undefined});
    const result = await getOpenFollowUps(VIEWER);
    expect(result).toEqual({ok:false});
  });
});

describe('auditPeek is the window for a list with no total',() => {
  it('returns a window one row wider than the page size',() => {
    expect(auditPeek('1')).toEqual({page:1,size:50,from:0,to:50});
    expect(auditPeek('3')).toEqual({page:3,size:50,from:100,to:150});
    expect(auditPeek('2',15)).toEqual({page:2,size:15,from:15,to:30});
  });

  it('clamps at the bottom exactly as auditWindow does',() => {
    for (const raw of ['0','-1','1.5','NaN','Infinity','two',undefined]) {
      expect(auditPeek(raw).page).toBe(1);
    }
  });

  it('falls back to the default for a nonsensical size',() => {
    for (const size of [0,-10,1.5,Number.NaN,Number.POSITIVE_INFINITY]) {
      expect(auditPeek('1',size)).toEqual({page:1,size:50,from:0,to:50});
    }
  });

  /*
   * It CANNOT clamp at the top - that is what needs a total - so a page past
   * the end returns an empty window rather than the last page. The /pending
   * assertion below is what keeps that from stranding a reader.
   */
  it('does not pretend to know where the end is',() => {
    expect(auditPeek('900')).toEqual({page:900,size:50,from:44950,to:45000});
  });
});

describe('a failed open list degrades instead of blanking the section',() => {
  const pending = readFileSync('src/app/(app)/pending/page.tsx','utf8');

  it('tells the reader the totals above are still good',() => {
    expect(pending).toContain('We could not load the list of open institutes');
    expect(pending).toContain('still accurate');
    expect(pending).toContain('Try again');
  });

  it('does not render an ErrorState where the open list was',() => {
    /*
     * `ErrorState` is still imported and still used - for the CARDS, whose
     * failure means the numbers themselves are missing and there is nothing
     * trustworthy to point at. The open list's failure is the other case, so
     * the two must not share a renderer. Pinned by counting: one ErrorState on
     * this page, and it is the cards'.
     */
    const uses = pending.match(/<ErrorState/g) ?? [];
    expect(uses).toHaveLength(1);
    expect(pending).toContain('<ErrorState message={followUpCards.error} />');
    expect(pending).not.toContain('We could not load what is still open');
  });

  it('offers a route back to page one from a page past the end',() => {
    expect(pending).toContain('Nothing on this page');
    expect(pending).toContain('Back to the first page');
  });

  it('pages on hasNext rather than on a page count',() => {
    expect(pending).toContain('result.hasNext');
    expect(pending).not.toContain('result.pages');
    expect(pending).not.toContain('result.total');
  });
});
