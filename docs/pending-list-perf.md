# /pending's open-institutes list at team scale

The measurement record behind **migration 0091** and the `getOpenFollowUps()`
change. Everything here was measured on a seeded local database, as the roles
named, **under RLS**, with `statement_timeout = 8s` — the hosted value for the
`authenticated` role, confirmed on the local instance's own `pg_roles`.

## The symptom

On `/pending` an admin got the follow-up **cards** and no **list**: the cards
read `follow_up_tasks` (one table, indexed) and loaded; the inline "still open"
list read `audit_open_follow_ups` and did not. A rep's `/pending` was fine.

## The cause, and it was not the row count

`audit_open_follow_ups` (0073) asks each institute whether either of its two
tracks is open by calling `public.institute_status_is_open()` and
`public.call_status_is_open()`. Both are `language sql stable` with
`set search_path = ''`, and **a SQL function carrying a SET clause cannot be
inlined** — a hard planner restriction, not a cost decision. So each call is a
real function invocation that runs its own query against the vocabulary table;
each of those applies that table's RLS policy (campus-scoped since 0065/0086,
so `my_campus()` or `supervises()` runs inside it); and each `..._is_open()`
first calls `..._category()`, a second un-inlinable function.

The view makes **six** such calls per institute — three per track: once in the
`is_open` output and twice in the governing-track `CASE` — and the attribution
lateral's union re-evaluates that `CASE` once per branch on top.

A rep was never affected because RLS narrows `institutes` to one campus
**before** the open test runs, so a rep paid for a hundred rows where an admin
paid for thousands.

The 8s cancel landed here, which is the diagnosis in one stack:

```
ERROR:  canceling statement due to statement timeout
CONTEXT:  SQL function "my_campus" during startup
          SQL function "call_status_category" during startup
          SQL function "call_status_is_open" statement 1
```

### The cost, isolated

`select count(*) from institutes` as an admin, 3200 rows, each variation adding
one thing:

| what the scan filter does | time |
| --- | --- |
| RLS only (`supervises(registered_by)` per row) | **185 ms** |
| RLS + the two `..._is_open()` function calls | **1321 ms** |
| RLS + the same question as a vocabulary membership subquery | **146 ms** |
| RLS + the same question as a left join on the vocabularies | **153 ms** |

So ~1.14 s of a 2.7 s query was two function calls per row, at the scan alone —
before the `CASE` re-evaluated them four more times per open institute.

## The fix

1. **Code — the list stopped counting.** It ran a `count:'exact'` head request
   and then the page. PostgREST counts by running the query again without the
   LIMIT, so an exact total meant materialising every open institute in the
   team a second time to learn a number rendered as "N open institutes". The
   list now asks for **one row more than it shows** (`.range(from, from + 50)`,
   inclusive) and reports `hasNext`. An exact total is still available behind
   `withTotal`, which `/team/[memberId]` passes — that call is filtered to one
   `owner`, which is the case where counting is cheap.
2. **Migration 0091 — the view reads the category by join.** The two
   vocabularies are left-joined (ten rows, hashed once) and the three readings
   of "is it open" become plain boolean comparisons. The two `max()` probes also
   moved into the governing `CASE`'s `else` arm, where only "both tracks open,
   or neither" reaches them.
3. **Migration 0091 — three indexes.** Honestly: **adding them alone moved
   nothing** (see below). They are kept because once the function calls are gone
   they are what the remaining work consists of.
4. **Code — a failed list degrades.** It used to render an `ErrorState` where
   the whole section had been. The cards above it carry the real totals and each
   still opens its own filtered list, so the notice now says which part is
   missing and that the numbers above are still good.

## Before / after

Five runs each, median reported, same database, same roles, under RLS.
"Cancelled" means the hosted 8s `authenticated` timeout fired.

### Scale A — 3200 institutes, 1012 open, 11.7k visits, 4.5k follow-up tasks

| call shape | 0073 view | +indexes only | 0091 view |
| --- | --- | --- | --- |
| `count:'exact'`, admin | 2793 ms | 3062 ms | **254 ms** |
| ordered 50-row page, admin | 2735 ms | 2769 ms | **251 ms** |
| page, team lead | 1363 ms | — | **211 ms** |
| page, rep | 266 ms | — | **176 ms** |
| `owner` filter (`/team/[memberId]`) | 89 ms | — | **11 ms** |
| `instituteId` filter (`/institutes/[id]`) | 2.4 ms | — | **1.4 ms** |

The middle column is the honest answer to "will indexes fix it": no. The
lookups were never the bottleneck.

### Scale B — 9600 institutes, 3030 open, 29k visits, 9.6k follow-up tasks

| call shape | 0073 view | 0091 view |
| --- | --- | --- |
| `count:'exact'`, admin | **CANCELLED at 8.0 s** | **749 ms** |
| ordered 50-row page, admin | **CANCELLED at 8.0 s** | **723 ms** |
| page, team lead | 3905 ms | **626 ms** |
| page, rep | 713 ms | **475 ms** |
| `owner` filter | 268 ms | **29 ms** |
| `instituteId` filter | 2.1 ms | **1.5 ms** |

(With `statement_timeout = 0` the two cancelled statements complete in
8126 ms / 8049 ms, which is where the 11× figures come from.)

**What the page costs end to end.** Today, two statements: 8126 + 8049 ms, both
cancelled. After, one statement: **723 ms** — about 9% of the timeout, and
roughly 22× less database work than the two statements it replaces.

A team lead at 3905 ms is worth noting separately: not yet failing, but halfway
to it, and on the same curve.

## The plans

Scale A, admin, `count(*)` over the view. Before — the whole cost is in the
`institutes` filter and the attribution lateral, and both are function calls:

```
Aggregate (actual time=2734.646..2734.649 rows=1 loops=1)
  Buffers: shared hit=239501
  ->  Seq Scan on institutes i (actual time=3.436..1306.181 rows=1012 loops=1)
        Filter: ((deleted_at IS NULL) AND supervises(registered_by)
                 AND (COALESCE(institute_status_is_open(status), false)
                   OR COALESCE(call_status_is_open(call_status), false)))
        Rows Removed by Filter: 2188
        Buffers: shared hit=112011           <-- 112k buffer hits, 3200-row table
  ->  Aggregate (actual time=0.202..0.202 rows=1 loops=1012)   <-- lv, every row
  ->  Aggregate (actual time=0.113..0.113 rows=1 loops=1012)   <-- lc, every row
  ->  Limit (actual time=1.092..1.093 rows=1 loops=1012)       <-- attribution
Execution Time: 2734.862 ms
```

After:

```
Aggregate (actual time=251.920..251.926 rows=1 loops=1)
  Buffers: shared hit=20092 read=121
  ->  Hash Left Join (actual time=0.546..147.994 rows=1012 loops=1)
        Hash Cond: (i.status = vs.status)
        Filter: (COALESCE((vs.category = 'open'), false)
              OR COALESCE((cs.category = 'open'), false))
        ->  Seq Scan on institutes i (actual time=0.281..144.863 rows=3200 loops=1)
              Filter: ((deleted_at IS NULL) AND supervises(registered_by))
        ->  Memoize (Cache Key: i.call_status; Hits: 3189  Misses: 11)
        ->  Hash -> Seq Scan on institute_statuses vs (rows=10 loops=1)
  ->  InitPlan 15  (actual time=0.322..0.323 rows=1 loops=93)   <-- lazy: 93 of 1012
  ->  Index Only Scan using follow_up_tasks_call_institute_recent (Heap Fetches: 0)
  ->  Index Scan using visits_institute_status_recent
Execution Time: 252.300 ms
```

Three things to read off it: the `institutes` filter is down to **145 ms**,
which is the `supervises()` RLS cost and the floor for this query; the vocabulary
lookups are hashed/memoized to nothing (11 misses out of 3200); and the
governing-track probes run **93 times instead of 1012**, which is the `CASE`
short-circuit working.

Buffer hits fall from 239,501 to 20,092 — a twelvefold drop in pages touched,
which is the part that matters most on a shared instance whose cache is not this
fixture's.

## Correctness

The rewrite was verified before it was measured, and the migration re-verifies
it on apply:

* **Row-for-row equality with 0073's view**, `EXCEPT ALL` in both directions,
  as an **admin** (3200 rows / 1012 open), a **team lead** (1386 / 446) and a
  **rep** (106 / 33) — the three RLS shapes. Zero rows differed in any
  direction. The column list and types are identical by `information_schema`.
* **0091 section 3d** compares the rewritten `is_open` against
  `institute_status_is_open()` / `call_status_is_open()` over every live
  institute and refuses to commit on a single disagreement; 3e then refuses to
  leave either function name back in the view definition.
* `coalesce(..., false)` is kept on both sides, because 0010 is explicit that a
  null status is "no status yet" and must not read as closed.
* The vocabulary join is only safe because `institute_statuses.status` and
  `call_statuses.status` are unique (both are FK targets). 0091 asserts that
  rather than assuming it — a duplicate catalogue row would **double** every
  institute holding that status, and the symptom would be a doubled list, not
  an error.

## Round-trip

`0091` and `0091_..._down` were applied, rolled back and re-applied on the local
database; both are idempotent and both proof blocks pass. No data change.

## Smoke

Dev server against local Supabase at scale B:

* **Admin** `/pending` — cards 2832 / 2832 / 6830, list renders, header reads
  "50 open institutes · page 1" with a Next link; `?page=2` reads "page 2" with
  Previous and Next.
* **`?page=900`** — "Nothing on this page." plus a "Back to the first page"
  link, because `auditPeek` cannot clamp to a last page without a total.
* **Rep** `/pending` — unchanged: its own cards, "Due today", and
  "50 open institutes · page 1".
* **Degradation** — with `select` revoked from `authenticated` on the view, the
  page rendered the cards, their totals, the drill-down links and
  "Missed in the last 30 days", with "We could not load the list of open
  institutes. The totals above are still accurate — try again in a moment." and
  a Try again link where the list would be. Nothing blanked.
