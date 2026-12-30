@AGENTS.md

# KUbeats

"For a smarter KU." Mobile-first field reporting for an education sales team. Reps log activity
against registered institutes; admins oversee the whole team.

## The prototype is a behaviour reference, not a visual one

`docs/field-ops-demo.tsx` is the validated click-through prototype. Match it for
**behaviour, field names and flows only** — activity keys, the weekly metric
set, the "open for today" meeting gate, the Set → Done lifecycle, the follow-up
visibility rules.

The prototype's **weekly lock** is one of these again. Stage 2 of the redesign
ended weekly commitments entirely; the client's own spec put them back, so the
eight numbers, the submit-and-lock and the admin reopen are all live (see below
and `docs/flow-redesign-plan.md`). What did NOT come back is the daily target.

**Do not copy its visuals.** Its cream/teal/gold palette and Fraunces serif are
not our design. The UI is specified below and nowhere else.

## Design & UI (our own — do NOT copy the prototype's visuals)

Clean, modern, mobile-first utility app.

- Component library: shadcn/ui (Tailwind + Radix; accessible by default;
  components live in the repo).
- Font: Inter via next/font (no serif; do not use Fraunces).
- Palette: white surfaces on a light slate background; one primary brand colour
  (indigo); slate neutrals. Semantic status colours used consistently:
  green = done/achieved, amber = scheduled/in-progress, red = pending/overdue,
  slate = neutral.
- Layout: mobile-first, single-column, max-width container centred on desktop;
  primary navigation as a thumb-reachable bottom bar; minimum 44px tap targets;
  generous spacing.
- Every screen has clear loading, empty, and error states. Dark mode is out of
  scope for v1.
- The nine institute status badges and the target-progress bars are colour-coded
  per the semantic palette above. Badge colour tracks the outcome, not the
  open/closed category — "First meeting done" is green and still open.

### Screen ownership

A rep has six screens: Dashboard, Institutes, Log Visit, Pending, Targets
and Materials. An admin has a workspace instead — Overview, Review, Assign, Team,
Institutes, Settings — plus Data and Manage materials, which are deliberately
off the bar and reached from Settings or Overview.

This said "six screens, and no others" through Phase 9, when a rep had five and
`/materials` did not exist. It is a statement about restraint, not a hard count:
a new tab has to earn its place in a thumb-reachable bar, which is why the two
admin tools that get used a few times a year are one tap deeper instead.

**The Dashboard owns the daily-plan create-and-track flow.** There is no Daily
tab. On the Dashboard a rep adds today's planned visits (institute + purpose
from the admin-managed purposes list), sees each entry's held / not-held state,
and moves from an unheld entry into Log Visit.

This is load-bearing, not a layout preference: the meeting gate (rule 2) checks
a visit against that member's `daily_plans` rows for that date, so a meeting
cannot be logged at all unless the Dashboard flow put it on the plan first.

**An institute may be visited more than once in a day, and each visit is its own
plan row.** Migration 0033 drops `daily_plans_unique_per_day` — the
`unique (member, date, institute_id)` from 0001 that made "one institute, one
visit per day" true. A morning meeting and an afternoon session at one school
are now two rows, two check-ins and two visits, and the Dashboard numbers them
"visit 1 of 2" so two otherwise identical entries can be told apart.

**What did NOT relax is FO013**, and the two are separate rules that only looked
like one. A rep still holds **one open visit at a time**: the guarantee is the
partial unique index `daily_plans_one_open_visit`, keyed on `(member)` alone and
partial on the open predicate, so it reads neither the date nor the institute.
Finish one before checking in anywhere else — including at the same institute.
0033's assertion block checks that index is still there *and* still unique,
because taking it out by accident is the one way this change could go wrong.

Three consequences worth knowing before touching any of it:

- **`addToDailyPlan`, `assignVisit` and `startFollowUp` insert, they do not
  upsert.** `onConflict: "member,date,institute_id"` names a constraint that no
  longer exists, and PostgREST answers 42P10 when it cannot find one. **So the
  code ships BEFORE the migration** — the reverse of 0027, and the reverse of
  the usual advice.
- **`visits.daily_plan_id` is written by `log_visit()` now**, not only by
  `close_visit()`. `getUnreportedVisitFor()` was keyed on
  `(member, date, institute_id)` *because* the link did not exist until the
  report was filed; that triple no longer identifies an arrival, so the link had
  to move earlier. Same signature, no second overload — 0015's drop-block and
  0026's `count(*) = 1` both still hold.
- **The weekly Meetings figure can legitimately rise.** Rule 7 counts
  `daily_plans where meetings_actual = 1`, and one row per institute per day
  used to cap that at one meeting per school per day. `institutesCovered` in the
  activity report is a distinct count of institutes and does not move.

**A purpose is admin-managed; an activity is not, and the asymmetry is
arithmetic.** Two requests that sound identical get opposite answers, and this
is the one paragraph to read before touching either:

- **`activity` is six values and stays six.** Seven of the eight weekly metrics
  are counted by `(activity, lifecycle_status)` and `public.targets` has one
  integer column per metric, so a seventh activity would be a metric with no
  column, no row on the Targets screen and no place in `tallyVisitMetrics()` —
  invisible in every total, which is worse than not existing.
- **`public.purposes` is the admin-managed layer on top**, and since migrations
  0024 and 0025 each row DECLARES what the visit will be: `activity` (which of
  the six, NOT NULL) and `lifecycle` (Set/Done, or null). An admin may add as
  many purposes as they like; the arithmetic underneath never moves.

**Stage 3 deleted Log Visit's Activity selector.** The rep never picks an
activity — it is derived from the purpose they planned under, through
`daily_plans.purpose_id` → `purposes`. What the selector used to feed, it still
feeds: `log_visit()` gets the same `p_activity`, so the meeting gate, Rule 3's
CHECK and Rule 7's counting are untouched — only the value's SOURCE moved.
`lifecycle` is what tells "Fix a session" from "Complete a session", both of
which map to `session`; without it Sessions Set and Sessions Done would be
indistinguishable.

**A one-shot purpose carries lifecycle NULL, and that is not a preference.**
`visits_lifecycle_matches_activity` (0001) refuses a lifecycle on anything that
is not a session or a campus visit, so "First meeting", "Other", "Follow-up",
Olympiad, Application and Admissions are all null.
`purposes_lifecycle_matches_activity` (0025) is that same CASE expression
written against purposes, so the two tables cannot disagree, and
`plannedActivityIsValid()` asks the same question in TypeScript before a rep is
walked into a visit that could not be saved.

**A metric with no purpose behind it cannot be earned**, and would fail
silently — a week's numbers simply come in flat. 0025's assertion block walks
all eight metrics against the live table and refuses to apply if any has no
active purpose feeding it; `purpose-activity.test.ts` checks the other half,
that what the app derives is a shape Rule 7 can count.

**Retire a purpose, never delete one.** `purposes.is_active` (0025) takes it out
of the picker while keeping it readable, because every plan row that references
it still needs its mapping to resolve. Deleting one strands that plan — with the
selector gone there is no by-hand fallback — so `/log` catches it and sends the
rep back to re-plan rather than showing a form the database would refuse.

It replaces `PURPOSE_ACTIVITY`, a hard-coded map from four purpose LABELS whose
own comment named the weakness: renaming a purpose in Settings silently dropped
it out. The mapping travels on the row now. `purposes_activity_valid` and
`visits_activity_valid` are two hand-written copies of one vocabulary, and
0024's assertion block compares them and refuses to leave them disagreeing —
the same guard, for the same reason, as 0010's for statuses.

**Adding a purpose is choosing a metric**, so `PurposesPanel`'s activity picker
mounts EMPTY and is required. A picker pre-set to "Meeting" would let an admin
add a session purpose that silently counts as a meeting for ever.

**A rep commits to a week, and to nothing else.** Stage 2 of the redesign
(`docs/flow-redesign-plan.md`, changes 3 and 4) removed commitment altogether;
the client's authoritative spec restored half of it. The two halves went
different ways and they are not symmetrical:

- The **daily** target is gone and is not coming back. It was found to be the
  daily plan wearing a second name — both were exactly institute + purpose — so
  it was merged into the Dashboard flow above. There is still no Daily tab and
  no daily target. Rebuilding one would put a second writer in front of the
  `daily_plans` row rule 2 checks, which is the thing screen ownership exists to
  prevent.
- The **weekly** target is back, whole: a rep sets the eight metric targets on
  `/targets`, saves a draft or submits, a submitted week locks, and only an
  admin can reopen it. Rule 6 is reachable from the app again rather than merely
  installed. The tab is labelled "Targets" again to match.

**The two screens show one thing, not two.** Achieved-vs-target IS the "what you
did this week" count — the achieved figure is the numerator — so there is no
separate read-only block anywhere. A metric with a target gets a bar; a metric
with none still shows its count rather than being replaced by an instruction to
go and set numbers, which is the one place `MetricRow` improves on the
pre-stage-2 original.

Rule 7's sourcing is untouched throughout: **Meetings** come from `daily_plans`
where `meetings_actual = 1`, the other seven from `visits`, both counted by
`date` over the week's range with its deliberate Sunday end.

`public.targets` needed **no migration** for any of this — table, columns, rows,
RLS, both CHECKs and the `enforce_target_lock` trigger were all still there,
which was the entire point of retiring the feature from the app rather than from
the schema. 0021 is comment-only and optional: it retracts the "DORMANT" notice
0017 wrote onto the table, which would otherwise now be a lie. `period` still
accepts `daily` and `monthly` and the app writes only `weekly`, so the rows
committed under the old periods stay readable and unoffered — the same
asymmetry, pointing the other way.

### How that maps to the code

Tokens live in `src/app/globals.css`. Use the semantic utilities rather than
raw Tailwind colours, so a palette change stays in one file:

| Intent | Utilities |
| --- | --- |
| Page background | `bg-background` (light slate) |
| Card / surface | `bg-card` (white) |
| Brand | `bg-primary`, `text-primary`, `ring-ring` (indigo) |
| Secondary text | `text-muted-foreground` |
| Done / achieved | `bg-success`, `<Badge variant="success">` |
| Scheduled / in progress | `bg-warning`, `<Badge variant="warning">` |
| Pending / overdue | `bg-danger`, `<Badge variant="danger">` |
| No status yet | `bg-neutral`, `<Badge variant="neutral">` |

Each status has a solid pair (`--success` / `--success-foreground`) for fills
and progress bars, and a `subtle` pair (`--success-subtle` /
`--success-subtle-foreground`) for tinted badges with accessible dark text.

`<Progress indicatorClassName="bg-success" />` colours a target bar.

Dark mode: `@custom-variant dark` is defined but no `.dark` palette exists, so
`dark:` utilities inside shadcn components never fire. Adding a `.dark { … }`
block in `globals.css` is the extension point if v2 wants it.

## The public surface is three things, and nothing else

KUbeats is a private tool. Exactly three paths answer a stranger:
**`/login`**, **`/privacy`**, and **`/.well-known/security.txt`**. Everything
else redirects to `/login` for anyone without a session.

**Two more joined this list for IQ6 (password reset by email), and neither
weakens it.** `/forgot-password` and `/reset-password` are in `PUBLIC_PATHS`
because the whole point of a reset flow is reaching it WITHOUT a session — a
signed-out rep who forgot their password is exactly who needs it. Neither
leaks anything a stranger could not already infer: the request form answers
identically whether or not the email is registered (`requestPasswordReset()`
in `auth-actions.ts`), and the reset page requires the actual emailed link's
recovery session to do anything, which `updateAccountPassword()` checks before
touching a password. The three-path count above is the STRANGER's surface, not
the signed-out one — these two are reachable signed-out but have nothing to
show a stranger who did not arrive holding a valid, single-use token.

- **`PUBLIC_PATHS` and `AUTH_PATHS` in `src/lib/nav.ts` are two lists on
  purpose**, and collapsing them back into one is the mistake to avoid. Public
  means "reachable with no session"; auth means "and a signed-in user is
  bounced off it". `/login` is both. `/privacy` is only the first, because a rep
  who wants to know what is recorded about them must be able to read it while
  logged in. `/forgot-password` and `/reset-password` are the same shape as
  `/privacy`: public but not an auth path, because the reset page's whole job
  starts the instant the emailed link hands the browser a session — an auth
  path would bounce that same request to "/" before the new-password form ever
  rendered. The `nav.test.ts` suite asserts the containment and the asymmetry.
- **`robots.ts` is a Route Handler, so `proxy.ts`'s matcher must exclude
  `robots.txt`** or the signed-out redirect hands a crawler the login page and
  the file might as well not exist. Same trap `manifest.webmanifest` already
  documents there.
- **`X-Robots-Tag: noindex, nofollow`** rides on every response from
  `next.config.ts`. robots.txt asks a crawler not to FETCH; the header tells it
  not to INDEX. Both, deliberately — `src/app/robots.ts` explains the
  interaction and why a private app takes belt and braces.
- **Neither is a security control.** The boundary is `proxy.ts`, the `(app)`
  layout's own server-side check, and RLS.
- **`/api/*` is a fourth surface and is NOT behind the page gate.** `proxy.ts`
  returns early for it, so every route under it authenticates itself or it is
  public. `/api/health` is the worked example and it answers twice: a static
  `{"ok":true}` to anyone, and — only to a caller presenting
  `HEALTH_CHECK_TOKEN` as `x-health-token` — a real database check, plus the
  **commit the bundle was built from**. The split is the pen-test F2 finding: an
  anonymous caller must not be able to spend database quota or learn whether
  Postgres is up, and need not learn which commit to go and read either.
  The SHA is what makes "has the new build gone out?" a one-line check, and it
  is needed because every screen the current rework changes sits behind auth —
  two consecutive builds are otherwise indistinguishable from outside, and
  comparing content-hashed asset names does not work because those hashes are
  not reproducible across build environments. It arrives as `APP_COMMIT_SHA`,
  read in `env.ts` like every other variable; the platform maps its own spelling
  onto that generic name **in the build command**, never in `wrangler.jsonc`,
  which must never grow a `vars` block because Workers Builds prints those in
  plaintext into the build log. **It has to be written into an `.env*` file, not
  just exported** — the OpenNext adapter bakes in what Next loaded from env
  files, so a shell-only value is present during the build and absent from the
  bundle, and the symptom is a null field with nothing to explain it. Verified,
  not assumed; `.env.example` carries the working command.
- **There are TWO 404s and both are needed.** `src/app/not-found.tsx` answers an
  unmatched URL, renders in the root layout, and assumes no session;
  `src/app/(app)/not-found.tsx` answers `notFound()` thrown inside the app group
  and keeps the nav bar, because that reader is signed in and mid-task. Before
  the root one existed, an unmatched URL fell through to Next's own unbranded
  default.
- **A signed-OUT stranger never sees a 404**, and that is deliberate. Letting
  them tell "no such page" from "page you may not see" would turn the 404 into a
  route-enumeration oracle. One redirect for everything unknown-or-protected
  leaks nothing. Reversing it is an exemption list in `proxy.ts`.

## Portability

This app must stay movable: hosted Supabase today, a client's self-hosted
Supabase or plain Postgres later, on any host that runs a Node server.

**The rule: no host-specific API may appear in application code.** No edge
runtime, no platform SDK, no `process.env.VERCEL_*` / `CF_*`, no provider image
loader, no KV or queue binding reached from a component or an action. If a
platform needs something, it goes in config or a thin adapter module — one file,
named for the platform — and the app keeps talking to its own interface.

Concretely, and true as of Phase 9:

- Every environment variable is read in `src/lib/env.ts` and nowhere else, apart
  from `NODE_ENV`. Adding a `process.env.SOMETHING` read anywhere else is the
  thing this rule exists to stop.
- The Supabase origin is derived from `NEXT_PUBLIC_SUPABASE_URL` — including in
  the CSP — so pointing at a self-hosted instance is a variable change, never a
  code change. No hostname is written down in `src/`.
- Everything the database needs lives in `supabase/migrations/`. What those
  migrations cannot carry — auth users, storage objects, the Vault secret and
  the cron schedule — is listed in `docs/BACKUP-RESTORE.md`, which is the
  document to update if that list ever changes.
- `NEXT_PUBLIC_*` values are inlined at build time, so moving projects means a
  rebuild, not just a restart. That is a deployment fact, not a code smell.

## Deployment ceiling

**The client is on the Workers Paid plan: 10 MiB gzipped**, and this app is at
**3608 KiB** — about 35% of the ceiling, re-measured when the rep's Visit
Activity Report landed (it read 3585 before it; the new route, its ten-column
table, the drill-down sheet, the filter bar and the one-sheet export are the
23 KiB between the two). 3585 was the figure when the rep's student-lead
import was relaxed (it read 3580 before it; the programme matcher, the two
heading-alias tables and the compact summary are the 5 KiB between the two).
3580 was the figure when the rep's consolidated institute-activity report
landed, and 3579 before it — the twenty-five column sheet, the three number
formats and the autofilter are the 1.4 KiB between those two. 3579 was the
figure when the Registered Institutes
Report landed, 3551 before it — the report's twenty-four column table, its
four-sheet export and the multi-sheet .xlsx writer are those 28 KiB — and
3523 KiB was the figure at 0092. The plan change that this file spent
several phases recommending has happened, so **size is no longer a constraint on
what may be added**, and the paragraph that used to sit here — 106 KiB spare,
measure before adding a dependency, the campus picker costing 17 KiB — no longer
describes the situation. It was true against the free plan's 3072 KiB.

```bash
npm run build && npx wrangler deploy --dry-run --outdir /tmp/out   # "Total Upload:"
```

**Still measure, and still re-measure rather than trusting this line.** The
figure has been wrong before in both directions — it read 2949 for a while after
the thing it described had already moved — and a number nobody checks is how a
stale line becomes a wrong decision. What has changed is the consequence: a
measurement is now a fact worth recording, not a gate to clear. Over the line
the build still passes and the **deploy** fails, which is now four times further
away than it was.

`minify` in `wrangler.jsonc` and `scripts/trim-worker.mjs` claimed about 0.9 MiB
between them and both stay — they cost nothing and a smaller Worker still starts
faster. See README for both.

## Engineering notes

- **The REP's student-lead import takes the rep's file; the ADMIN's lead upload
  takes the client's export. They are different features and the second one is
  not relaxed.** The client uploaded a fifty-row sheet to Student Leads →
  Import and the screen read fifty rows and imported none, because three rules
  that are each defensible alone compose into a template validator: Status was
  required per row, a programme had to match `public.programs` exactly, and
  FO048 demanded a follow-up date against the status a date-less row defaults
  to — "New Lead" is seeded `category = 'open'` (0087 §8), so the fallback
  itself asked for the thing their file did not carry.

  Migration 0104 relaxes it. **The only hard requirements are a name and one of
  mobile/email**; programme, status, sub-status and follow-up date may all be
  absent. Nothing is refused for being unrecognised — an unmatched programme
  keeps its text in `student_leads.unmapped_program`, an unmatched status in
  `unmapped_status`, and every column we have no field for in `extra_fields`.

  ⚠ **FO048 IS SATISFIED, NOT BYPASSED, and that is the decision to argue with
  rather than discover.** An open status with no date is given
  `public.app_today()`. The alternatives were narrowing
  `enforce_student_follow_up_when_open()` to UPDATE (which deletes the MANUAL
  path's insert guarantee to fix the import's), a transaction-local GUC the
  trigger reads (a bypass is a thing that gets reused), or leaving the date
  null (fifty open leads nothing will ever remind the rep about — the dashboard
  buckets read `student_follow_ups`). Today is not an invented measurement, it
  is a PLAN, and it is the only honest plan for a new enquiry. 0104 §7b asserts
  the trigger has grown neither a `tg_op` branch nor a `current_setting` read,
  because a later edit "fixing" the import that way would silently remove the
  rule from the manual path too.

  ⚠ **The fallback status is resolved BY POSITION, never by the name "New
  Lead"** — the first active OPEN status in the admin's own sort order, which
  is the pipeline's entry point by construction. 0087's header is explicit that
  "nothing in the application matches any of them by name"; §7d refuses to
  apply if that literal appears in the function body, and
  `defaultStudentStatus()` resolves identically in TypeScript so the preview
  and the write cannot disagree about where a status-less row goes.

  **The browser's match is an OFFER, not an instruction.** Each row carries
  both the raw text and the catalogue spelling the browser matched it to; the
  RPC resolves the name first and the raw second, against the ACTIVE catalogue
  under the caller's own session, and preserves the raw when neither resolves.
  That is what lets the fuzzy matching live in TypeScript — four passes, each
  narrower than a guess, with a UNIQUENESS requirement that is the whole
  difference from guessing: "B.Tech" against four B.Tech streams has four
  answers, so it has none. **A wrong match is worse than no match**, because
  "Not Assigned" is a visible gap a rep fixes in ten seconds and a lead quietly
  filed under the wrong programme is a reporting error nobody notices.

  ⚠ **AND THE FUZZINESS IS IN THE VALUES, NEVER IN THE HEADINGS.** A HEADING is
  still resolved by exact alias and by nothing else — the note below is 0097's
  and it is not reversed here; what the rep's importer adds is two alias tables
  (one per field, one per kept column) and the rule that an unrecognised
  heading is KEPT under its own wording rather than skipped. There is no
  keyword matching on headings, no per-column dropdown and no remembered
  answer, which is exactly what 0096 built and 0097 took out again.

  **Duplicates are MOBILE OR EMAIL now, not `lower(name) + mobile`** — within
  the file and against the rep's own leads. The old key missed the case that
  matters: one student entered twice as "Asha Mehta" and "Asha M". A number or
  an address identifies a person; a name does not, which is also why two
  students sharing one are no longer flagged. Nothing is ever overwritten
  either way: the import only inserts.

  ⚠ **`extra_fields` IS ONE jsonb DOCUMENT AND THE TWO `unmapped_*` COLUMNS ARE
  NOT KEYS IN IT**, because they are a different kind of fact. An extra field is
  additional information; an unmapped spelling is work OWED, which is why it
  gets a column a trigger can clear and a query can find.
  `clear_student_lead_unmapped()` retires it the moment the real field is set —
  a trigger rather than a line in each RPC, for 0088 decision 3's reason: there
  are already three writers and the fourth would forget.

  **0104 is deploy-coupled the ordinary way round: MIGRATION FIRST.**
  `getStudentLead()` selects the three columns, so the code against an unmigrated
  database answers PGRST204/42703 on the lead's own page. Applied early it is
  inert — three nullable columns nothing writes.

- **A spreadsheet heading resolves to a field by EXACT ALIAS, and by nothing
  else.** `LEAD_COLUMNS` in `src/lib/validation/lead.ts` is the whole of it:
  `headerColumnsIn()` normalises the heading, looks it up, and skips what it
  cannot place. There is no keyword matching, no per-column dropdown and no
  remembered answer, and **0096 is the branch that built all three and 0097 is
  the one that took them out again** — do not rebuild them without reading why.

  **The hypothesis 0096 was built on turned out to be false.** It assumed the
  client's exports carry headings we cannot name and that the admin holding the
  file is the one who should say what they mean. Their real export — 80,013
  rows, a single sheet named "Format", fourteen columns — has FIXED headings
  that their report builder emits identically every time, so the mapping screen
  had no question to ask and stood between an admin and the one thing they came
  to do, on every upload. Three of their fourteen simply had no alias
  (`"Mobile Number"`, `"Email ID"`, `"Application status"`; `"Program"` already
  had one from 0095), and three aliases are the whole fix.

  **"Application status" is their PAYMENT column.** Its cells hold
  "PAYMENT PENDING" and "#N/A" — the heading is just what their report writer
  put above them — so it maps to `payment_status`, NOT `admission_status`.
  `"Application ID"` is a different column in the same file and keeps its own
  key. Their export carries no Admission Status, Exam Given, Interview Given,
  Candidate id or User Id column at all, so those five fields arrive null on
  every row: correct, not a gap, because there is nothing in the file to map.

  **What 0095 built and 0097 KEEPS is the safety net.** `parseLeadSheet()`
  still returns `unrecognisedHeadings` and the confirm screen still prints
  "N columns were not recognised" beside the duplicate-row count, before the
  irreversible replace. It costs nothing, blocks nothing, and if their report
  ever grows a fifteenth column the admin sees it named. The judgement 0097
  makes is about a dropdown per column and a table behind it — never about
  going quiet when a heading is unknown.

  **The alias count in `lead-parse.test.ts` is meant to fail when an alias is
  added.** Nineteen fields by twenty-seven headings: it is not a number to keep
  in step with the table, it is what makes adding a heading a decision somebody
  writes a sentence about. **Nineteen is the number that must not move** — a
  twentieth field needs a column on `public.leads`, a key in `leadRowSchema`, a
  `->>` read in `replace_leads()` and an out-column in `my_leads()`, which is a
  migration by construction.

  **DAAT and KUAT attendance (migration 0108) sit BESIDE those nineteen, not
  among them.** They are two optional columns LeadOps writes, held in
  `ATTENDANCE_COLUMNS` and matched with separators removed as well as case and
  spacing — still the WHOLE heading, never a part of one, and that looser match
  is theirs alone. `leadFieldFor()` is the one lookup over both tables. Present
  is stored verbatim, absent is null, and neither can refuse a file. They are
  not contact detail, so not masked. The report's drill-down is the only screen
  that shows them, and only when set: `my_leads()` deliberately does not return
  them, so a rep does not see them. **Migration first** — code first is not an
  error but a silent one, an upload committing with both values dropped.

  ⚠ **0097 is deploy-coupled, and the reverted CODE must go live FIRST.** It
  DROPS `lead_header_overrides`, which the 0096 build reads at Manage-leads
  load. Code, wait for the build, then the migration. 0097 also pins
  `lead_upload_commit`'s `statement_timeout` back to **120s**, formalising a
  hand-ALTER already live on prod — which re-opens what 0095 §C closed (past the
  ~60s gateway cut the admin sees an error from a commit that succeeds) and is
  the operator's call, recorded rather than reversed.

- **The bulk rows go BROWSER → SUPABASE, and the Worker is not in the data path
  at all.** This is the third answer to "the big upload stops part way" and the
  first two were each correct about a real wall. Read all three or the constants
  make no sense and somebody tunes the number straight back into one of them.

  **Wall 1 — MEMORY, at 500 KB a slice (~95 requests).** The budget kept its
  promise exactly: every append measured ~488 KB, 47% of Next's 1 MB Server
  Action body limit. The client's 81,381-row export stopped after eight or nine
  appends on every one of three attempts anyway. A 488 KB body is buffered
  whole, decoded into ~862 row objects of nineteen strings, CLONED AGAIN by
  `leadChunkSchema`'s re-validation, then re-serialised for PostgREST — several
  MB of transient heap per request, against the **128 MB a Cloudflare Worker
  isolate gets on every plan**. Nine or ten in one warm isolate exhausted it; the
  isolate was terminated, the request came back 500, and the retry — from a fresh
  isolate — accumulated identically and died at the same count. That
  repeatability is what made it look like one bad row at position 8,000.

  **Wall 2 — THE EDGE, at 128 KB a slice (~322 requests).** Shrinking the budget
  fixed the memory and walked into the opposite failure. From about part 220
  (≈54,496 of 80,012 rows, after 219 successful appends) **every POST came back
  HTTP 403** — read off the browser console, each failing slice attempted
  1/5 … 5/5, all five refused. That is Cloudflare edge protection (Bot Fight
  Mode, a rate-limit or a WAF rule) blocking a BURST of rapid requests at one
  endpoint. Not a crash, not memory, not a bad character: the file was scanned
  clean. Migration 0101's retry was already live and could not help, because
  retrying is the thing that caused it.

  ⚠ **The two walls pull opposite ways, so chunk size cannot satisfy both.**
  Bigger slices run the isolate out of memory; smaller ones make a burst. Every
  tuning of `UPLOAD_CHUNK_BYTES` trades one for the other, which is why the fix
  is ARCHITECTURAL and not a fourth number.

  **So the rows stop going through our Worker.** `stageSliceDirect()` in
  `src/lib/lead-upload-direct.ts` inserts each slice **straight into
  `public.lead_upload_chunks`** with the browser's Supabase client. `begin`,
  `commit` and `cancel` stay server actions — one tiny request each per upload,
  so nothing can burst, and the commit MUST stay there: it is the irreversible
  swap, it needs `requireAdmin()`, it carries `lead_upload_commit()`'s 120s
  `statement_timeout`, and `revalidatePath()` is a server action's to call.

  - ⚠ **CODE-ONLY. No migration, and that is the point rather than luck.** 0092
    §2 already granted `insert` and `select` on `lead_upload_chunks` to
    `authenticated` behind policies asking `is_admin()` **and**
    `admin = auth.uid()` on the parent batch — because the append ALWAYS ran as
    the admin's own session, just one hop further away. Moving the hop does not
    change who Postgres thinks is asking. The policies were dumped from the live
    database and matched the migration before a line was written.
  - ⚠ **The ANON key, under the admin's own session — never a service role.** A
    bulk path is exactly where somebody reaches for one. What holds is
    `lead_upload_chunks_insert`, evaluated by Postgres per row; a rep gets 42501
    and so does a second admin reaching into this batch, both asserted against a
    real database. `lead-upload-retry.test.ts` fails if the form or the direct
    module so much as mentions `SERVICE_ROLE`, `createAdminClient` or
    `supabase/admin`.
  - **`UPLOAD_CHUNK_BYTES` is 768 KB and `UPLOAD_CHUNK_ROWS` is 1,000**, both
    raised now that neither wall applies. The ROW cap is what binds: 768 KB sits
    just above a thousand fully-populated rows (~620 KB), so a slice is a round
    thousand rows on a sparse export and on a dense one alike. The byte budget
    is still the guarantee, measured rather than reasoned about.
  - **`MAX_CHUNK_BYTES` (now 1.5 MiB) is a CEILING, not a second budget**, and is
    kept at twice the budget. A slice must carry at least one row or the loop
    never terminates, so a row larger than the budget goes up alone in a slice
    that exceeds it; `parseLeadSheet()` refuses such a file by SPREADSHEET ROW
    NUMBER. Nothing can trigger it — nineteen cells at `MAX_CELL_LENGTH` is
    about 28 KB — which is the point: it guards the CONSTANTS, replacing a
    comment that said the case was impossible because "a row is capped at 19 ×
    `MAX_CELL_LENGTH` ≈ 9.5 KB", which counted characters and called them bytes.
  - **Still far inside 0092's slice backstop.** `v_max_chunks` is 2,000; the
    client's file is 82 slices, 100,000 rows is 100, and a fully-populated
    200,000-row file — the app's own cap — is ~200. `lead-parse.test.ts` asserts
    the slice count for the client's shape so the claim cannot quietly expire.
  - **What the direct insert gives up, and why neither matters.** The RPC body
    also checked the batch's freshness window and the 2,000-slice backstop; a
    table insert sees neither. `lead_upload_commit()` re-checks the window
    (0092 §4d), so a stale batch is still refused — at the commit rather than on
    the slice. The slice backstop becomes app-side only, which widens nothing:
    `lead_upload_append()` is granted to `authenticated` and an admin could
    always have called it directly with any payload.
  - ⚠ **A vanished batch answers 42501, not 23503** — measured, not assumed. The
    INSERT policy's `exists` over the parent cannot be satisfied when the parent
    is gone, and `with check` runs before the referential action, so the row
    never reaches the foreign key. Both codes are on
    `appendFailureIsRetryable()`'s permanent list, so the retry is terminal
    either way, which is right: the upload has to be started again.
  - **Measured end to end against a local Supabase, on real .xlsx fixtures with
    every one of the nineteen columns populated:**

    | rows | slices | requests | largest slice | parse | inserts | commit | in `leads` |
    | --- | --- | --- | --- | --- | --- | --- | --- |
    | 81,381 | 82 | 83 | 589.7 KiB | 3.2s | 2.9s | 4.1s | 81,381 |
    | 100,000 | 100 | 101 | 589.7 KiB | 3.9s | 3.4s | 5.6s | 100,000 |

    One slice is deliberately re-sent in each run and neither added a row. The
    589.7 KiB body also answers the only open question about the new budget: a
    PostgREST request that size is accepted without complaint.
  - **`leadChunkSchema` still runs, in the browser, and its reason NARROWED.**
    The server action re-validated because a Server Action is a forgeable JSON
    body; there is no such wire now. What is left is that the browser writes the
    `rows` jsonb COLUMN itself and nothing downstream strips a stray key or an
    over-long cell — `replace_leads()` reads every field with `->>` and stores
    what it finds. Same schema, same row cap, one reader.
  - ⚠ **`appendLeadUpload()` and `countStagedSlices()` are DELETED, not left
    dormant.** A dead server action that carries bulk rows is the trap this
    change exists to remove — the Mappls call, for the Mappls reason: git history
    is a better archive than a path the next reader thinks is live.
    `lead-upload-retry.test.ts` asserts the action file exports exactly
    `beginLeadUpload`, `cancelLeadUpload` and `commitLeadUpload` and mentions
    neither `lead_upload_append` nor `lead_upload_chunks`.

- **An append is IDEMPOTENT and RETRIED, and that is what makes the direct
  insert safe to retry at all.** Before the architectural fix above, the client's
  export stopped after 7,999 rows, then 53,646, then 80,012, then 54,496 (part
  220 of 322).

  ⚠ **A failure position that MOVES is the whole diagnosis.** A data wall fails
  at the same row every time; that repeatability is exactly what made the 500 KB
  budget look like a bad row at position 8,000 until somebody measured it. A
  position that wanders across attempts on one unchanged file says there is no
  bad row and no ceiling — one request out of three hundred-odd simply did not
  come back. (It later turned out to be the edge's 403, which no retry can win;
  the retry is still right for the failure it was built for, which is now the
  only one left: one insert out of eighty meeting a dropped pooler connection.)

  ⚠ **And a retry could not safely be ADDED until migration 0101.** 0092 §4c
  numbered each slice `max(seq) + 1` in the database, deliberately, so a client
  could not renumber one. The cost was that a re-sent slice arrived as the NEXT
  number, inserted cleanly, and `lead_upload_chunks_seq_unique` had nothing to
  refuse — so a request whose insert committed and whose response was then lost
  (an isolate killed after the write, exactly) would be staged TWICE and written
  twice into the snapshot, with a receipt that agreed with itself.

  **0101 moved the number to the CALLER, and the direct insert keeps it there.**
  `stageSliceDirect(supabase, batchId, slice, index)` posts part `i` as
  `seq = i` and upserts `{ onConflict: "batch_id,seq", ignoreDuplicates: true }`
  — which is PostgREST's spelling of the RPC's `on conflict on constraint
  lead_upload_chunks_seq_unique do nothing`. Same guarantee, different dialect:
  a re-send writes nothing, however many times it fires. The three-way
  `resumeDecision()` guard and its read-back are **gone** with the problem they
  solved.

  - ⚠ **`ignoreDuplicates`, NEVER the default `merge-duplicates`.** A merge is
    `on conflict do update`, which needs an UPDATE grant 0092 deliberately
    withheld — a staged slice is written once and read once — and would make a
    retry REWRITE the row rather than skip it: the same answer by luck instead of
    by construction. The conflict target must be spelled as the COLUMN PAIR,
    because `on_conflict` takes columns and infers the index; handed the
    constraint's NAME, PostgREST looks for a column so called and answers 42703.
  - ⚠ **No `.select()` is chained**, so postgrest-js sends no `return=`
    preference and PostgREST's `return=minimal` applies: nothing comes back, the
    insert needs no SELECT policy, and a thousand-row slice is not serialised
    straight back at us.
  - **The RPC stays installed, and is still tested.** `lead_upload_append()` is
    not dropped — `leads.test.ts` exercises both its branches — so rolling the
    code back is a deploy, not a migration.
  - **Both failure shapes are retried, and the split lives in the CODE.** The
    rule was "ONLY A THROW IS RETRIED", split on "did the call return or throw" —
    right that a RETURN is an answer our own code reached, wrong that every such
    answer is permanent, since a sentence may be composed out of a dropped pooler
    connection. So `stageSliceDirect()` classifies its own refusal from the
    error's CODE and returns `retryable`; `stageWithRetry()` reads the flag.
    Still no matching on message text, ever.
    `appendFailureIsRetryable()` is a **deny-list** — the permanent failures can
    be named (42501, P0002, 23514, 23503, the DATABASE_BEHIND codes, a lost
    session) and the transient ones cannot, so anything unrecognised is retried.
    It needed **no change** for the direct path: it was already written against
    the PostgREST error shape (`{code}`), which is exactly what a table insert
    returns, because the RPC was reached through the same PostgREST. A dropped
    fetch arrives as `{code: ""}` and is retried.
  - ⚠ **`retryable` is read as `=== true`, because ABSENT MEANS NO.** It is
    optional, so an omission is a path that did not think about it — and a
    refusal of unknown provenance is one to report, not to hammer.
  - **The policy lives in `lead-upload-retry.ts`, not in the form, so it can be
    TESTED.** It was a loop inside a `use client` component this project has no
    DOM to render, so the most a test could say was that certain lines were
    present. `stageWithRetry()` takes its `post` and its `sleep` as arguments: a
    fake post fails on a chosen attempt and a fake sleep records the gap, so "an
    insert that fails once is retried and the slice lands exactly once" is
    asserted rather than argued — and since the insert takes its CLIENT as an
    argument too, `lead-upload-direct.test.ts` can assert that the re-sent
    request is byte-for-byte the first one. Five attempts, four gaps
    (0.5/1/2/4s), and the last gap REPEATS rather than falling to zero so raising
    the attempt count cannot turn the extra ones into a burst.
  - ⚠ **What a client-assigned sequence gives up is CONTIGUITY, and the form
    checks it before the commit.** `max(seq) + 1` could not leave a GAP; a
    caller naming its own numbers can, and `lead_upload_commit()` aggregates
    whatever is staged in `seq` order — so a batch missing one slice commits as
    a snapshot quietly SHORT by a thousand rows, with a receipt that looks like a
    success. `replaceAll()` therefore asks `countStagedSlicesDirect()` ONCE,
    after the last insert and before the irreversible swap, and
    `stagedBatchIsComplete()` refuses on a mismatch. **Nothing in the database
    will refuse it** — proved rather than assumed, by the "commits a gapped batch
    short" test. A FAILED read is not a failed check: null means the request did
    not come back, which says nothing about what is staged, so it is logged and
    allowed through.
  - **A ~10 ms yield between slices is cheap insurance, not the fix.** It was
    added to give a warm isolate a breath across ~370 back-to-back requests; both
    halves of that are gone. What it still buys is that the inserts are paced
    rather than fired as fast as a `for` loop can issue them — which is the shape
    that drew the edge's attention — so it stays, small enough to cost nothing
    and claiming nothing.

- **A spreadsheet taller than an argument list used to crash the parser.**
  `readSheetGrid()` built its grid from `Math.max(...rows.keys())`, and a spread
  into a call turns every element into a separate ARGUMENT — so past about
  125,000 of them V8 throws `RangeError: Maximum call stack size exceeded`, with
  the exact figure depending on how much stack the frame below is using.
  **The ceiling sat BELOW the app's own cap**, which is what made it a bug rather
  than a curiosity: `MAX_UPLOAD_ROWS` is 200,000 and a file over it is refused by
  a sentence that names the limit, but between ~125,000 and 200,000 this threw
  first, with a message about a call stack and no mention of a spreadsheet. One
  pass tracking the maximum replaces it. `lead-parse.test.ts` drives a real
  130,000-row workbook through the reader — past the cliff, inside the cap — and
  fails with that exact RangeError against the old line.

- **A cell is CLEANED of what `jsonb` cannot store, and that was the one way a
  cell's CONTENT could still refuse a file.** Postgres `text` cannot hold a NUL,
  so `jsonb` rejects one outright — verified, against a live Postgres: a NUL
  raises `unsupported Unicode escape sequence`, and a lone surrogate raises
  `Unicode low surrogate must follow a high surrogate`. Either one anywhere in
  an 80,000-row export failed the slice it travelled in, and with it the whole
  upload, reported as "We could not send part of that upload" with no row
  named.

  `stripUnstorableCharacters()` removes C0, DEL, C1 and lone surrogates before
  the length cap; `parseLeadSheet()` counts the rows it touched and the confirm
  screen prints "N rows cleaned" beside the existing skipped and duplicate
  counts. It is REACHABLE from a real file, not only a forged one: `decodeXml()`
  expands `&#x0;` with `String.fromCodePoint` into an actual U+0000.

  - **Tab, newline and carriage return are deliberately KEPT.** They are real
    whitespace, `jsonb` stores them, and a multi-line address cell is a thing
    these exports contain. Removing them would change data rather than clean it.
  - **A well-formed surrogate PAIR is kept**, which is why the regex matches a
    pair before a single surrogate and why `hasUnstorableCharacters()` does not
    simply test for any surrogate — reporting an emoji as "cleaned" would invent
    a problem. It is also written **without lookbehind on purpose**: that is a
    syntax error on Safari before 16.4, which would fail to PARSE the module and
    take the app down on an older iPhone rather than merely misbehave.
  - ⚠ **The CAP can manufacture what the strip removed.** `MAX_CELL_LENGTH`
    counts UTF-16 code units and an emoji is two, so a cut at the 500th unit can
    leave a lone high surrogate as the last one. `cell` drops a trailing high
    surrogate after slicing for exactly that reason.

- **`replace_leads()` resolves a source ONCE PER CATALOGUE ROW, never once per
  lead.** This is the paragraph to read before touching that function, because
  the shape that reads most naturally is the one that broke it.

  0095 §D made source identity case-insensitive and wrote the resolution as a
  correlated scalar subquery — `(select s.name from public.lead_sources s where
  lower(btrim(s.name)) = lower(btrim(p.raw_source)))` — in the insert's select
  list. As SQL that is one lookup. As a PLAN it is a SubPlan run once per lead
  row, and **twice** per row, because `resolved` was referenced again inside the
  `masked` expression, which is what stopped the planner pulling the sublink up
  into a join at all. Each execution seq-scanned `lead_sources` **under its own
  RLS policy**, whose USING clause calls `is_admin()` and `is_team_lead()` per
  catalogue row. At 80,000 rows and seven sources that is 160,000 scans and
  roughly 1.1 million SECURITY DEFINER calls to answer a question with five
  distinct answers.

  **The symptom was an upload that failed and left nothing behind.** The
  client's ~80,000-row export outlived the API gateway's ~60s cut, the
  transaction ROLLED BACK, and the admin read an error with nothing to act on.
  A 79,000-row file had committed cleanly the day before 0095 shipped.

  **`statement_timeout` is not the limit and raising it does not help.** The
  database was already allowed 120s; the gateway never waits that long. 0097 §3
  formalises the 120s hand-ALTER and §4 is what actually fixes this — two
  separate things in one file, named separately.

  **0097 §4: one materialized read, then a join.** `catalogue` is a
  `with ... as materialized` CTE that reads `lead_sources` exactly once, folds
  each name to `lower(btrim(name))` and decides the mask flag per SOURCE; the
  insert LEFT JOINs the parsed rows against it. Per lead row the work is one
  fold and one hash probe — no subquery, no catalogue scan, no RLS evaluation,
  no function call. Measured locally at 80,000 rows, steady state:
  **13.9s → 2.4s** end to end, the insert itself **13.2s → 1.6s**. The number is
  local I/O and is not the client's; what matters is that the resolution's cost
  is now bounded by how many SOURCES exist rather than by how many ROWS were
  uploaded, so it cannot grow with the file again.

  - **`as materialized` is load-bearing, not decoration.** Postgres inlines a
    CTE referenced once, and inlined the planner is free to push `lead_sources`
    back under the join and re-evaluate its RLS per probe — which is the bug.
  - **`lead_sources_name_ci_idx` is now load-bearing for CORRECTNESS.** The
    scalar subquery RAISED if two catalogue rows folded to one key; a LEFT JOIN
    would instead emit the lead row TWICE and silently double the snapshot. The
    unique index over `lower(btrim(name))` is the only thing making
    `catalogue.key` unique. 0097 §5i asserts it, which is a stronger reason than
    the storage-hygiene one 0095 gave it.
  - **LEFT, never INNER.** An unmatched row — blank source, or one nothing holds
    — must still import, into the admin-only Unassigned bucket. An inner join
    would silently DROP every blank-source lead.
  - **The catalogue is read AFTER §2b has inserted**, so a source this very
    upload introduces resolves on this very upload. §2b itself is untouched,
    byte for byte: its `not exists` is over the DISTINCT sources, five rows, not
    eighty thousand.
  - **Nothing behavioural moved.** Case-insensitive matching, first-spelling-
    wins, the mask folded on both sides, the EXCLUSIVE lock, add-only sources,
    the full-replace delete, nineteen columns and the
    `{total, unassigned, new_sources}` receipt are all unchanged and all still
    asserted. The one difference is strictly safer: a NULL among the mask ticks
    now reads as "not masked" instead of failing the insert with 23502.

  **The rule this leaves behind: nothing in `replace_leads()` may do per-row
  work that touches another table.** There is no user trigger on `public.leads`
  — 0097 §5j asserts there is still none, because anything attached there fires
  once per uploaded row on this exact path. `leads_source_fk` does fire per row
  and stays: it is a real foreign key, it predates all of this, and removing it
  would trade a correctness guarantee for about a second.

- **The leads report's Counsellor Status band is an ALLOWLIST; Lead Disposition
  is not, and the asymmetry is the client's own.** 0099 gave every distinct
  `counsellor_status` in the export a column of its own, which was right for a
  band nobody had read: a value arriving without a column is a figure the screen
  is silently short. The client then read it and found twenty columns of
  data-entry noise — Invalid, Duplicate Lead, Prospect 2027, Lateral Entry —
  hiding the four that are the pipeline. Migration 0105 keeps **Interested, Not
  Interested, Follow-up and Interested Lead** and folds everything else into one
  **Other / Not Set**. `form_initiated` is untouched and still fully dynamic.

  **The allowlist is `public.lead_counsellor_bucket()` and nothing else in SQL**,
  with `COUNSELLOR_BUCKETS` in `src/lib/leads-report-v2.ts` as the COLUMN ORDER
  rather than a second copy of the rule. Adding a status is one `when`, one
  array entry and 0105's five-bucket assertion extended.

  ⚠ **THE FOLD IS IN SQL BECAUSE THE DRILL-DOWN HAS TO AGREE WITH THE FIGURE.**
  Bucketing in the UI would leave `lead_rows()` matching the raw value, so
  clicking "Other / Not Set" would open an empty panel under a four-figure
  count. The grid's map, the panel's predicate and the .xlsx all go through one
  function, which is why 0105 asserts the shared CALL instead of asserting that
  two copies of a predicate agree — the thing 0099 §8g has to do for payment and
  verification.

  ⚠ **THE FIFTH BUCKET IS AN `else`, AND THAT IS WHAT MAKES THE BAND
  RECONCILE.** Five named predicates would leave an unrecognised value in NO
  bucket and the band would quietly come up short; a remainder claims everything
  the four do not — blank and null included — so junk their report author
  invents next month lands there with no code change. Same argument, same words,
  as 0099 §4c's verification remainder.

  ⚠ **THE MATCH IS ON THE WHOLE NORMALISED VALUE, NEVER A PREFIX.**
  `lower()` then `regexp_replace(…, '[^a-z0-9]+', '', 'g')`, so Meritto's
  "FOLLOW UP", the client's "Follow-up" and a future "FollowUp" are one bucket —
  and the non-breaking space a spreadsheet export carries, which `btrim` does
  NOT strip, goes with them. A prefix match would put "Interested Lead" and
  "Interested in KU Course" under "Interested"; the band would STILL add up, so
  nothing on screen would say it was wrong. It is also deliberately **not
  `strict`**: a null status must reach the remainder, not become a null bucket
  outside all five.

  **A bucket name is the key, the label and the drill-down's value, all three.**
  0099 needed the `(not set)` sentinel and the `p_value_null` flag because a KEY
  was raw data and could collide with a label; a bucket name is a closed
  vocabulary the database alone emits, so `lead_rows()` compares the bucket to
  `p_value` directly. **The flag stays** — it is still `form_initiated`'s blank
  door, and 0105 only stopped consulting it on the counsellor branch.

  **The FILTER picker still offers every raw value.** The allowlist decides which
  values get a COLUMN, never which exist, so an admin can still filter the whole
  report to the eleven leads somebody filed under "Prospect 2027".
  `leads_report_summary()` is untouched.

  ⚠ **0105 is deploy-coupled MIGRATION-FIRST**, the reverse of 0097's. Applied
  first, the previous build simply discovers five keys instead of twenty-five
  and renders them; code first, the new build asks for five columns by name
  against a grid that returns raw spellings — four match by luck, "Other / Not
  Set" reads 0 everywhere, and every junk value's leads sit in `total` and in no
  column. The band stops reconciling with nothing on screen to explain it.

  **And the Verification "Not Set" COLUMN came off the grid in the same release,
  which is CODE-ONLY and is a different kind of change.** The COUNT stays in all
  three RPCs and on `LeadsReportV2Counts`, because it is the remainder that makes
  the other four partition `total` — `reconcilesVerification()` asserts it and
  the page prints a notice when it fails. Drop the count with the column and the
  day their report emits a fifth verification value the four remaining figures
  silently stop adding up, which is exactly how 0082's broken Verified predicate
  read a wrong figure for two migrations. `verification_not_set` is still a
  `p_field` the RPC accepts, so a bookmarked drill-down still opens; nothing on
  the grid links to it.

- **The Registered Institutes Report scopes by OWNER, once, and then joins.**
  `institutes_select` is `using (public.supervises(registered_by))` (0042), so
  "which institutes may this person read" is a question about the owner — and
  asking it per institute row is migration 0097 §4's bug in a new place: a
  SECURITY DEFINER call that reads `profiles` on every call, once per ROW.
  Migration 0102's three functions therefore take the DISTINCT OWNERS of the
  live institutes in one pass, call `supervises()` once per owner, and hash-join
  the institutes against that. **Measured, on the development database inflated
  to 8,036 live institutes across 56 owners: the naive shape is 865 ms and this
  is 235 ms**, and the gap grows with the registry while the right-hand figure
  does not. ⚠ At the registry's CURRENT size (196 institutes, 56 owners) the
  per-owner shape is slightly SLOWER — 25 ms against 20 ms — because at 3.5
  institutes per owner the extra CTE materialisation costs more than the 140
  calls it saves. It is the scaling that is being bought.

  **A REP is in scope here, which is the opposite of the leads report.**
  `leads_report_v2()` carries `and not public.is_rep()` because a lead has no
  owner; an institute has one, so a rep sees their own and 0102 §8g asserts the
  exclusion has not been copied back in. The route is therefore deliberately
  absent from `STAFF_PATHS` and from `STAFF_PATTERNS`, whose one entry is
  anchored at `/institutes/report` and does not reach
  `/institutes/registered-institutes`.

  **`supervises(null)` is false, so UNASSIGNED needs a clause of its own.** An
  institute loses its owner when the rep's profile is deleted; without the
  explicit `(v_admin or s.rep_id is not null)` the client's Total Unassigned
  card and the Unassigned summary row would both be a structural zero. A team
  lead and a rep correctly see none: an unowned institute is on nobody's team.

  ⚠ **A missing Class 12 count is NULL and must never be summed as a zero.**
  `institute_class12_total()` is the one place that distinction is made, and
  `sum()` over it is NULL for a set in which nobody recorded a count — which is
  why the card prints "Not Provided" rather than a confident 0, and why 0102 §8h
  refuses to apply if the function is ever `coalesce`d. The stored data cannot
  tell a ticked-and-blank stream from a counted zero (`instituteFormDataToInput`
  writes 0 for both), so the honest distinction is the one the data carries: no
  numeric value recorded at all → NULL; one or more → their sum. On screen a
  null reads "Not Provided"; in the .xlsx it is a BLANK, because "Not Provided"
  in a numeric column is text that stops Excel summing it.

  **Board and Other Board are one `boards` array split in TypeScript.** There is
  no `other_board` column — the form offers `BOARD_OPTIONS` as toggles and
  appends free text to the same `text[]` — so `registered_institute_rows()`
  returns the array RAW and `splitBoards()` does the rest. Spelling the five
  board names in SQL would be a second copy of that vocabulary, which is the
  drift 0010's and 0024's assertion blocks exist to stop.

  **Campus means two different things on the two tables, and both are right.**
  0062 lets an admin reassign an institute to a rep on any campus and never
  moves `institutes.campus_id`, so after a cross-campus reassignment the
  institute stays where it sits while its owner sits elsewhere. The main table's
  Campus column is the INSTITUTE's; the Representative-Wise Summary's is the
  REP's. The note under that table says so, because a reader comparing the two
  would otherwise find a disagreement and no explanation.

  **"Registered By" is the ORIGINAL registrar and is not the assigned rep once an
  institute has moved.** Reassignment rewrites `registered_by` (FO025), so the
  only record of the original is the first `from_rep` in
  `institute_reassignment_history` (0058). `reassigned` travels beside it so the
  two columns agreeing is not ambiguous between "never moved" and "moved back".

  ⚠ **0102 ADDS NO INDEX, and that is a measurement.** It originally created
  `institutes_report_name_idx` by analogy with 0099's `leads_name_idx`; the
  analogy was wrong twice. The paged read's ORDER BY is a CASE pair over a
  whitelisted sort key, so an index on `(name, id)` can never be its path, and
  `pg_stat_user_indexes` recorded ZERO scans of it across all three functions at
  8,036 rows. Section 3 of that migration is the argument and §8o asserts the
  absence.

- **The rep's Download Activity is ONE SHEET, ONE ROW PER INSTITUTE, and it
  reads a different payload from the screen it sits on.** Migration 0103 adds
  `reportRows` to `audit_rep_institute_activity()` — the client's twenty columns
  plus the five the nine-column version carried — and `buildInstituteActivityExport()`
  reads THAT for `view=rep`, never `model.rows`. The presence and admin sheets
  still read `rows` and are untouched.

  **It is the same function, deliberately, and 0083's header is still the
  argument.** One function answers the fifty rows on screen, the paging, the "N
  matching institutes" line, the SQL totals footer and the file; a second one
  would be a second definition of "which institutes does this rep hold" and of
  "which visits count". `p_institute` therefore narrows `registry`, which every
  other CTE joins through, so one clause narrows all five — and it can only ever
  NARROW, because `registered_by = v_me` sits above it in the same WHERE.

  ⚠ **`reportRows` is behind `case when w.all_rows`, and that is a property of
  the file rather than an intention.** It is 0083's own idiom for the `visits`
  payload: a scalar subquery under a CASE is not evaluated when the branch is
  not taken, so `/institutes` pays for none of the eleven new aggregates. The
  only work the screen picks up is one extra `min()` in a CTE it already groups,
  one extra column through `numbered`, and two on `registry` that `packed` never
  reads. 0103 §4c asserts the guard is still there.

  **"Registered + assigned" is one column.** Reassignment rewrites
  `institutes.registered_by` (0062's trigger fires `on update of registered_by`),
  so there is no second set to union in — `registered_by = v_me` IS both.

  ⚠ **A colleague cannot put an arrival at your institute at all**, so
  `member = v_me` on `ranged_plans` is belt to that rule's braces rather than the
  only guard — `daily_plans` refuses a plan row at an institute owned by somebody
  else. A FILED CALL is reachable, which is why every new CTE carries its own
  clause and the integration suite asserts a colleague's call moves nothing.

  **"Not Recorded" means a MISSING MEASUREMENT and never a zero.** A count of
  nought visits is `0`; a check-in never made, a check-out that never happened
  and a position nobody captured are absences. Two of the twenty columns are the
  trap: **Total Visit Duration** of 0 is a sum that came to nothing, and
  **Total Students Participated** of 0 is a count — neither is "Not Recorded".
  The capital R is the client's spelling; the presence export keeps its own
  lower-case "Not recorded" because nothing asked for that sheet to change.

  **A captured position is the coordinates plus an area name, never the
  institute's address.** Column 4 is the registered address and columns 9/12 are
  where the phone stood; `location-display.ts`'s header is why substituting one
  for the other is not a cosmetic choice.

  **Duration sums COMPLETED visits only** — the CTE is predicated on a check-out
  existing, so an arrival still open contributes nothing rather than zero
  minutes, and `plan_visit_minutes()` (0014) is the one definition of the
  arithmetic. **First Check-in is the earliest arrival in range and Last
  Check-out the latest departure in range**; Last Visit Date is the latest
  ARRIVAL, which differs from the check-out's day exactly when the final visit is
  still open.

  **Last Activity Purpose and Last Remarks read visits AND calls**, because
  column 6 counts calls — a rep whose last touch was a phone call would otherwise
  be reported under a visit from three weeks earlier. A call declares `'Call'`
  (0064: "a call has one activity"). **A call is not a table**: it is
  `follow_up_tasks` with `kind = 'call'`, `status_set_to` and `reported_at` set,
  dated in Asia/Kolkata — 0064's predicate copied rather than rewritten, so two
  reports that both count calls cannot disagree about what one IS.

- ⚠ **`xlsx.ts` HAS NUMBER FORMATS NOW, AND THE CONDITIONAL IS THE WHOLE
  PROMISE.** "dates as serial numbers" and "number formats" were on that
  module's deliberately-not list and came off it together, the way "multiple
  sheets" did: the report above is specified with sortable date, time and
  duration columns under an autofilter, and a filter over strings sorts "1 Sep"
  above "2 Aug" and cannot subtract one time from another.

  **`styles.xml` is a package part**, so three extra `numFmt` entries would have
  changed the ZIP of EVERY export in the app — and `activity-grid-bands.test.ts`
  pins an exact SHA-256 precisely to catch a change that was meant to be
  additive and was not. So `stylesXml(withFormats)` writes the original
  two-style sheet character for character when no sheet in the workbook carries
  a formatted cell, and `xlsx-formats.test.ts` is what keeps that honest. Same
  for `<autoFilter>`: absent when unset.

  Three formats, three things to know. `[h]:mm` rather than `h:mm`, so 27 hours
  reads 27:00 and not 03:00. Style indexes are FORMAT-then-WEIGHT (2–4 plain,
  5–7 in the header band) so a Total row's duration keeps its own row's look.
  And `<autoFilter>` goes AFTER `sheetData` and BEFORE `mergeCells` — out of
  order, Excel refuses the whole FILE rather than ignoring the element.

  **`istFields()` in dates.ts is not a formatter**, which is why it may exist
  beside the `format*` functions: an Excel serial is arithmetic on the
  Asia/Kolkata calendar fields, not wording, and asking `formatDate()` and
  parsing its output back into numbers would be the same conversion with a
  string in the middle. The epoch offset is right from 1 March 1900 onwards,
  which is where Excel's own count rejoins the real calendar; nothing this app
  can produce is earlier.

- **The rep's VISIT ACTIVITY REPORT is a different report from the rep's
  ACTIVITY REPORT, and the two sit beside each other under More.** `/report`
  counts a rep's activity over a period against their targets; `/visit-activity`
  (migration 0106, `public.rep_visit_activity_report()`) is their institute-wise
  VISIT HISTORY — ten columns, one row per institute, every visit date in one
  cell, defaulting to ALL TIME. Neither is derivable from the other, which is
  why a seventh More row earns its place in a list that is one tap deep rather
  than on the five-tab bar.

  ⚠ **0106 IS A SECOND FUNCTION AND NOT A PARAMETER ON 0103's, WHICH IS THE
  OPPOSITE CALL FROM 0103's OWN.** 0103 extended
  `audit_rep_institute_activity()` because the consolidated download answered
  the SAME question as the screen it sits on. This asks a different one with a
  different inclusion rule: 0103 reports EVERY institute the rep holds and
  refuses an export range over 31 days, this reports only institutes they have
  VISITED and has no ceiling at all. One function covering both would have a
  registry that is sometimes an inner join and sometimes a left one, and an
  export mode that sometimes requires a range and sometimes refuses one.

  ⚠ **A COMPLETED VISIT IS A `public.visits` ROW, AND THAT IS THREE RULES
  RATHER THAN A CONVENTION.** A plan row with no visit logged against it is
  PLANNED, has no activity and no status, and is read by nothing here —
  `daily_plans` is reached only through `visits.daily_plan_id`. A CALL is a
  `follow_up_tasks` row (0064) and that table is read for exactly one thing,
  the open task behind column 10, where it touches no count and no date; 0106
  §3f refuses to apply if the body so much as matches `kind = 'call'`. And a
  visit row is PROOF the visit happened: FO009 refuses one with no check-in and
  FO024 one that says nothing about where it left the institute. A visit whose
  check-out was never stamped IS counted, with its check-out reading "—" —
  dropping a real visit out of a history because of a button nobody pressed is
  the one thing a history must not do.

  **One row per institute means one row per VISITED institute.** `per_institute`
  is joined INNER, so an institute held and never visited is ABSENT rather than
  a row of dashes under a Total Visits of 0 that would open an empty
  drill-down. That is the deliberate difference from 0103's export, whose
  subject is the pipeline and which therefore carries every institute.

  ⚠ **THE STATUS FILTER NARROWS ROWS, NEVER HISTORY.** It is applied over the
  LAST visit's status, after the aggregation — filtering the visits themselves
  would change what Total Visits counts and which dates column 4 lists, so
  "institutes whose status is Session scheduled" would come back with a visit
  count that is not the institute's, and the drill-down would disagree with the
  figure that opened it. First Check-in and Last Check-out are aggregates over
  the COUNTED visits for the same reason: under All Time they are literally the
  earliest and latest ever, and under a range every column in a row answers the
  same question. Column 10 is the one exception and says so — "next" is about
  the future, so no window may hide it.

  ⚠ **THE TWO "Date & Time" COLUMNS ARE SORTABLE TEXT IN THE .xlsx, NOT A
  SERIAL, AND THAT IS `xlsx.ts`'s LIMIT RATHER THAN A PREFERENCE.** None of its
  three formats renders a date AND a time in one cell — `date` hides the time,
  `time` hides the date — and a fourth `numFmt` would change `styles.xml`,
  which is a PACKAGE PART, so every format-using export in the app would move
  and `xlsx-formats.test.ts`'s pinned `<numFmts count="3">` and
  `<cellXfs count="8">` would both break. So those cells carry
  `YYYY-MM-DD HH:MM` from `istFields()`, which is the one text spelling that
  still sorts chronologically; Last Visit Date and Next Follow-up Date are real
  Excel dates and Total Visits is a real number. Adding the fourth format is the
  extension point if a client ever asks for a true date-time cell.

  **0106 is deploy-coupled MIGRATION-FIRST, and applied early it is inert:** a
  function nothing calls yet, reachable from no existing screen. Code first, and
  every rep who taps the new More row gets PGRST202 rendered as a load failure.

- **The app and its schema ship separately, and something has to watch the gap.**
  `npm run check:schema` asks a database which column-bearing migrations it
  actually has and exits non-zero when it is behind the code. Read-only, and it
  takes a URL and key so it can be pointed at any environment.
  It exists because the gap was real: a build went out expecting 0024–0026
  against a database still at 0022, and every mutation on Settings failed with
  a sentence that read like a network blip. `/api/health` answers "has the new
  BUILD gone out" and is structurally incapable of catching that — this is the
  other half of the same question, and `PGRST204` / `42703` mapping to
  `DATABASE_BEHIND` in `errors.ts` is the third.
  **It cannot see 0023 or 0027–0030**, which add no column. A clean run means
  the schema is roughly where the code expects, not that it is current; each
  migration's own assertion block is what proves it landed.
- Next.js 16: `cookies()` is async-only, and middleware is now `proxy.ts`
  (Node runtime, no edge).
- `npm run typecheck` runs `next typegen` first — `LayoutProps`/`PageProps` are
  generated into `.next/types` and `tsc` alone cannot see them.
- Load-bearing rules (meeting gate, role visibility, the weekly lock) belong in
  the database as RLS and triggers, not only in the UI. The lock survived stage
  2 as an installed-but-unreachable trigger and that is exactly why restoring
  the weekly target cost no migration: the rule had never left.
- Validate every input on both client and server. Never surface stack traces,
  SQL or secrets to users.
- A write that touches more than one table goes through a Postgres function so
  it is one transaction. Saving a visit is `public.log_visit()` (migration
  0002); it runs SECURITY INVOKER, so RLS and every trigger still apply. It
  raises `FO001`-`FO007` for the cases a rep can cause, and `src/lib/visit-actions.ts`
  maps those codes — never the message text — to sentences.
- **Rule 4's status vocabulary lives in ONE place in the database**, and since
  migration 0026 that is `public.institute_statuses` — not a CHECK constraint.
  Each row carries an OPEN or CLOSED category; `institute_status_category()` and
  `institute_status_is_open()` (0010) read it, so a query can tell open from
  closed without the app. Null is neither: "no status yet" is its own thing.
  **`institutes.status` and `visits.status_set_to` are FOREIGN KEYS to it**
  (0026), replacing the two CHECKs that each listed the nine literals.
  `institute_status_history.status` has been one since 0011. The reason is not
  tidiness: **a CHECK cannot be extended by an admin and an FK can.** An admin
  adding a row while the CHECKs stood would create a status that inserts fine
  into the vocabulary and is then refused by every institute and visit with a
  raw 23514. Drift is now impossible by construction rather than by 0010's
  assertion, which only ever ran once.
  All three FKs are `on update restrict on delete restrict`, which gives the
  editing rule for free and with no code: a status **never used** renames or
  deletes cleanly (the typo case), one **in use** is refused with 23503, and
  retiring is `is_active = false`. Referential checks ignore RLS, so a rep's
  insert is validated exactly as an admin's — the same reasoning 0011 gives.
  **`visits_follow_up_required_when_awaiting` (0010) is deliberately NOT
  converted.** It is about a RULE, not a vocabulary, and being a literal list of
  two statuses is what it is for. It is a strict subset of FO016, which asks the
  category and so already covers anything an admin adds — but if one of those
  two is ever retired and replaced under a new name, the CHECK stops covering it
  and only the trigger remains.
  `SEED_STATUS_CATALOGUE` in `src/lib/validation/institute.ts` is a **seed and a
  fallback, not the vocabulary**: the nine a fresh database is created with, and
  what the app renders if the read fails. `listStatusCatalogue()` is the single
  place that asks the database, **deliberately uncached**, so a status an admin
  adds is usable by a rep on their next request. Every helper takes a catalogue
  and `visitSchema` is `makeVisitSchema(catalogue)` — a schema holding the
  seeded nine would refuse the very status the database just accepted.
  **An admin maintains the vocabulary from Settings** (stage 4b): add, rename
  while unused, retire. There is **no delete** — not for an admin, not even for
  a status nothing has used. Retiring is the one removal path, so there is one
  rule to learn and no way to discover the difference by losing something.
  Renaming needs no guard code: the foreign keys are `on update restrict`, so an
  unused status renames cleanly and one in use is refused with 23503, which the
  action turns into "add the corrected one and retire this".
- **Every visit must say where it left the institute.**
  `enforce_status_required()` (FO024, migration 0027) refuses an insert with no
  `status_set_to`, and "No change" is gone from Log Visit. It is a database rule
  rather than form validation because Pending is built on it: a visit that set
  no status is not a follow-up owed and not a closed loop — it is absent, for
  ever, with nothing to say it went missing. **INSERT-only**, so every visit
  logged under "No change" stays legal, readable and countable; a NOT NULL could
  not have been built against them, and rewriting them would be inventing data.
  ⚠ **0027 is the one deploy-coupled migration in Phase 2.** Applied before the
  code ships it refuses every rep who picks "No change" — on a visit they have
  already walked to and photographed. Deploy-first is survivable; apply-first is
  not, which is the opposite of the usual advice.
- **Rule 5 IS the open category now**, which is the reverse of what this said
  through stage 2. An OPEN status needs a follow-up **date**; a CLOSED one does
  not (though it may still carry one — "they said no, ask again next intake" is
  a real note). `followUpRequired()` asks `isOpenStatus()` and
  `enforce_follow_up_when_open()` asks `public.institute_status_is_open()`, so
  neither side keeps its own list and they cannot drift. It is a TRIGGER rather
  than a CHECK because two of the three live visits carried an open status with
  no follow-up at all and a constraint would have refused to build.
  **A DATE, and no longer a time.** 0018 required both and the form pre-filled
  the time to 11:00 so a rep only really answered once; the client settled on
  the date alone, so **migration 0023** rewrites the trigger to ask for the date
  and the Time control is deleted. `visits.follow_up_time` is **dormant, not
  dropped** — it keeps every value recorded between 0018 and 0023 — and
  `visitSchema` still ACCEPTS one, so a page cached from before 0023 that posts
  a time has it stored rather than silently discarded. 0023 only loosens, so
  unlike 0018/0019/0022 it can be applied at any time, before or after its
  deploy.
  0001's `visits_follow_up_hidden_when_scheduled` — which FORBADE a follow-up
  on the two "scheduled" statuses — is **dropped** by 0018. "Next session set"
  *is* "Session scheduled", so the old rule and the new one were opposites.
  0010's `visits_follow_up_required_when_awaiting` CHECK stays: both its
  statuses are open, so it is a strict subset, kept so dropping the trigger
  could not silently lose it.
- Every visit must carry a photo (Rule 12, migration 0006). The rule is stated
  three times on purpose: the shared zod schema, `log_visit()` raising `FO007`,
  and the `visits_photo_required` CHECK, which is the one that holds against a
  direct insert.
- **A check-in needs a location, or the rep's reason for not having one.** This
  reverses the never-block rule 0014 and 0015 both state at length, and it is
  the sharpest reversal in the redesign. What it is not is a wall: GPS fails →
  the rep types why → the arrival saves with `checkin_location_manual` true and
  their words in `checkin_manual_reason`, both shown to admins. A logged escape,
  never a silent one. `enforce_checkin_located()` raises `FO012`; the columns
  stay nullable because one row predates the rule and because the escape is
  real. A POOR fix still warns and never blocks — blocking on accuracy would
  strand a rep in a staff room, and with one-visit-at-a-time that ends their day.
- **Captured, not displayed: the location readout is off during a visit.** What
  is captured has not changed by a field. What a rep SEES while they are mid-visit
  has: no coordinates, no accuracy badge, no area name, no arrival time in the
  page header, and no "Reading your location…" narration on the photo steps.
  It all comes back on the FINISHED record — `report-view.tsx`, the admin's
  activity report, the duration on a completed plan entry — where it is a record
  rather than a readout, and admins keep every mid-visit view they had.
  **The one exception is the GATE, and it has to stay visible**:
  `NO_LOCATION_GUIDANCE` and the reason-override are the rep's only explanation
  of why check-in is refused, so silencing them would turn a blocked check-in
  into a broken button. The rule is the distinction between the two: hide the
  READOUT, keep the GATE. A poor fix still gets its one line and its Try again,
  because that is something the rep can act on; `describeAccuracy()` is simply
  not called on that path any more.
- **The presence guarantee covers every activity**, not just meetings. 0014
  exempted sessions, campus visits and the one-shots because "they do not run
  off the daily plan"; every visit runs off it now. `enforce_checkin_before_visit()`
  replaces `enforce_checkin_before_meeting()` under the same trigger name and
  the same `FO009`. `enforce_meeting_gate()` is untouched and still separate —
  0014 insisted on two triggers so dropping either leaves the other standing.
- **The photo comes from a camera, and only from a camera.** `CaptureFields`
  offered a second button that picked a file from the device; Phase 2 stage 1
  deleted it. A picture chosen from a gallery is evidence of nothing in
  particular — any image, anywhere, any day — and the whole point of the
  photograph is that it is evidence. The in-app camera (`getUserMedia`,
  rear-facing by default, in `camera-capture.tsx`) takes the frame from the live
  stream straight into the stamping canvas, so it never exists as a file the rep
  could substitute.
  **The native fallback is NOT the gallery and must not be deleted with it.**
  When `getUserMedia` is unavailable or refused, `CaptureFields` hands over to a
  hidden `capture="environment"` input, which opens the device's own CAMERA app.
  It looks exactly like the picker that was removed, and removing it too would
  mean a rep on such a device cannot attach a photo at all — Rule 12 then blocks
  the save and they cannot log the visit. `tests/unit/capture-fields.test.ts`
  fails if either half of that moves: the gallery coming back, or the fallback
  going away. On a DESKTOP browser `capture` is only a hint and degrades to a
  file picker, so a laptop with no webcam has no route to a photo; reps are on
  phones, so that is accepted rather than solved.
  Whichever camera it is, the coordinates stamped into the image are read **at
  the moment of attaching**, not at page load — browsers strip EXIF geotags, so
  a live reading is both the only option and the harder one to fake.
- The stamp carries an approximate area name under the coordinates, via
  `/api/place` (server-side, so the User-Agent Nominatim's policy asks for can
  be set, no key reaches a browser, and the answer is cached in `place_cache`,
  migration 0007). It is decoration and is treated as such: a 3.5s timeout on
  the route, a 4s abort in the browser, and any failure simply omits the line.
  The coordinates and the time are never replaced by it, and no visit has ever
  failed to save because a place could not be named.
- **Two geocoders, chained, and the second one is the default.** `place_cache`
  first, then **Ola Maps** when a key is set, then **Nominatim**, then nothing.
  Ola is optional in the strong sense: with `OLA_MAPS_API_KEY` unset the route
  skips it WITHOUT a fetch and behaves exactly as it did before it existed,
  which is the supported configuration, not a degraded one.
  `docs/OLA-MAPS-SETUP.md` is what the client follows to switch it on.
  Four things hold this together:
  - **Step 2 is a SLOT, not a provider.** It held Mappls first, whose free tier
    turned out to be about fifty lookups a month; swapping in Ola changed the
    route by four lines and the rest of the chain not at all. Whatever fills it
    next has the same contract: return a label in the app's own format, or say
    nothing and get out of the way. Mappls was DELETED rather than left dormant
    — git history is a better archive than an unwired provider confusing the
    next reader, and dead code costs bundle bytes in a budget with ~106 KiB
    spare. That is the opposite call from the dormant *columns* elsewhere in
    this file, and deliberately: restoring a column needs a migration,
    restoring a module needs `git revert`.
  - **The 3.5s budget is SPLIT, not doubled** — 1.5s for Ola, the rest for
    Nominatim. Giving each its own full timeout would make the worst case 7s
    against a browser that aborts at 4s, so every photo in a slow spot would
    wait longer and still get nothing. `tests/unit/ola.test.ts` asserts the
    arithmetic against `PLACE_TIMEOUT_MS` rather than restating the numbers.
  - **Both providers produce the SAME label.** `joinPlaceParts()` in `places.ts`
    is the only place a label is built; `formatPlace()` and `formatOlaPlace()`
    only decide which of their own fields feed it. They do not even agree on the
    SHAPE: Nominatim returns flat named keys, Ola returns a Google-style list of
    components tagged with `types`, so Ola's is found by asking what a component
    IS rather than reading a key. Ola's `formatted_address` is deliberately
    ignored — a courier's address does not fit under the coordinates.
  - **The cache stores the label, not its source.** That is what lets a key be
    added or removed, or the whole provider swapped, without invalidating a row.
  This changes the NAME only. GPS accuracy comes from the device and nothing
  here can move a pin, which is also why none of it touched the capture path or
  the location-hidden-during-a-visit rule above.
- The area name is deliberately NOT stored on `visits`. It is already burned
  into that visit's photograph, and `place_cache` can be joined on the rounded
  coordinates to recover it — see the query at the foot of 0007. A column would
  be a third copy of the same fact, and would mean redefining `log_visit()` for
  a convenience label.
- `photo_url` is written once and never again — the `visits_photo_final` trigger
  (0006) raises `FO008` on any UPDATE that changes it, for the service role too.
  Written as "any change at all" rather than "any change after `closed_at`" on
  purpose: a meeting never gets a `closed_at`, so the narrower rule would leave
  every meeting's evidence editable forever.
- Week figures are ALWAYS live: recomputed from `daily_plans` and `visits` on
  every read, never a frozen snapshot. Any reporting that needs one has to take
  it itself.
- **Closing a "Set" no longer moves it.** It used to: one row flipped Set →
  Done, so a session set in week 1 and held in week 3 counted as *Done in week
  1*. Stage 3 closes a loop by VISITING AGAIN — check in, log the visit that
  completes it — so there are two rows. The completing row carries
  `closes_visit_id`; the Set row keeps `lifecycle_status = 'Set'` and only gains
  a `closed_at`. Week 1 keeps its Sessions Set, week 3 earns its Sessions Done,
  and each week is credited with what happened in it.
  This is load-bearing arithmetic, not bookkeeping: flipping the row would have
  moved the credit **and** let the new row count as a second Done. Pending and
  the open-loops tile therefore both read `lifecycle_status = 'Set' AND
  closed_at IS NULL` — `getPendingVisits()` **and** `openLoopsByMember()`; miss
  the second and the tile never comes down.
- **Pending is what is still OWED**, which is a wider question than it used to
  ask. It listed visits at `lifecycle_status = 'Set'` — sessions and campus
  visits promised and not held — and missed every other kind of owing: a first
  meeting nobody chased, an approval nobody came back on, an invitation with no
  answer. Phase 2 stage 5 asks the vocabulary instead: **one row per institute
  whose CURRENT status is OPEN.** It holds no list of its own, so a status an
  admin adds and marks open appears there on the next request.
  Driven off `institutes.status` rather than off each visit, for three reasons:
  it is the same value as the badge on `/institutes` so the two cannot disagree;
  it collapses to ONE row for an institute visited five times; and it handles
  supersession across reps, since two reps share a campus and B logging "Session
  done" must take A's row off the screen.
  Scoping is RLS's, twice and differently: `institutes` is campus-scoped, which
  decides which rows exist; `visits` is `member = auth.uid() or is_admin()`,
  which decides only whether a row can be ATTRIBUTED. A rep therefore sees an
  open institute in their campus even when a colleague left it open, and the row
  says whose it is rather than hiding it.
- **Nothing is CLOSED from Pending, and a rep can now START from it.** Filing
  still happens inside the visit — the feedback form calls `close_visit()`,
  which writes the report, closes any earlier Set and stamps the check-out in
  one transaction — and there is still no check-out button and no rep-facing
  "abandon"; a visit nobody can finish is swept overnight by
  `sweep_open_checkins()`. What stage 5 adds is a way IN: `startFollowUp()` puts
  the institute on today's plan and **hands straight back to the Dashboard**.
  That is what keeps it inside the screen-ownership rule above — it seeds a row
  and never tracks one, so there is still exactly one screen where a visit is
  followed, and from the redirect onwards it is the ordinary check-in → log →
  report → auto-check-out chain with the same photo, gate and guarantee.
  **An admin's Pending is read-only** (D10): no campus, no field visits, and a
  launch would put the visit on the admin's own day. `startFollowUp()` refuses
  them itself rather than trusting the view.
- **`getUnreportedVisits()` on Pending must not be deleted**, however redundant
  it looks. Logging and filing are one submit but TWO RPCs, so a visit can exist
  unreported; overnight the sweep sets `checkout_missing`, `visitStatusOf()`
  then calls the plan entry "Completed", the Dashboard stops offering "Continue"
  and only ever showed today anyway. That block is the **only** thing in the app
  that produces a `/log?plan=` link for such a visit. Remove it and the report is
  owed for ever with nothing on screen to say so.
- **The closing report asks four things, plus two the status asks for**
  (Phase 2 stage 1, `docs/phase2-flow-rework-plan.md` §14): a free-text "How did
  it go?", person met as **name (required) + phone (optional)**, and — only when
  the status says so — ONE student count, with the session's topic and who took
  it. That is the whole form.
  The name and the phone were BOTH optional until the client's spec separated
  them, with a rule that a phone had to have a name beside it; so a report could
  name nobody at all, while a rep who never got a mobile had a field the form
  implied they owed. There is always a person; there is not always a number.
  Optional still means "may be absent", never "may be wrong" — a phone that is
  present is still ten digits, which `visits_met_phone_valid` would insist on
  regardless.
  **Withdrawing a field costs nothing, and that is by design.** Every field in
  `close_visit()` is a DEFAULTED parameter, so a question leaving the form is
  the app passing null — `feedback-actions.ts` does it explicitly at both call
  sites, with a comment, so a reader sees a decision rather than an omission.
  The column keeps its data and its vocabulary CHECK, `report-view.tsx` skips an
  empty value so a report filed under any version still renders, and bringing
  one back is a control. Withdrawn so far: is-the-institute-interested, the
  OUTCOME, the MANAGEMENT RESPONSE, the STUDENT RESPONSE, management interest
  LEVEL, designation, and everything the retired long report asked.
  **The head count is ONE number again.** 0009 built `students_reached`, 0022
  woke it as a second count (PRESENT and PARTICIPATED), and stage 1 retired it
  once more; the client's spec asks one question about students. The survivor is
  `students_attended` — unchanged since 0001, and the number every filed report
  already carries. It is not compulsory: a rep who did not count heads must
  still be able to file. `report-view.tsx` still labels the old second count by
  era, switching on `activities_conducted`, which only the long form ever wrote,
  so nothing already filed starts meaning something different.
  **The follow-up is NOT part of this form** and used not to be honest about it.
  `close_visit()` never wrote `follow_up_date` or `follow_up_time`, so on the
  recovery path the rep typed a date into a box that discarded it. The pair now
  lives in `visitSchema` alone, rendered on Log Visit beside the status that
  decides it, and stored by `log_visit()`. The rule is the status: OPEN requires
  a **date** (`enforce_follow_up_when_open`, FO016 — see Rule 5 above for why
  the time it also demanded from 0018 to 0023 is gone), CLOSED merely permits
  one. The "Is a next session set?" yes/no that used to
  gate them is gone — it was a second answer to the same question, and choosing
  an open status while answering "No" hid fields the schema still required, so
  the error named a box that was not on the screen.
  `tests/unit/feedback.test.ts` asserts the whole shape, not the two absences:
  **every field this form collects is one `close_visit()` writes.**
- **Campus scoping is a security boundary, not a filter.** `public.campuses`
  holds the university's own five campuses — the places reps work FROM — and is
  NOT `public.institutes`, which is the pipeline of prospect schools they work
  ON. A rep has exactly one campus (`profiles.campus_id`); an admin has none and
  sees everything, which is why the column is nullable and `my_campus()` returns
  null for them. `enforce_profile_campus` (FO021) holds both halves.
  Three doors, not one: `institutes_select`, `institutes_update` (which was
  `using (true) with check (true)` — any rep could edit any institute, readable
  or not) and `institute_status_history_select` (which exposed the whole
  registry's journey without touching `institutes`). Materials are scoped in
  **two** places, the table and the bucket, or the row is hidden and the file is
  not; a null `campus_id` there means every campus.
  **`log_visit()` and `close_visit()` MUST stay SECURITY INVOKER** — that is what
  makes campus scoping apply inside them, and a DEFINER rewrite would punch a
  hole straight through the boundary. The meeting-gate and presence triggers are
  SECURITY DEFINER and bypass RLS by design; leave them alone.
  A join against an unreadable institute returns **null, not an error**, so
  `institute-scope.ts` logs it and prints "Not in your campus" rather than
  "Unknown institute" — a scoping fault must not read like a deleted row.
- **`checkout_missing` is an admin's to set, never a rep's.** Deleting the rep's
  "close without check-out" button did not close the API path behind it —
  `daily_plans_update` is `member = auth.uid() or is_admin()`, so a rep could
  have set the column by hand. `guard_checkout_missing()` (FO020) is what
  actually removes the abandon button, and it stamps `checkout_closed_by` /
  `checkout_closed_at` itself rather than trusting a client. A null `_by` with a
  set `_at` means the nightly sweep did it; a name means an admin did, from the
  "Still checked in" panel on Overview — the same-day unblock for a rep whose
  visit was orphaned, since one open visit stops them working anywhere.
- A week runs Monday to Saturday for reporting, but counts Monday through
  Sunday: a Sunday's work folds into the week that just ended rather than
  falling out of every total. `weekEnd()` is the Saturday shown to the rep;
  `weekCountEnd()` is the Sunday every rollup query uses.
- Every date and time on a screen goes through `src/lib/dates.ts`, and nothing
  else may format one. Both the timezone (Asia/Kolkata) and the wording are
  fixed there, because a rendered date that depends on where the code runs is
  not a cosmetic bug: the server renders in UTC, an Indian browser renders in
  UTC+5:30, and once past local midnight the two disagree about the day, React
  refuses to hydrate (#418) and the app freezes until 05:30 IST. The month
  names are a table in that file rather than a locale lookup on purpose — CLDR
  revises abbreviations (en-GB's September became "Sept" in 2022), so asking a
  locale for the word makes the output depend on which ICU each end happens to
  ship. `tests/unit/dates.test.ts` reloads the module under five timezones and
  fails if either half is unpinned.
- Not the same thing: `weeks.ts` still does its week *arithmetic* in UTC, so a
  stored `YYYY-MM-DD` cannot drift; it only borrows dates.ts for the spelling.
- `todayISO()` in dates.ts is the app's single definition of "today", and the
  database has the matching one in `public.app_today()` (migration 0008). Both
  read the Asia/Kolkata calendar day, so the day turns over at midnight in
  India rather than at 05:30. **They have to be changed together.** The app
  writes `daily_plans.date` with one and `log_visit()` dates the visit and
  looks that plan row up with the other; if they disagree, a rep standing in
  front of a school is told it is not on today's plan. Migration 0008's header
  says the same thing from the SQL side, and the `app_today` suite in
  `tests/integration/rules.test.ts` fails loudly if only one of them moves.
  There is exactly one `todayISO()` in `src/` — `visits.ts` re-exports it, and
  a second copy is how the two halves drifted the first time.
- The materials library (Feature A, migration 0012) inverts the visit-photos
  shape: one private bucket the whole team READS, that only an admin may write.
  Size and type are enforced four times — the browser, the server action, the
  `materials_*_valid` CHECKs, and the bucket's own `file_size_limit` /
  `allowed_mime_types`, which is the layer a forged form cannot reach.
  **Materials are never compressed**, unlike visit photos: a poster or a fee
  sheet has to stay print-quality, so the 5 MiB cap is the only thing between
  the library and the 1 GB free tier. There is no retention job — a material
  stays until an admin deletes it. Deleting removes the storage object first and
  the row second, because a file with no row is invisible and permanent, while a
  row with no file merely renders as unavailable; the housekeeping query at the
  foot of 0012 lists both kinds of orphan.
- Visit photos are deleted automatically after
  `public.visit_photo_retention_days()` days (migration 0003, scheduled in
  0004). The visit rows, coordinates and timestamps are kept forever, so a row
  older than the window still has a `photo_url` whose file is gone: anything
  that displays a photo must treat a missing object as "expired", not an error.
