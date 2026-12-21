import { beforeEach,describe,expect,it,vi } from 'vitest';
import { buildInstituteActivityRows } from '@/lib/institute-activity-counts';
import { SEED_STATUS_CATALOGUE } from '@/lib/validation/institute';
import {
  buildInstituteActivityExport,
  buildInstituteStatusActivityExport,
  presenceSheetRows,
  repActivityReportSheetRows,
  statusActivitySheetRows,
} from '@/lib/exports/institute-activity-export';
import type { RepActivityReportRow } from '@/lib/institute-activity-report';
import {
  instituteActivityExportHref,
  instituteActivityExportRangeProblem,
  instituteActivitySortHref,
} from '@/lib/institute-activity-links';

const exportMocks = vi.hoisted(() => ({statusModel:vi.fn(),model:vi.fn(),book:vi.fn()}));
vi.mock('@/lib/institute-activity-report',() => ({
  getInstituteStatusActivityModel:exportMocks.statusModel,
  getInstituteActivityModel:exportMocks.model,
}));
/*
 * PARTIAL: only `buildWorkbook` is replaced, so the sheet spec can be inspected
 * without writing bytes. `excelDateSerial` and `excelDayFraction` are pure
 * arithmetic over Excel's epoch and must stay REAL — stubbing them would make
 * the date and time assertions below agree with a fake.
 */
vi.mock('@/lib/xlsx',async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/xlsx')>()),
  buildWorkbook:exportMocks.book,
}));

const rows = buildInstituteActivityRows({institutes:[{id:'synthetic',name:'Synthetic Institute'}],
  visits:[{institute_id:'synthetic',activity:'meeting',lifecycle_status:null,status_set_to:'First meeting done'}],
  meetingsCompletedByInstitute:new Map([['synthetic',2]]),followUpsOwnedByInstitute:new Map([['synthetic',3]]),
  followUpsPendingByInstitute:new Map([['synthetic',1]]),presenceByInstitute:new Map(),catalogue:SEED_STATUS_CATALOGUE}).rows;

const zero = {open:0,closed:0};
const sqlTotals = {meeting:{open:700,closed:17},session:zero,campus_visit:zero,
  olympiad:zero,application:zero,admission:zero};

const statuses = [
  {status:'First meeting done',category:'open' as const,sortOrder:1},
  {status:'RSVP received',category:'closed' as const,sortOrder:2},
];
const visits = [
  {institute:'Synthetic Institute',member:'Synthetic Rep',activity:'meeting',
    meetingPurpose:'First meeting',date:'2026-10-01',status:'First meeting done',nextAction:'call',
    nextActionDate:'2026-10-05',totalFollowUps:2,openFollowUps:1,
    checkinAt:'2026-10-01T05:00:00.000Z',checkoutAt:'2026-10-01T06:25:00.000Z',location:'Synthetic Area',
    followUpDate:'2026-10-05',followUpTime:'09:30:00',followUpCreated:true},
  {institute:'Synthetic Institute',member:'Synthetic Rep',activity:'meeting',
    meetingPurpose:null,date:'2026-10-02',status:'RSVP received',nextAction:null,
    nextActionDate:null,totalFollowUps:1,openFollowUps:0,
    checkinAt:null,checkoutAt:null,location:null,
    followUpDate:null,followUpTime:null,followUpCreated:false},
];
const statusTotals = {byStatus:{'First meeting done':1,'RSVP received':1},totalVisits:2,
  meetingsCompleted:2,followUpsOwned:3,followUpsPending:1};

/*
 * 0103's consolidated payload, as the RPC sends it with the areas resolved.
 *
 * TWO ROWS ON PURPOSE: one institute that was visited and one the rep holds but
 * never reached in the range. The second is what proves the sheet prints an
 * absence as "Not Recorded" and a genuine nought as 0 — the pair of cases the
 * brief names, and the one place a reader could be told a quiet lie.
 */
const reportRows: RepActivityReportRow[] = [
  {
    id:'inst-1',name:'Synthetic Institute',type:'school',
    city:'Kolkata',area:'Salt Lake',state:'West Bengal',
    address:'12 Synthetic Road',pincode:'700091',
    status:'First meeting done',repName:'Synthetic Rep',
    totalVisits:3,totalCalls:2,
    firstVisitDate:'2026-10-01',firstCheckinAt:'2026-10-01T05:00:00.000Z',
    firstCheckinArea:'Salt Lake',firstCheckinLat:22.5726,firstCheckinLng:88.3639,
    lastVisitDate:'2026-10-03',lastCheckoutAt:'2026-10-03T12:25:00.000Z',
    lastCheckoutArea:null,lastCheckoutLat:22.5726,lastCheckoutLng:88.3639,
    durationMinutes:145,sessionsCompleted:1,campusVisitsCompleted:2,
    studentsParticipated:60,lastPurpose:'Complete a session',
    nextFollowUpDate:'2026-10-09',lastRemarks:'They asked for a fee sheet.',
    openTotal:1,closedTotal:0,followUpsOwned:3,followUpsPending:1,meetingsCompleted:2,
  },
  {
    id:'inst-2',name:'Untouched Academy',type:'coaching',
    city:null,area:null,state:null,address:null,pincode:null,
    status:null,repName:'Synthetic Rep',
    totalVisits:0,totalCalls:0,
    firstVisitDate:null,firstCheckinAt:null,
    firstCheckinArea:null,firstCheckinLat:null,firstCheckinLng:null,
    lastVisitDate:null,lastCheckoutAt:null,
    lastCheckoutArea:null,lastCheckoutLat:null,lastCheckoutLng:null,
    durationMinutes:0,sessionsCompleted:0,campusVisitsCompleted:0,
    studentsParticipated:0,lastPurpose:null,
    nextFollowUpDate:null,lastRemarks:null,
    openTotal:0,closedTotal:0,followUpsOwned:0,followUpsPending:0,meetingsCompleted:0,
  },
];

describe('visit-level export shape and parity',() => {
  beforeEach(() => { vi.resetAllMocks(); exportMocks.book.mockReturnValue(new Uint8Array([1])); });
  it('exports every visit and a Total row that equals the status totals on screen',() => {
    const sheet = statusActivitySheetRows(statuses,visits);
    expect(sheet).toHaveLength(visits.length+2);
    // Parity: each status column in the file sums to the number the table
    // shows for that status over the same filter.
    for (const status of statuses) {
      const index = sheet[0].indexOf(status.status);
      expect(index).toBeGreaterThan(-1);
      const fileSum = sheet.slice(1,-1)
        .reduce((sum,row) => sum + Number(row[index] ?? 0),0);
      expect(fileSum).toBe(statusTotals.byStatus[status.status as keyof typeof statusTotals.byStatus]);
      expect(sheet.at(-1)?.[index]).toBe(fileSum);
    }
    expect(sheet[1].slice(3,13)).toEqual([
      'First meeting','1 Oct 2026','1 Oct 2026','10:30','1 Oct 2026','11:55','1h 25m',
      'Synthetic Area','First meeting done','Call',
    ]);
    expect(sheet[1].slice(13,16)).toEqual(['5 Oct 2026',2,1]);
  });
  it('asks the admin model for every matching visit and writes its exact sheet',async () => {
    exportMocks.statusModel.mockResolvedValue({ok:true,model:{rows:[],statuses,range:{from:'2026-10-01',to:'2026-10-02'},
      rangeActive:true,sort:{key:'institute',dir:'asc'},totalInstitutes:1,totals:statusTotals,
      visits,visitCount:2,page:1,pages:1}});
    const result = await buildInstituteStatusActivityExport({range:{from:'2026-10-01',to:'2026-10-02'}});
    expect(result.ok).toBe(true);
    expect(exportMocks.statusModel).toHaveBeenCalledWith(expect.objectContaining({allRows:true,page:undefined}));
    const sheet = exportMocks.book.mock.calls[0][0] as {rows:unknown[][]};
    expect(sheet.rows).toHaveLength(visits.length+2);
    expect(sheet.rows.at(-1)).toEqual([
      'Total',...Array(13).fill(null),3,1,1,1,0,null,null,1,
    ]);
    expect(sheet.rows[0].slice(-6)).toEqual([
      'First meeting done','RSVP received','Other / inactive status','Follow-up Date','Follow-up Time (IST)','Follow-up Created',
    ]);
  });
  it('counts an inactive or unset status in Other for three filters, so the columns equal the visits',() => {
    const otherVisit = {institute:'Synthetic Institute',member:'Synthetic Rep',activity:'meeting',
      meetingPurpose:null,date:'2026-10-03',status:'Retired status',nextAction:null,
      nextActionDate:null,totalFollowUps:0,openFollowUps:0,checkinAt:null,checkoutAt:null,location:null,
      followUpDate:null,followUpTime:null,followUpCreated:false};
    const all = [...visits,otherVisit];
    const filters = {
      fullRange: all,
      oneRep: all.filter((visit) => visit.member === 'Synthetic Rep'),
      oneInstitute: all.filter((visit) => visit.institute === 'Synthetic Institute'),
    };
    for (const filtered of Object.values(filters)) {
      const sheet = statusActivitySheetRows(statuses,filtered);
      const firstStatus = sheet[0].indexOf(statuses[0].status);
      const otherIndex = sheet[0].indexOf('Other / inactive status');
      const body = sheet.slice(1,-1);
      const statusColumnSum = body.reduce<number>((sum,row) =>
        sum + row.slice(firstStatus,otherIndex+1)
          .reduce<number>((n,cell) => n + Number(cell ?? 0),0),0);
      expect(statusColumnSum).toBe(body.length);
      expect(sheet.at(-1)?.[otherIndex]).toBe(
        filtered.filter((visit) => !statuses.some((status) => status.status === visit.status)).length,
      );
    }
  });
  it('writes the client twenty columns, in order, and nothing before them',() => {
    const sheet = repActivityReportSheetRows(reportRows);
    expect(sheet[0].slice(0,20)).toEqual([
      'Representative Name','Institute Name','Institute Type','Institute Location',
      'Total Visits','Total Calls','First Visit Date','First Check-in Time',
      'First Check-in Location','Last Visit Date','Last Check-out Time',
      'Last Check-out Location','Total Visit Duration','Total Sessions Conducted',
      'Total Campus Visits','Total Students Participated','Current Institute Status',
      'Last Activity Purpose','Next Follow-up Date','Last Remarks',
    ]);
    // No Campus column anywhere, at any spelling. The guardrail is explicit.
    expect(sheet[0].some((cell) => String(cell).toLowerCase().includes('campus') &&
      !String(cell).toLowerCase().includes('campus visits'))).toBe(false);
    // One row per institute: two institutes, a header and a Total.
    expect(sheet).toHaveLength(reportRows.length+2);
  });

  /*
   * ⚠ THE REGRESSION TEST FOR THE EXPORT THIS REPLACES. A rep has been
   * downloading Open / Closed / the two follow-up counts / Meetings completed
   * for months; the brief says the twenty columns come WITH whatever the file
   * already carried, so these five must still be there and still hold the same
   * numbers. Institute, Type, Location and Status were the other four of that
   * nine and are columns 2, 3, 4 and 17 above.
   */
  it('still carries every column the nine-column export had',() => {
    const sheet = repActivityReportSheetRows(reportRows);
    expect(sheet[0].slice(20)).toEqual([
      'Open','Closed','Follow-ups owned','Follow-ups pending','Meetings completed',
    ]);
    expect(sheet[1].slice(20)).toEqual([1,0,3,1,2]);
    expect(sheet[1][1]).toBe('Synthetic Institute');
    expect(sheet[1][2]).toBe('School');
    expect(sheet[1][16]).toBe('First meeting done');
    // The Total row sums the body, so it is a check on the rows above it.
    expect(sheet.at(-1)?.slice(20)).toEqual([1,0,3,1,2]);
  });

  it('prints "Not Recorded" for an absence and 0 for a real zero',() => {
    const sheet = repActivityReportSheetRows(reportRows);
    const untouched = sheet[2];
    // Absences: no address, no check-in, no check-out, no position either end,
    // no purpose, no follow-up, no remark.
    expect(untouched[3]).toBe('Not Recorded');
    expect(untouched[6]).toBe('Not Recorded');
    expect(untouched[7]).toBe('Not Recorded');
    expect(untouched[8]).toBe('Not Recorded');
    expect(untouched[9]).toBe('Not Recorded');
    expect(untouched[10]).toBe('Not Recorded');
    expect(untouched[11]).toBe('Not Recorded');
    expect(untouched[17]).toBe('Not Recorded');
    expect(untouched[18]).toBe('Not Recorded');
    expect(untouched[19]).toBe('Not Recorded');
    // Real zeros stay numbers: visits, calls, sessions, campus visits, students.
    expect(untouched[4]).toBe(0);
    expect(untouched[5]).toBe(0);
    expect(untouched[13]).toBe(0);
    expect(untouched[14]).toBe(0);
    expect(untouched[15]).toBe(0);
    // A duration of nought is a sum that came to nothing, not a missing figure.
    expect(untouched[12]).toEqual({value:0,format:'duration'});
  });

  it('writes dates, times and durations as real Excel values in IST',() => {
    const sheet = repActivityReportSheetRows(reportRows);
    const visited = sheet[1];
    // 1 Oct 2026 as Excel's day number.
    expect(visited[6]).toEqual({value:46296,format:'date'});
    // 05:00Z is 10:30 IST — a fraction of a day, not the string "10:30".
    expect(visited[7]).toEqual({value:630/1440,format:'time'});
    // 12:25Z is 17:55 IST.
    expect(visited[10]).toEqual({value:1075/1440,format:'time'});
    // 2h 25m, summable: the Total row of one institute is that same figure.
    expect(visited[12]).toEqual({value:145/1440,format:'duration'});
    expect(sheet.at(-1)?.[12]).toEqual({value:145/1440,format:'duration'});
    expect(visited[18]).toEqual({value:46304,format:'date'});
  });

  /*
   * The captured position is the coordinates plus an area name WHEN THE CACHE
   * HAS ONE — never the institute's registered address, which is column 4 and
   * describes a building on a form rather than the ground the phone stood on.
   */
  it('prints a captured position as area and coordinates, never the address',() => {
    const sheet = repActivityReportSheetRows(reportRows);
    expect(sheet[1][8]).toBe('Salt Lake (22.5726, 88.3639)');
    // No cached area: the coordinates alone, which were always the record.
    expect(sheet[1][11]).toBe('22.5726, 88.3639');
    expect(sheet[1][3]).toBe('12 Synthetic Road, Salt Lake, Kolkata, West Bengal, 700091');
    expect(String(sheet[1][8])).not.toContain('Synthetic Road');
  });
  it('matches R7 columns and never manufactures missing times or locations',() => {
    const sheet = presenceSheetRows(rows);
    expect(sheet[0]).toHaveLength(9);
    expect(sheet[1].slice(1,4)).toEqual(['Not recorded','Not recorded','—']);
    expect(sheet.at(-1)?.slice(4)).toEqual(sheet[1].slice(4));
  });
  it('exports every rep/presence row too, never one page',async () => {
    exportMocks.model.mockResolvedValue({ok:true,model:{rows,range:{from:'2026-10-01',to:'2026-10-02'},
      rangeActive:true,sort:{key:'institute',dir:'asc'},totalInstitutes:1,reconciliationFailed:false,
      page:2,pages:9,totals:{byActivity:sqlTotals,totalActivities:1,meetingsCompleted:2,followUpsOwned:3,
        followUpsPending:1,totalVisits:1}}});
    const result = await buildInstituteActivityExport({view:'presence',range:{from:'2026-10-01',to:'2026-10-02'},page:'2'});
    expect(result.ok).toBe(true);
    expect(exportMocks.model).toHaveBeenCalledWith(expect.objectContaining({allRows:true,page:undefined}));
  });
  it('writes the rep export as one row per institute, not one per visit',async () => {
    exportMocks.model.mockResolvedValue({ok:true,model:{rows,statuses,visits,visitCount:2,reportRows,
      range:{from:'2026-10-01',to:'2026-10-02'},rangeActive:true,
      sort:{key:'institute',dir:'asc'},totalInstitutes:1,reconciliationFailed:false,
      page:1,pages:1,totals:{byActivity:sqlTotals,totalActivities:2,meetingsCompleted:2,
        followUpsOwned:1,followUpsPending:1,totalVisits:2}}});
    const result = await buildInstituteActivityExport({view:'rep',range:{from:'2026-10-01',to:'2026-10-02'}});
    expect(result.ok).toBe(true);
    const sheet = exportMocks.book.mock.calls[0][0] as {rows:unknown[][]};
    // ⚠ THE CONSOLIDATED PAYLOAD, NOT `rows`. The model carries two visits for
    // one institute and a paged `rows` of its own; the file is neither.
    expect(sheet.rows).toEqual(repActivityReportSheetRows(reportRows));
    expect(sheet.rows).toHaveLength(reportRows.length+2);
  });

  /**
   * §6, and all four of its requirements in one place — the brief asks for a
   * frozen header, a filterable header, real formats and fitted widths, and
   * three of those are properties of the SHEET rather than of a cell.
   */
  it('freezes the header, filters it, and fits the columns',async () => {
    exportMocks.model.mockResolvedValue({ok:true,model:{rows,statuses,visits:[],visitCount:0,reportRows,
      range:{from:'2026-10-01',to:'2026-10-31'},rangeActive:true,
      sort:{key:'institute',dir:'asc'},totalInstitutes:2,reconciliationFailed:false,
      page:1,pages:1,totals:{byActivity:sqlTotals,totalActivities:0,meetingsCompleted:0,
        followUpsOwned:0,followUpsPending:0,totalVisits:0}}});
    await buildInstituteActivityExport({view:'rep',range:{from:'2026-10-01',to:'2026-10-31'}});
    const sheet = exportMocks.book.mock.calls[0][0] as {
      rows:unknown[][];freezeRows:number;boldRows:number[];widths:number[];
      autoFilter:{fromRow:number;toRow:number;fromCol:number;toCol:number};
    };
    expect(sheet.freezeRows).toBe(1);
    expect(sheet.autoFilter.fromRow).toBe(0);
    /*
     * ⚠ THE FILTER STOPS ONE ROW SHORT OF THE GRID. Excel filters every row
     * inside the ref, so a Total row inside it is hidden the moment a reader
     * narrows anything and sorted in among the institutes when they sort.
     */
    expect(sheet.autoFilter.toRow).toBe(sheet.rows.length-2);
    expect(sheet.autoFilter.toCol).toBe(sheet.rows[0].length-1);
    expect(sheet.widths).toHaveLength(sheet.rows[0].length);
    // Fitted, not uniform: the remark column is wider than "Total Calls".
    expect(sheet.widths[19]).toBeGreaterThan(sheet.widths[5]);
  });

  it('asks SQL for one institute when one is chosen, and never for a member',async () => {
    exportMocks.model.mockResolvedValue({ok:true,model:{rows,statuses,visits:[],visitCount:0,reportRows,
      range:{from:'2026-10-01',to:'2026-10-31'},rangeActive:true,
      sort:{key:'institute',dir:'asc'},totalInstitutes:1,reconciliationFailed:false,
      page:1,pages:1,totals:{byActivity:sqlTotals,totalActivities:0,meetingsCompleted:0,
        followUpsOwned:0,followUpsPending:0,totalVisits:0}}});
    await buildInstituteActivityExport({view:'rep',institute:'inst-1',
      range:{from:'2026-10-01',to:'2026-10-31'}});
    expect(exportMocks.model).toHaveBeenCalledWith(
      expect.objectContaining({institute:'inst-1',allRows:true,page:undefined}),
    );
    expect(exportMocks.model.mock.calls[0][0]).not.toHaveProperty('member');
  });
  it('preserves every filter in export URLs; page is not part of the file',() => {
    const href = instituteActivityExportHref({range:{from:'2026-10-01',to:'2026-10-23'},sortKey:'status:RSVP received',sortDir:'desc',search:'Synthetic',member:'rep-id',campus:'campus-id'});
    const params = new URL(href,'http://localhost').searchParams;
    expect(Object.fromEntries(params)).toEqual({from:'2026-10-01',to:'2026-10-23',sort:'status:RSVP received',dir:'desc',q:'Synthetic',member:'rep-id',campus:'campus-id'});
    const sort = instituteActivitySortHref({key:'total_visits',currentKey:'institute',currentDir:'asc',range:{},basePath:'/institutes',extraParams:{view:'activity',q:'Synthetic',member:'rep-id'}});
    expect(sort).toContain('view=activity');
    expect(sort).toContain('q=Synthetic');
    expect(sort).toContain('member=rep-id');
    expect(sort).not.toContain('page=');
  });
});

describe('the export range guard',() => {
  it('requires both dates',() => {
    expect(instituteActivityExportRangeProblem({})).toBe('Choose a From and To date for the Excel export.');
    expect(instituteActivityExportRangeProblem({from:'2026-10-01'})).toBe('Choose a From and To date for the Excel export.');
  });
  it('accepts 31 inclusive days and refuses 32',() => {
    expect(instituteActivityExportRangeProblem({from:'2026-10-01',to:'2026-10-31'})).toBeNull();
    expect(instituteActivityExportRangeProblem({from:'2026-10-01',to:'2026-11-01'}))
      .toBe('Choose a date range of 31 days or fewer for the Excel export.');
  });
  it('refuses a backwards range',() => {
    expect(instituteActivityExportRangeProblem({from:'2026-10-02',to:'2026-10-01'}))
      .toBe('The To date must not be before the From date.');
  });
});
