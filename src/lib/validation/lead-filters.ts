/**
 * The rep's lead filters: the model, shared by the server and the browser.
 *
 * ⚠ WHY THIS IS A SEPARATE MODULE FROM `lib/leads.ts`, WHICH IS WHERE ALL OF IT
 * USED TO LIVE. That file carries `import "server-only"`, and the filter panel
 * became a client component the moment a reader could tick twelve dropdowns —
 * so the panel cannot import the field table from there, and a panel that
 * hard-coded its own copy of the twelve labels is exactly the drift this file
 * exists to prevent. Same move, for the same reason, as `pipeline-report.ts`:
 * see its `cohortHref()` note. Everything here is pure, reads nothing and
 * imports nothing from the app, so both sides get the same twelve.
 *
 * `lib/leads.ts` RE-EXPORTS the whole of it, so every existing import of
 * `filterLeads`, `leadFilterParams`, `LeadFilters` and the option helpers from
 * `@/lib/leads` keeps working and there is still exactly one definition.
 *
 * ⚠ `LEAD_FILTER_FIELDS` BELOW IS THE ONLY LIST, AND THAT IS THE WHOLE POINT OF
 * THE FILE. `leads.ts:272-276` records the failure this replaces: a filter added
 * to `LeadFilters` and forgotten in `leadFilterParams()` narrows the SCREEN and
 * silently widens the DOWNLOAD, and nothing fails — the rep gets a PDF with rows
 * in it that they had filtered away, with nothing on the sheet to say so. That
 * was a rule to remember when there were three filters. At twelve it is a
 * certainty, so it is no longer a rule: `LeadFilters`' own KEYS are derived from
 * this table, and `filterLeads()`, `leadFilterParams()`, `readLeadFilters()` and
 * `leadFilterOptions()` all iterate it rather than naming fields. A thirteenth
 * filter is one row here and is then, by construction, read from the URL,
 * applied to the list, applied to the printout and carried between the two.
 * `leads-filter.test.ts` asserts that derivation directly, so the guard is
 * checked rather than merely described.
 *
 * ⚠ WITH EXACTLY THREE EXCEPTIONS, AND THEY ARE NAMED IN ONE PLACE TOO. `q`,
 * `from` and `to` are NOT rows in that table and cannot be: a free-text box and
 * a date range are not a `string[]` of values a rep ticked from a list, so every
 * consumer of the table — Set membership, `distinctSorted()` option lists, one
 * multi-select per row — is the wrong machinery for them. They live in
 * `LeadScalarFilters` below, which is the second list and the last one, and
 * `LEAD_SCALAR_FILTER_KEYS` is what the test's derivation guard checks the
 * model's keys against. So the rule is not "one list" but "two lists and no
 * third place": a filter is categorical and is a row, or it is scalar and is a
 * key, and either way the keys of `LeadFilters` prove which.
 *
 * ⚠ THERE IS NO MOBILE OR EMAIL FILTER, AND THE REASON IS MASKING. `my_leads()`
 * (migration 0081 §3) returns both as NULL for a masked row, so for those rows
 * the values are not withheld from the screen — they are absent from the
 * payload. Everything here filters the array that function returned and never
 * reads a table, which is what makes the mask hold THROUGH the filters:
 *   - a masked number can never become an option, because `distinctSorted()`
 *     drops blanks and a masked row's value is null;
 *   - a masked number can never be matched by the search, because the value
 *     being searched is null.
 * Both fall out of the data rather than from a rule, which is why there is no
 * `if (lead.masked)` anywhere in this file and must never be — `leads.ts:20-26`
 * is the standing version of that argument and it applies here unchanged.
 */

/**
 * One categorical filter: its URL parameter, its heading, and the `MyLead`
 * field it reads.
 *
 * `key` is the URL parameter AND the `LeadFilters` property, deliberately the
 * same string, so a reader of a URL can find the filter and vice versa.
 *
 * ⚠ `key` AND `field` DIFFER FOR FOUR OF THE TWELVE, and that is not untidiness
 * to clean up. `key` is a URL parameter — short, stable, and a thing a rep may
 * end up looking at in an address bar or a bookmark — while `field` is whatever
 * `MyLead` happens to call the column. `?payment=Approved` is the parameter;
 * `paymentStatus` is the property. Renaming the keys to match the fields would
 * break every bookmark anybody has, to gain a symmetry nothing reads.
 *
 * ORDER IS THE PANEL'S ORDER, and it follows the client's own export (the same
 * sequence as `LEAD_COLUMNS` in `validation/lead.ts` and the two tables) with
 * Source and Program lifted to the front, because those two are the filters a
 * rep reaches for and they were the only two that existed before this pass.
 */
export interface LeadFilterFieldDef {
  readonly key: string;
  readonly label: string;
  readonly field: string;
}

export const LEAD_FILTER_FIELDS = [
  { key: "source", label: "Source", field: "sourceName" },
  { key: "program", label: "Program", field: "programs" },
  { key: "verification", label: "Verification", field: "verificationStatus" },
  { key: "formInitiated", label: "Form Initiated", field: "formInitiated" },
  /*
   * ⚠ LABELLED "Application Status", READ FROM `paymentStatus`, KEYED
   * `payment`. Three names for one column and all three are deliberate: the
   * client's spreadsheet heading is "Payment Status" (so the database column and
   * `MyLead` property are `payment_status` / `paymentStatus`, and migration
   * 0078 §3 is where that is fixed), the client's own spec calls the FILTER
   * "Application Status", and the URL keeps the short `payment`. The two rep
   * tables still head the column "Payment" / "Payment Status" — renaming those
   * is Pass 2's business and `leads-print.test.ts` pins them meanwhile.
   */
  { key: "payment", label: "Application Status", field: "paymentStatus" },
  { key: "city", label: "City", field: "city" },
  { key: "state", label: "State", field: "state" },
  { key: "counsellorStatus", label: "Counsellor Status", field: "counsellorStatus" },
  { key: "counsellorName", label: "Counsellor Name", field: "counsellorName" },
  { key: "examGiven", label: "Exam Given", field: "examGiven" },
  { key: "interviewGiven", label: "Interview Given", field: "interviewGiven" },
  { key: "admission", label: "Admission", field: "admissionStatus" },
] as const satisfies readonly LeadFilterFieldDef[];

/** A filter's URL parameter, and its property on `LeadFilters`. */
export type LeadFilterKey = (typeof LEAD_FILTER_FIELDS)[number]["key"];

/**
 * The Source filter's key, named once so "every source regardless of the
 * picker" is not a string literal sitting in a page.
 *
 * ⚠ SOURCE IS THE ONE FILTER WITH A SECOND DOWNLOAD BEHIND IT. `/leads`'s
 * "All sources (PDF)" link is the ordinary printout with this key — and only
 * this key — emptied, so the sheet spans every source mapped to the rep while
 * still honouring their date range, their Application Status and their search.
 * See `leadAllSourcesParams()`, which is where that is actually done.
 *
 * It is NOT a privilege escalation and cannot become one: `my_leads()` already
 * returns only the sources mapped to the caller, so "all sources" means all of
 * THEIRS. The source filter narrows a set the database already scoped, and
 * dropping a narrowing can only ever widen back to that same set.
 */
export const LEAD_SOURCE_FILTER_KEY = "source" satisfies LeadFilterKey;

/** A `MyLead` property one of the twelve filters reads. */
export type LeadFilterField = (typeof LEAD_FILTER_FIELDS)[number]["field"];

/**
 * What the free-text box matches.
 *
 * ⚠ TWO FIELDS, NOT ONE, AND NOT TWELVE. The box used to say "Search by name"
 * and match the name alone, with a deliberate note on why widening it would
 * make the pickers beside it redundant. That argument held when there were two
 * pickers and it is now the other way round: every categorical column has its
 * OWN multi-select, so the one thing a rep cannot pick from a list is a value
 * that is unique per lead. There are exactly two of those on the row they are
 * allowed to see — the person's name and their application id — and an
 * application id is the number a counsellor reads down the phone, so searching
 * for it is the main reason to type anything at all.
 *
 * It stops there. Letting it match `verificationStatus` as well would mean a
 * query for "Yes" returning every lead whose exam was given, which is the
 * Verification dropdown's job and is a worse answer to the same question.
 *
 * ⚠ NEITHER OF THE TWO IS MASKED, which is why this list can be widened at all.
 * `mobile` and `email` are the masked pair and are absent from here on purpose:
 * see the module header. Adding either would not leak a masked value — the
 * value is null in the payload — but it would make a column that is blank for
 * some readers and not others silently searchable, and the honest place to say
 * no to that is here.
 */
export const LEAD_SEARCH_FIELDS = ["name", "applicationId"] as const;

export type LeadSearchField = (typeof LEAD_SEARCH_FIELDS)[number];

/**
 * The shape a row must have to be filtered — every field the twelve read, the
 * two the search reads, the one the date range reads, and nothing else.
 *
 * ⚠ `registrationDate` IS IN HERE AND NOT IN `LEAD_FILTER_FIELDS`, which is the
 * range's one structural footprint. It is a field the filter READS without
 * being a field the panel offers a list of values for — see
 * `LeadScalarFilters` for why a range cannot be a row in that table — so it
 * has to be named in the row contract or a caller could hand `filterLeads()`
 * rows with no date in them and have the range silently drop every one.
 *
 * ⚠ A STRUCTURAL CONTRACT RATHER THAN AN IMPORT OF `MyLead`, so this module
 * stays free of any dependency on the server-only one. `MyLead` satisfies it,
 * which TypeScript checks at every call site, and `filterLeads()` is generic
 * over it so passing `MyLead[]` still gets `MyLead[]` back rather than a
 * narrowed row that would drop the eighteen columns the two tables render.
 * That generic is load-bearing: `leads-filter.test.ts` asserts the whole row
 * comes back untouched, which is the regression that would otherwise print a
 * table of em dashes for data that was there.
 */
export type LeadFilterRow = {
  readonly [K in LeadFilterField | LeadSearchField | LeadRangeField]: string | null;
};

/**
 * The filters, as the URL carries them.
 *
 * ⚠ THE KEYS ARE DERIVED FROM THE TABLE, NOT TYPED OUT. That is what makes a
 * filter impossible to add here and forget in `leadFilterParams()` — the two
 * are now the same list. Writing the twelve out by hand would compile and would
 * reintroduce exactly the gap the module header describes.
 *
 * Each categorical filter is an ARRAY because every one is multi-select: a rep
 * narrowing to three cities is asking one question, not three. `[]` is "do not
 * filter on this", which is the same sentinel the empty string used to be and
 * for the same reason — no row's value can be blank-and-selected, because
 * `distinctSorted()` cannot offer a blank to select.
 */
export type LeadFilters = LeadScalarFilters & { [K in LeadFilterKey]: string[] };

/**
 * The three filters that are NOT categorical, and therefore NOT rows in
 * `LEAD_FILTER_FIELDS`.
 *
 * ⚠ `from` AND `to` ARE HANDLED LIKE `q`, NOT LIKE A FIELD, AND THAT IS THE
 * WHOLE DESIGN DECISION IN THIS BLOCK. A row in the field table means "a
 * `string[]` of values a rep ticked from a list of what their own rows contain",
 * and every consumer of that table — `filterLeads()`'s Set membership,
 * `leadFilterOptions()`'s `distinctSorted()`, the panel's one multi-select per
 * row — is written against exactly that shape. A RANGE is none of it: there are
 * two values rather than a list, neither is a value any row holds, there is no
 * option list to offer (the distinct values of a date column are nearly one per
 * row, which is why Registration Date never got a categorical filter), and the
 * test is an ORDER comparison rather than equality. Adding it as a thirteenth
 * row would have given it an option list it cannot fill and a Set test it
 * cannot pass, and `leadFilterOptions()` would have started offering four
 * hundred dates.
 *
 * So the range joins `q` on the scalar side: one explicit line in each of
 * `emptyLeadFilters()`, `filterLeads()`, `leadFilterParams()`,
 * `readLeadFilters()` and `describeLeadFilters()`, and the keys of this type are
 * what `leads-filter.test.ts`'s derivation guard checks the model against — so
 * a FOURTH scalar cannot be added here and forgotten in the PDF either.
 */
export type LeadScalarFilters = {
  /** The free-text box. */
  q: string;
  /** Inclusive lower bound on `registrationDate`, as `YYYY-MM-DD`. */
  from: string;
  /** Inclusive upper bound on `registrationDate`, as `YYYY-MM-DD`. */
  to: string;
};

/** The scalar keys, so every consumer below iterates one list rather than three. */
export const LEAD_SCALAR_FILTER_KEYS = ["q", "from", "to"] as const;

export type LeadScalarFilterKey = (typeof LEAD_SCALAR_FILTER_KEYS)[number];

/** Nothing selected, nothing typed: the state `/leads` opens in. */
export function emptyLeadFilters(): LeadFilters {
  const filters = { q: "", from: "", to: "" } as LeadFilters;
  for (const def of LEAD_FILTER_FIELDS) filters[def.key] = [];
  return filters;
}

/* ------------------------------------------------------------------ */
/* The registration-date range                                         */
/* ------------------------------------------------------------------ */

/**
 * The field the range filters on. One name, so the filter and the clause the
 * printout writes cannot end up describing different columns.
 */
export const LEAD_RANGE_FIELD = "registrationDate" as const;

/** The `MyLead` property the range reads. One field, so no list. */
export type LeadRangeField = typeof LEAD_RANGE_FIELD;

/** `<input type="date">`'s own format, which is also what the URL carries. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * ⚠ DAY/MONTH/YEAR, PINNED, WITH NO MONTH/DAY GUESSING.
 *
 * Migration 0081 stores `registration_date` as TEXT because Meritto writes
 * whatever the report author's locale produced, and `LEAD_COLUMNS` records why
 * the column therefore does not SORT. A range has to parse it anyway, so the
 * one thing that must not happen is a guess: `03/04/2026` is a real date under
 * both readings, five weeks apart, and a parser that tried both would silently
 * include or exclude a third of a month depending on which it preferred. The
 * client's exports are Indian and are day-first, so day-first is what is
 * written down here — and anything that does not match is treated as
 * UNPARSEABLE rather than as a date in some other order.
 *
 * ⚠ NO `new Date(value)` ANYWHERE NEAR IT. That constructor reads
 * `"03/04/2026"` as March 4th (US order, from the host's own ICU), parses
 * `"28/11/2026"` as Invalid Date, and resolves a bare date string against the
 * runtime's timezone — which is the nightly hydration outage `dates.ts`'s header
 * documents at length. The regex and the arithmetic below touch neither the
 * locale nor the zone.
 */
const DMY_DATE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * One `registrationDate` cell as `YYYY-MM-DD`, or null if it is blank or is not
 * a day-first date.
 *
 * ⚠ CALENDAR-VALIDATED, so `31/02/2026` is unparseable rather than rolling
 * forward to March 3rd. `Date.UTC` is used for the arithmetic ONLY — in UTC, so
 * no host zone can shift the day — and the result is checked field by field,
 * which is what catches the roll-over. Nothing here formats a date for a
 * screen, which is `dates.ts`'s job and is why this does not call into it:
 * `lead-filters.ts` is the pure module both the server pages and the client
 * panel import, and it imports nothing from the app.
 */
export function parseLeadRangeDate(value: string | null): string | null {
  const match = DMY_DATE.exec((value ?? "").trim());
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const at = new Date(Date.UTC(year, month - 1, day));
  if (
    at.getUTCFullYear() !== year ||
    at.getUTCMonth() !== month - 1 ||
    at.getUTCDate() !== day
  ) {
    return null;
  }
  return `${year}-${pad(month)}-${pad(day)}`;
}

/**
 * One end of the range as the URL gave it, or "" if it is not a usable bound.
 *
 * A hand-edited `?from=last+tuesday` is discarded rather than carried into the
 * panel as a date control showing nothing, and rather than silently filtering
 * every row out. Same tolerance `readLeadSort()` extends to a stale bookmark.
 *
 * ⚠ THE SHAPE TEST IS NOT ENOUGH, AND `?from=2026-13-45` IS THE PROOF. `ISO_DATE`
 * is `^\d{4}-\d{2}-\d{2}$`, which that string satisfies — so it used to be
 * accepted as a bound and compared as a STRING against real dates. On the `to`
 * side that is merely useless (no real date in 2026 exceeds "2026-13-45", so
 * the upper bound stops narrowing). On the `from` side it is the exact failure
 * the comment above says this function prevents: every real date in the year
 * sorts BELOW "2026-13-45", so every row is excluded and the screen reads "0
 * matching leads" with nothing to say why.
 *
 * So the bound is also checked against the CALENDAR, by round-tripping it
 * through the same `Date.UTC` field-by-field test `parseLeadRangeDate()` uses —
 * which is what catches both the impossible month and the February 31st case.
 * Pure arithmetic in UTC, no locale and no host zone, for the reason that
 * function's header gives at length.
 */
const CALENDAR_BOUND = (value: string): boolean => {
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const at = new Date(Date.UTC(year, month - 1, day));
  return (
    at.getUTCFullYear() === year &&
    at.getUTCMonth() === month - 1 &&
    at.getUTCDate() === day
  );
};

const readBound = (value: string | null | undefined): string => {
  if (typeof value !== "string") return "";
  const text = value.trim();
  return ISO_DATE.test(text) && CALENDAR_BOUND(text) ? text : "";
};

/** Whether the range is narrowing anything at all. */
export function leadRangeActive(filters: LeadFilters): boolean {
  return readBound(filters.from) !== "" || readBound(filters.to) !== "";
}

/**
 * The distinct, non-blank, sorted values of one column.
 *
 * ⚠ MOVED HERE FROM `leads.ts` AND STILL ONE DEFINITION — that file imports it
 * back for `listLeadProgramNames()`, which reads the admin's own column and is
 * not a filter at all. Two copies of this would be two answers to "what counts
 * as blank".
 *
 * BLANK CONTRIBUTES NO OPTION, which is now doing three jobs rather than one:
 * "" and null are how the sheet says "we were not told" and not a group anybody
 * would choose to look at; offering one would break the empty-array sentinel
 * above; and it is the line that keeps a MASKED mobile or email out of a picker,
 * because a masked row's value is null. The third is why this must not grow a
 * "(blank)" option as a convenience.
 *
 * Values are kept VERBATIM rather than trimmed. The blank test trims, so a cell
 * of spaces contributes nothing, but a value that survives is the string the
 * row actually holds — `filterLeads()` compares against it exactly and
 * `readLeadFilters()` does not trim either, so the URL round-trips a value with
 * an awkward space in it instead of quietly failing to match one.
 */
export function distinctSorted(values: readonly (string | null)[]): string[] {
  return [
    ...new Set(values.filter((value): value is string => (value ?? "").trim() !== "")),
  ].sort((a, b) => a.localeCompare(b));
}

/** Whether a lead's value for one field is a real value rather than a blank. */
const present = (value: string | null): value is string => (value ?? "").trim() !== "";

/**
 * ⚠ ONE DEFINITION, BECAUSE TWO SCREENS APPLY IT AND THEY MUST AGREE.
 *
 * `/leads` filters and pages; `/leads/print` filters and does not. If each held
 * its own copy, the printout would be "near enough" the rows the rep was
 * looking at — and the day somebody taught the list to match a city, the two
 * would quietly diverge and the download would be a different selection from
 * the screen it was launched from. "Filter, then download" is only a promise if
 * the filter is literally the same code.
 *
 * ⚠ OR WITHIN A FIELD, AND WITHIN A FIELD ONLY. Three cities ticked means "in
 * any of these three"; three cities and two programmes ticked means "in any of
 * those cities AND on either of those programmes". Anything else is unusable:
 * ORing across fields would make every extra tick WIDEN the list, so a rep
 * narrowing by city and then by programme would watch the count go up.
 *
 * ⚠ AND THE FIELDS ARE STILL INDEPENDENT `return false`s, which is the
 * regression `leads-filter.test.ts` owns. Each active filter rejects on its own,
 * so adding one narrows the set rather than replacing the others; the failure
 * mode of getting that wrong is a PDF with more rows in it than the screen.
 *
 * A BLANK VALUE IS EXCLUDED BY ANY SPECIFIC SELECTION and included when nothing
 * is selected. That used to fall out of the equality for free — a blank never
 * equals a named programme — and is now stated, because `present()` is also the
 * line that stops a hand-typed `?city=` in a URL from matching every row whose
 * city is missing.
 */
export function filterLeads<T extends LeadFilterRow>(
  leads: readonly T[],
  filters: LeadFilters,
): T[] {
  const needle = filters.q.trim().toLowerCase();

  /*
   * ⚠ THE RANGE IS RESOLVED ONCE, AND AN UNUSABLE BOUND IS NO BOUND. Both ends
   * are compared as `YYYY-MM-DD` STRINGS, which is a correct chronological
   * order for that format and needs no Date objects in the row loop — four
   * hundred rows would otherwise construct four hundred Dates per keystroke.
   */
  const from = readBound(filters.from);
  const to = readBound(filters.to);
  const ranged = from !== "" || to !== "";

  /*
   * Only the filters that are actually narrowing, resolved once rather than per
   * row. Twelve `Set`s over ~480 rows is nothing either way; what this really
   * buys is that the row loop below cannot accidentally treat an empty
   * selection as "match nothing", which is the one way "no filter" could invert
   * into "no rows".
   */
  const active = LEAD_FILTER_FIELDS.map(
    (def) => [def.field, new Set(filters[def.key])] as const,
  ).filter(([, chosen]) => chosen.size > 0);

  return leads.filter((lead) => {
    for (const [field, chosen] of active) {
      const value = lead[field as keyof T] as string | null;
      if (!present(value) || !chosen.has(value)) return false;
    }
    /*
     * ⚠ A BLANK OR UNPARSEABLE DATE IS EXCLUDED WHILE THE RANGE IS ACTIVE AND
     * INCLUDED WHEN IT IS NOT, which is exactly `present()`'s rule for a
     * categorical filter one line up — and it is the only defensible answer. A
     * row whose registration date is missing, or is in a format this parser
     * will not guess at, cannot be shown to be inside "1–30 November"; keeping
     * it would make the count a lie and would put rows on a printed sheet that
     * is headed with the range they are not in. With no range set the column is
     * not being asked about at all, so nothing is dropped.
     *
     * The DATE is what is bounded, not a timestamp: both ends are inclusive, so
     * `from=to=2026-11-28` keeps the leads registered that day.
     */
    if (ranged) {
      const on = parseLeadRangeDate(
        lead[LEAD_RANGE_FIELD as keyof T] as string | null,
      );
      if (on === null) return false;
      if (from !== "" && on < from) return false;
      if (to !== "" && on > to) return false;
    }
    if (needle) {
      const hit = LEAD_SEARCH_FIELDS.some((field) => {
        const value = lead[field as keyof T] as string | null;
        return present(value) && value.toLowerCase().includes(needle);
      });
      if (!hit) return false;
    }
    return true;
  });
}

/**
 * How many of these leads a date range is excluding because their registration
 * date cannot be read — not because they fall outside it.
 *
 * ⚠ IT EXISTS TO TELL TWO IDENTICAL-LOOKING EMPTY SCREENS APART. `filterLeads()`
 * drops a row whose `registrationDate` is blank or is not day-first whenever a
 * range is active, and that is the only defensible answer: a row with no
 * readable date cannot be SHOWN to be inside "1–30 November", and keeping it
 * would put rows on a printed sheet headed with a range they are not in. But
 * the rep sees the same "Nothing matches" either way, so "no lead registered
 * that week" and "none of your leads has a date this parser will read" are
 * indistinguishable — and the second is not a fact about the week, it is a fact
 * about the export. `registration_date` is free text out of Meritto (0081),
 * so a report author whose locale produced ISO or month-first dates makes EVERY
 * row unreadable, and the screen would simply go blank with no explanation.
 *
 * ⚠ COUNTED OVER THE ROWS THE OTHER FILTERS KEEP, NOT OVER EVERYTHING. A rep
 * who has narrowed to one source wants to know how many of THOSE have an
 * unreadable date; counting the whole snapshot would report a number that does
 * not correspond to anything on screen. So the categorical filters and the
 * search are applied exactly as `filterLeads()` applies them and only the range
 * is left out — which is why this takes the filters rather than a plain list.
 *
 * ⚠ ZERO WHEN NO RANGE IS SET, by construction rather than by the caller
 * remembering: with no range the column is not being asked about, nothing is
 * being dropped for it, and a notice saying "N dates could not be read" would
 * be true and irrelevant. The panel renders nothing on zero.
 *
 * Pure, so `leads-filter.test.ts` can pin it; it reads no database and is
 * imported by the client-side panel through this module like everything else
 * here.
 */
export function leadUnreadableDateCount<T extends LeadFilterRow>(
  leads: readonly T[],
  filters: LeadFilters,
): number {
  if (!leadRangeActive(filters)) return 0;

  /*
   * The same set minus the range, obtained by running the shared filter with
   * both bounds cleared rather than by reimplementing the categorical rules.
   * Two copies of "which rows is this screen about" is how this count comes to
   * disagree with the list it sits above.
   */
  const withoutRange = filterLeads(leads, { ...filters, from: "", to: "" });

  return withoutRange.filter(
    (lead) =>
      parseLeadRangeDate(
        lead[LEAD_RANGE_FIELD as keyof T] as string | null,
      ) === null,
  ).length;
}

/**
 * The filters as URL parameters — ENTRIES, not a record, and that is the
 * multi-select's one structural consequence.
 *
 * A `Record<string, string>` cannot express `?city=Surat&city=Rajkot`: the
 * second value overwrites the first, so a record would have silently reduced
 * every multi-select to whichever value happened to be last and the PDF would
 * have carried that one. `[string, string][]` is what `new URLSearchParams()`
 * takes for repeated keys, so the shape change is the fix rather than a
 * refactor. Callers build their own href from it — `/leads` appends `page`,
 * `/leads/print` appends nothing — which is why `auditHref()` is not used here
 * and still has its five other callers untouched.
 *
 * ⚠ THIS IS THE ONLY REASON THE PDF HONOURS A FILTER, and it no longer depends
 * on anybody remembering: the loop is over `LEAD_FILTER_FIELDS`, so a filter
 * cannot be in `LeadFilters` and missing from here. The old failure — a
 * narrowing the printout does not know about — is now a type error rather than
 * a silently wider download.
 *
 * Empty arrays and a blank `q` contribute nothing, so the common case is still
 * a clean `/leads` with no query string rather than `?q=&source=&program=`:
 * the same view with an uglier URL and a different cache key.
 */
export function leadFilterParams(filters: LeadFilters): [string, string][] {
  const params: [string, string][] = [];
  const q = filters.q.trim();
  if (q) params.push(["q", q]);
  /*
   * ⚠ THE RANGE RIDES HERE OR IT RIDES NOWHERE. This is the only thing that
   * carries a filter into the printout, the pager and the Download PDF link —
   * so a range that narrowed the screen and was left out of this would print a
   * sheet headed "1-30 November" with the whole year in it. Each end is written
   * only when it is a usable bound, so `?from=` never appears and a hand-typed
   * nonsense value is not round-tripped.
   */
  const from = readBound(filters.from);
  const to = readBound(filters.to);
  if (from) params.push(["from", from]);
  if (to) params.push(["to", to]);
  for (const def of LEAD_FILTER_FIELDS) {
    for (const value of filters[def.key]) {
      // A blank would be a parameter that matches nothing (see `present()`),
      // so it is dropped rather than round-tripped.
      if (value !== "") params.push([def.key, value]);
    }
  }
  return params;
}

/** What Next hands a page for one search parameter. */
type SearchParamValue = string | string[] | undefined;

/**
 * The URL's filters, read the same way by both screens.
 *
 * ⚠ SHARED SO THE PRINTOUT CANNOT READ FEWER PARAMETERS THAN THE LIST WROTE.
 * The old pages each picked their three apart by hand, and `leads-print.test.ts`
 * had to assert that `searchParams.program` appeared in both files because
 * nothing else would have noticed it missing from one. Twelve filters makes that
 * a losing game, so reading is one function over the same table: a parameter
 * the list writes is a parameter the printout reads, by construction.
 *
 * REPEATED KEYS, BOTH SHAPES. Next gives a string for `?city=Surat` and an
 * array for `?city=Surat&city=Rajkot`, so a single value has to be accepted as
 * well as a list or a one-city filter would be dropped. Blanks are discarded —
 * `?city=` is somebody hand-editing a URL, and `present()` would reject it
 * anyway, so it is better not to carry it into the panel as a ticked box that
 * cannot be found in the list.
 *
 * NOT TRIMMED, deliberately: see `distinctSorted()`. `q` IS trimmed, because a
 * typed query with a trailing space is a typo rather than a value.
 */
export function readLeadFilters(
  searchParams: Record<string, SearchParamValue>,
): LeadFilters {
  const filters = emptyLeadFilters();
  const raw = searchParams.q;
  filters.q = typeof raw === "string" ? raw.trim() : "";
  /*
   * ⚠ READ LIKE `q`, NOT LIKE A FIELD: one string each, and an ARRAY IS
   * IGNORED. `?from=a&from=b` is nonsense a hand-edited URL can produce, and
   * one date control means one date — guessing which of the two was meant would
   * be worse than opening with no bound. `readBound()` also discards anything
   * that is not `YYYY-MM-DD`, so a stale bookmark loses the range rather than
   * filtering every row away.
   */
  filters.from = readBound(typeof searchParams.from === "string" ? searchParams.from : "");
  filters.to = readBound(typeof searchParams.to === "string" ? searchParams.to : "");
  for (const def of LEAD_FILTER_FIELDS) {
    const value = searchParams[def.key];
    const list = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
    filters[def.key] = list.filter((entry) => entry !== "");
  }
  return filters;
}

/** Whether anything is narrowing the list — what the Clear all button needs. */
export function leadFiltersActive(filters: LeadFilters): boolean {
  if (filters.q.trim() !== "") return true;
  if (leadRangeActive(filters)) return true;
  return LEAD_FILTER_FIELDS.some((def) => filters[def.key].length > 0);
}

/** How many filters are narrowing the list, for the panel's own summary. */
export function leadFiltersActiveCount(filters: LeadFilters): number {
  let count = filters.q.trim() === "" ? 0 : 1;
  /*
   * ⚠ THE RANGE COUNTS AS ONE, WHETHER ONE END IS SET OR BOTH. "One per
   * narrowing field" is what the badge on the Filters toggle means, and a range
   * is one question about one column — counting From and To separately would
   * make the same narrowing read as 1 or 2 depending on whether the reader
   * happened to fill in both boxes.
   */
  if (leadRangeActive(filters)) count += 1;
  for (const def of LEAD_FILTER_FIELDS) {
    if (filters[def.key].length > 0) count += 1;
  }
  return count;
}

/**
 * Which filters produced a sheet, in words, for the printout's own header.
 *
 * ⚠ ON THE SHEET BECAUSE A PRINTOUT IS READ AWAY FROM THE SCREEN THAT MADE IT.
 * "180 leads" and "11 leads" look like the same document unless the narrowing
 * is written down, and a filtered list of strangers' contact details left on a
 * desk with no indication of what it is a list OF is worse than useless.
 *
 * ⚠ DERIVED FROM THE TABLE RATHER THAN A CLAUSE PER FILTER, which is the whole
 * reason it is a function here instead of JSX there. The print page used to
 * carry one hand-written `{filters.source && <> by source “{filters.source}”</>}`
 * per filter, with a comment asking the next person to add one — three was
 * manageable and twelve would not be, and a filter with no clause is a sheet
 * that is narrowed with nothing on the paper to say so. A thirteenth filter is
 * named here automatically.
 *
 * Values are joined with ", " and the whole clause quoted once, so three cities
 * read as `city “Rajkot, Surat, Vadodara”` rather than as three clauses. The
 * heading is lower-cased: these are read mid-sentence, after "filtered by".
 */
export function describeLeadFilters(filters: LeadFilters): string[] {
  const clauses: string[] = [];
  for (const def of LEAD_FILTER_FIELDS) {
    const values = filters[def.key];
    if (values.length > 0) {
      clauses.push(`${def.label.toLowerCase()} “${values.join(", ")}”`);
    }
  }
  /*
   * ⚠ THE RANGE IS NAMED ON THE SHEET, AND IT IS THE CLAUSE THE PRINTOUT MOST
   * NEEDS. A date range is the one narrowing that is invisible in the rows
   * themselves: a reader holding a sheet of eleven leads can see they are all
   * from one city, and cannot possibly see that November was asked for and
   * December was not.
   *
   * ⚠ THE BOUNDS ARE PRINTED AS `YYYY-MM-DD`, WHICH IS NOT WHAT THE COLUMN
   * UNDERNEATH SHOWS, AND THAT IS DELIBERATE TWICE OVER. First, it is what the
   * URL carries, so the sheet's header and the link that produced it say the
   * same thing. Second, it is unambiguous: the Registration Date column is
   * whatever spelling Meritto's report author's locale produced (0081 stores it
   * as text for that reason), so re-spelling the bounds into that same
   * day-first format would put "03/04/2026" on a page where it is precisely the
   * reading that cannot be assumed. This module also imports nothing from the
   * app — `dates.ts` owns every date a SCREEN formats and is not reachable from
   * here, by design; see the module header.
   */
  const from = readBound(filters.from);
  const to = readBound(filters.to);
  if (from && to) clauses.push(`registration date “${from} to ${to}”`);
  else if (from) clauses.push(`registration date “from ${from}”`);
  else if (to) clauses.push(`registration date “to ${to}”`);

  const q = filters.q.trim();
  // Last, because it is the one clause that is not a column: it reads as the
  // final qualification rather than as another field.
  if (q) clauses.push(`search “${q}”`);
  return clauses;
}

export type LeadFilterOptions = Record<LeadFilterKey, string[]>;

/**
 * Every picker's options, taken from the rows this rep was actually given.
 *
 * ⚠ BUILT FROM THE ROWS, NEVER FROM A CATALOGUE, which is what keeps a picker
 * incapable of offering a filter that finds nothing. Reading `lead_sources` for
 * the source list would offer every source the company has, including ones
 * mapped to somebody else, and a rep choosing one would get an empty list and
 * an obvious question. The same argument makes every other list the values
 * PRESENT rather than a vocabulary the app does not have — and for the eight
 * Format columns there IS no vocabulary: migration 0081 stores them as free
 * text precisely because they are somebody else's CRM's spelling.
 *
 * ⚠ AN EMPTY LIST IS HOW A FIELD EARNS NO FILTER. Every export the client has
 * sent so far carries none of the eight Format headings, so eight of these come
 * back `[]` today and the panel renders four controls rather than twelve. That
 * is the dynamic half of this pass: the control appears on its own the first
 * time one upload carries the column, with nothing to switch on.
 */
export function leadFilterOptions(leads: readonly LeadFilterRow[]): LeadFilterOptions {
  const options = {} as LeadFilterOptions;
  for (const def of LEAD_FILTER_FIELDS) {
    options[def.key] = distinctSorted(
      leads.map((lead) => lead[def.field as keyof LeadFilterRow] as string | null),
    );
  }
  return options;
}

/** One field's options. The whole set is `leadFilterOptions()`. */
export function leadFieldOptions(
  leads: readonly LeadFilterRow[],
  key: LeadFilterKey,
): string[] {
  const def = LEAD_FILTER_FIELDS.find((entry) => entry.key === key);
  if (!def) return [];
  return distinctSorted(
    leads.map((lead) => lead[def.field as keyof LeadFilterRow] as string | null),
  );
}

/**
 * The sources this rep has rows for.
 *
 * Kept as named helpers over `leadFieldOptions()` rather than deleted: they are
 * the two pickers that existed before this pass, they read better at the call
 * site than a stringly-keyed lookup, and `leads-filter.test.ts` has pinned
 * their blank rule since Pass 3.
 */
export function leadSourceOptions(leads: readonly LeadFilterRow[]): string[] {
  return leadFieldOptions(leads, "source");
}

/** The programs this rep has rows for. */
export function leadProgramOptions(leads: readonly LeadFilterRow[]): string[] {
  return leadFieldOptions(leads, "program");
}

/* ------------------------------------------------------------------ */
/* The screen's columns: which exist, which can be folded, which sort  */
/* ------------------------------------------------------------------ */

/**
 * The rep table's sixteen columns.
 *
 * ⚠ THIS IS DATA ABOUT THE COLUMNS, NOT THE COLUMNS THEMSELVES. The `<th>` and
 * `<td>` markup stays written out literally in `components/leads/leads-table.tsx`
 * and in `/leads/print`, and this table carries only what CODE needs to know
 * about each one: the storage key the column picker remembers it by, the
 * `MyLead` fields that decide whether it is blank throughout, which field it
 * sorts on, and whether it may be folded away or sorted at all.
 *
 * Writing the markup out rather than mapping this list is deliberate and is not
 * laziness. Three reasons, in order of how much they would cost to get wrong:
 *
 *   1. `leads-print.test.ts` asserts the HEADINGS and their ORDER against the
 *      source text of both tables — `>\s*Registration Date\s*<` and the
 *      position of each — because the screen and the printout being a different
 *      document from each other is a failure nobody notices until a rep
 *      compares the two. A mapped `{col.label}` satisfies none of those
 *      regexes: the heading would exist only as `label: "…"` in this file, and
 *      the ORDER of the printed columns would no longer be visible anywhere in
 *      the thing that prints them.
 *   2. The cells are not uniform. City / State composes two fields, Mobile and
 *      Email render "Hidden" from the row's own mask flag, and Name is the
 *      frozen column with a width and a truncation of its own. A map would need
 *      a branch per column inside it, which is the same markup with a layer of
 *      indirection on top.
 *   3. The printout renders ALL SIXTEEN unconditionally and has no picker, no
 *      freeze and no sort. It shares the column ORDER with the screen and
 *      nothing else, so a shared renderer would be a component with a mode
 *      switch rather than one less copy.
 *
 * The duplication that leaves — a label here and the same words in the markup —
 * is tied down by `leads-table.test.ts`, which asserts every label in this
 * table is a rendered heading in the component. That is the check worth having:
 * a picker offering "Verification" for a column headed "Verified" is the drift
 * this risks, and it is cheap to catch.
 *
 * ORDER IS RENDER ORDER, and it is the client's own export order with Name
 * first and the contact pair last. See `leads-table.tsx` for why the pair stays
 * last, and the two `hideable: false` entries below for why neither of them nor
 * Name can be folded away.
 */
export interface LeadColumnDef {
  /** Storage key for the column picker, and the `?sort=` value. */
  readonly key: string;
  /** The heading. Must match the `<th>` the table renders. */
  readonly label: string;
  /**
   * The `MyLead` fields this column DISPLAYS.
   *
   * A list because City / State shows two, and "is this column blank for every
   * one of this rep's leads?" has to mean both of them — a column folded away
   * for being empty while it had states in it would be a column of data a rep
   * cannot see and was never told about.
   */
  readonly fields: readonly string[];
  /** The field it orders by. Null when the column cannot be sorted. */
  readonly sortField: string | null;
  /**
   * Whether the picker may fold it away, and whether "blank throughout" hides
   * it. False for the three that must always be on screen.
   */
  readonly hideable: boolean;
}

export const LEAD_COLUMNS = [
  /*
   * ⚠ NAME IS NEVER HIDEABLE. It is the frozen column and the only thing that
   * identifies a row, so folding it away leaves a table of attributes belonging
   * to nobody — the same rule, for the same reason, that keeps "Institute" out
   * of the registry's picker (`institutes-browser.tsx`).
   */
  { key: "name", label: "Name", fields: ["name"], sortField: "name", hideable: false },
  { key: "location", label: "City / State", fields: ["city", "state"], sortField: "city", hideable: true },
  { key: "source", label: "Source", fields: ["sourceName"], sortField: "sourceName", hideable: true },
  { key: "program", label: "Program", fields: ["programs"], sortField: "programs", hideable: true },
  { key: "payment", label: "Payment", fields: ["paymentStatus"], sortField: "paymentStatus", hideable: true },
  { key: "admission", label: "Admission", fields: ["admissionStatus"], sortField: "admissionStatus", hideable: true },
  /*
   * ⚠ REGISTRATION DATE IS THE ONE HIDEABLE COLUMN THAT DOES NOT SORT, and that
   * is about honesty rather than effort. Migration 0081 stores it as TEXT
   * because Meritto writes whatever the report author's locale produced, so the
   * values are strings like "28/11/2026" — and sorting those as strings orders
   * them by DAY OF MONTH. A header that offers to sort and then produces a
   * meaningless order is worse than a header that does not offer: the reader
   * cannot tell the difference from a glance at fifteen rows. Parsing it is not
   * the fix either, for the reason 0081 gives for the column's type; the fix
   * would be the client exporting an unambiguous format.
   */
  { key: "registrationDate", label: "Registration Date", fields: ["registrationDate"], sortField: null, hideable: true },
  { key: "formInitiated", label: "Form Initiated", fields: ["formInitiated"], sortField: "formInitiated", hideable: true },
  { key: "verification", label: "Verification", fields: ["verificationStatus"], sortField: "verificationStatus", hideable: true },
  { key: "applicationId", label: "Application ID", fields: ["applicationId"], sortField: "applicationId", hideable: true },
  { key: "counsellorStatus", label: "Counsellor Status", fields: ["counsellorStatus"], sortField: "counsellorStatus", hideable: true },
  { key: "counsellorName", label: "Counsellor Name", fields: ["counsellorName"], sortField: "counsellorName", hideable: true },
  { key: "examGiven", label: "Exam Given", fields: ["examGiven"], sortField: "examGiven", hideable: true },
  { key: "interviewGiven", label: "Interview Given", fields: ["interviewGiven"], sortField: "interviewGiven", hideable: true },
  /*
   * ⚠ THE CONTACT PAIR: NEVER HIDDEN, NEVER SORTED, AND BOTH FOR MASKING
   * REASONS.
   *
   * NOT HIDEABLE because they are the two columns that can read "Hidden", and
   * "blank throughout" would hide exactly the wrong thing: a rep every one of
   * whose sources is masked has both columns full of the word Hidden and no
   * number in either — the all-blank rule reads the VALUE, which is null for a
   * masked row, so it would fold both away and the rep would lose the only
   * thing on screen telling them an admin withheld the contact details rather
   * than the spreadsheet never having had them. That distinction is the entire
   * reason `masked` is carried to the browser.
   *
   * NOT SORTABLE because ordering by a column whose value is null for some rows
   * and not others is an order that cannot be explained on screen — every
   * masked row collapses into one block at the end, which looks like a bug. It
   * leaks nothing (the mask is already visible as the word Hidden) and it
   * answers no question a rep has: a phone number is something you look up, not
   * an axis you read a list along.
   */
  { key: "mobile", label: "Mobile", fields: ["mobile"], sortField: null, hideable: false },
  { key: "email", label: "Email", fields: ["email"], sortField: null, hideable: false },
] as const satisfies readonly LeadColumnDef[];

export type LeadColumnKey = (typeof LEAD_COLUMNS)[number]["key"];

/** Every `MyLead` field some column displays. */
export type LeadColumnField = (typeof LEAD_COLUMNS)[number]["fields"][number];

/**
 * What the table needs of a row: the two keys it renders from, plus the cells.
 *
 * ⚠ A STRUCTURAL CONTRACT, SO THE TABLE COMPONENT NEED NOT IMPORT `MyLead`.
 * That type lives in `lib/leads.ts`, which carries `import "server-only"` — and
 * `leads-table.tsx` is a client component, so importing from there would be a
 * build error naming the marker package rather than the line that caused it.
 * `MyLead` satisfies this, which TypeScript checks at the call site.
 */
export type LeadTableRow = {
  readonly id: string;
  readonly masked: boolean;
} & { readonly [K in LeadColumnField]: string | null };

/** Every column key, for `useTableView`'s hidden count. */
export const LEAD_COLUMN_KEYS: readonly LeadColumnKey[] = LEAD_COLUMNS.map(
  (column) => column.key,
);

/** The columns the picker may offer — everything but Name and the contact pair. */
export const LEAD_HIDEABLE_COLUMNS = LEAD_COLUMNS.filter(
  (column) => column.hideable,
);

/**
 * Which columns carry nothing at all for this rep.
 *
 * ⚠ NOTHING CALLS THIS ANY MORE, AND THAT IS NOT AN OVERSIGHT. `/leads` used it
 * as its `defaultHidden`, which folded away every column blank across the rep's
 * snapshot; on live Meritto data that was the eight Format columns plus Program
 * and Admission, so the screen opened on roughly half of what `/leads/print`
 * prints — and the client reads one against the other. The screen now opens on
 * all sixteen and the picker is the only thing that folds a column.
 *
 * It is kept, exported and tested because it is a CORRECT answer to a question
 * that is still worth asking — "which of this rep's columns are empty" is what
 * a coverage note or an upload summary would want — and because the reasoning
 * below took three attempts to get right. It is not a page default, and
 * restoring it as one would reopen the screen-versus-PDF gap.
 *
 * ⚠ COMPUTED OVER THE REP'S FULL SET, NEVER THE FILTERED PAGE, and the caller
 * is what has to get that right. Over one page of fifteen rows a column would
 * appear and disappear as the reader paged or filtered — a table whose shape
 * moves under you — and a column that is blank on page one is routinely full on
 * page four. Over the whole snapshot it is a stable fact about the rep's data.
 *
 * ⚠ ANY NON-BLANK VALUE KEEPS A COLUMN. The test is not "mostly empty"; it is
 * "empty for every single lead". One lead with an interview recorded is reason
 * enough to show the column for all of them, with an em dash in the other
 * fourteen rows — because the alternative is data on the rep's own screen that
 * they cannot see and were not told about.
 *
 * ⚠ AND IT WOULD BE A DEFAULT, NOT A PERMISSION. Were it handed to
 * `useTableView()` as `defaultHidden` again, the column would stay in the
 * picker and one tick away, and the moment an upload carried a value it would
 * stop being hidden for everybody at once with nothing to switch on.
 * `table-view.ts`'s header makes the same point from the storage side and is
 * worth reading before changing either: hiding a column changes what is DRAWN
 * and nothing else. That it was only ever cosmetic is why it could be dropped
 * without a migration or a backfill.
 *
 * The three non-hideable columns are never returned, however blank they look —
 * see `LEAD_COLUMNS` for why the contact pair in particular must not be folded
 * away by this rule.
 */
export function blankLeadColumns(
  leads: readonly LeadTableRow[],
): LeadColumnKey[] {
  /*
   * ⚠ NO ROWS HIDES NOTHING, AND THIS GUARD IS NOT REDUNDANT. `[].every()` is
   * TRUE for every predicate, so without it a rep with no leads at all is told
   * that all thirteen columns are blank throughout — "there is no evidence of a
   * value" read as "there is evidence of no value". It does not show today,
   * because `/leads` renders its empty state instead of a table for that rep,
   * which is exactly what would make it a surprise later: the first caller to
   * render this table over an empty set gets a table with three columns and no
   * explanation.
   */
  if (leads.length === 0) return [];

  return LEAD_HIDEABLE_COLUMNS.filter((column) =>
    leads.every((lead) =>
      column.fields.every(
        (field) => !present(lead[field as keyof LeadTableRow] as string | null),
      ),
    ),
  ).map((column) => column.key);
}

/* ------------------------------------------------------------------ */
/* Sorting                                                             */
/* ------------------------------------------------------------------ */

export const LEAD_SORT_DIRECTIONS = ["asc", "desc"] as const;
export type LeadSortDirection = (typeof LEAD_SORT_DIRECTIONS)[number];

export interface LeadSort {
  key: LeadColumnKey;
  dir: LeadSortDirection;
}

/**
 * Name, ascending — which is deliberately the order `my_leads()` already
 * returns rows in (`order by l.name nulls last, l.id`).
 *
 * That makes the default sort a no-op rather than a second opinion: an
 * unsorted-looking `/leads` is in exactly the order it was before this pass,
 * and `leadViewParams()` emits no `?sort=` for it, so the common URL stays
 * clean and the default cannot drift away from the database's.
 */
export const DEFAULT_LEAD_SORT: LeadSort = { key: "name", dir: "asc" };

/** The columns a header may sort by. */
export const LEAD_SORTABLE_COLUMNS = LEAD_COLUMNS.filter(
  (column) => column.sortField !== null,
);

const sortFieldFor = (key: string): string | null =>
  LEAD_COLUMNS.find((column) => column.key === key)?.sortField ?? null;

/** Whether a header should offer to sort. */
export function leadColumnIsSortable(key: string): boolean {
  return sortFieldFor(key) !== null;
}

/**
 * The sort the URL asks for, or the default.
 *
 * ⚠ VALIDATED AGAINST THE COLUMN TABLE RATHER THAN TRUSTED. `?sort=mobile`
 * names a real column that deliberately does not sort, and `?sort=nonsense`
 * names nothing — both fall back to the default rather than producing an
 * un-ordered list or throwing, because this value arrives from an address bar
 * and a bookmark is allowed to be stale. Same for the direction.
 */
export function readLeadSort(
  searchParams: Record<string, SearchParamValue>,
): LeadSort {
  const rawKey = searchParams.sort;
  const rawDir = searchParams.dir;
  const key =
    typeof rawKey === "string" && leadColumnIsSortable(rawKey)
      ? (rawKey as LeadColumnKey)
      : DEFAULT_LEAD_SORT.key;
  const dir =
    typeof rawDir === "string" &&
    (LEAD_SORT_DIRECTIONS as readonly string[]).includes(rawDir)
      ? (rawDir as LeadSortDirection)
      : DEFAULT_LEAD_SORT.dir;
  return { key, dir };
}

/**
 * Where a header should point to sort by its own column.
 *
 * The active column REVERSES; every other column starts at the direction that
 * is useful first — which here is ascending for all of them, because every
 * sortable column on this table is text and A–Z is what a reader means by
 * sorting a name, a city or a status. `pipeline-report.ts`'s version of this
 * starts a COUNT column descending ("who has the most" being the question a
 * reader taps a number for); there are no counts on this table, so that branch
 * has nothing to apply to.
 */
export function nextLeadSortDirection(
  key: string,
  current: LeadSort,
): LeadSortDirection {
  if (current.key === key) return current.dir === "asc" ? "desc" : "asc";
  return "asc";
}

/**
 * The rows in the reader's order.
 *
 * ⚠ CALLED BEFORE PAGINATION, AND THAT IS THE CALLER'S JOB TO GET RIGHT.
 * Sorting the fifteen rows of one page would order each page within itself and
 * leave the pages in the old order — so "sorted by city" would mean the first
 * fifteen names alphabetically, arranged by city. The whole filtered set is
 * sorted and then sliced; `leads-table.test.ts` asserts that with a set bigger
 * than a page.
 *
 * ⚠ BLANKS LAST IN BOTH DIRECTIONS, which is the one rule that is not a
 * reversal. Reversing them would put a screenful of em dashes at the top of a
 * descending sort, which is never what a reader asking for an order wants — and
 * it is the same choice `my_leads()` makes in SQL with `nulls last`. The
 * direction orders the VALUES; the blanks are not values.
 *
 * Tie-broken by `id` so the order is TOTAL and therefore stable: two leads with
 * the same city must not swap places between two renders of the same page, and
 * `Array.prototype.sort` being stable does not help when the input order itself
 * came from a previous sort.
 */
export function sortLeads<T extends LeadTableRow>(
  leads: readonly T[],
  sort: LeadSort,
): T[] {
  const field = sortFieldFor(sort.key);
  // An unsortable or unknown key leaves the order alone rather than inventing
  // one. `readLeadSort()` should already have prevented this; a direct caller
  // passing a bad key gets the rows as they came.
  if (!field) return [...leads];

  const factor = sort.dir === "desc" ? -1 : 1;
  return [...leads].sort((a, b) => {
    const left = a[field as keyof T] as string | null;
    const right = b[field as keyof T] as string | null;
    const leftHas = present(left);
    const rightHas = present(right);
    if (!leftHas && !rightHas) return a.id.localeCompare(b.id);
    if (!leftHas) return 1;
    if (!rightHas) return -1;
    const compared = left.localeCompare(right, undefined, {
      // So "APP-2" sorts before "APP-10" rather than after it, and a city list
      // is not reordered by case.
      numeric: true,
      sensitivity: "base",
    });
    if (compared !== 0) return compared * factor;
    return a.id.localeCompare(b.id);
  });
}

/* ------------------------------------------------------------------ */
/* The URL both screens share                                          */
/* ------------------------------------------------------------------ */

/**
 * Everything that decides WHAT a reader is looking at: the filters and the
 * order.
 *
 * ⚠ THIS, NOT `leadFilterParams()`, IS WHAT EVERY LINK AND EVERY PUSH IS BUILT
 * FROM, and the reason is a bug it would otherwise be very easy to ship: the
 * filter panel rebuilds the whole URL on every change, so a panel that built it
 * from the filters alone would SILENTLY DROP THE SORT the moment a reader
 * ticked a city. Same for the pager, the Download PDF link and Clear all. One
 * builder for all of them means the two halves of "what am I looking at" cannot
 * come apart.
 *
 * The sort is omitted when it is the default, so a clean `/leads` has no query
 * string at all and the common case keeps one cache key.
 *
 * `page` is deliberately NOT here — a filter or a sort change resets to page
 * one, and the printout has no pages. `/leads`'s pager appends it itself.
 */
export function leadViewParams(
  filters: LeadFilters,
  sort: LeadSort = DEFAULT_LEAD_SORT,
): [string, string][] {
  const params = leadFilterParams(filters);
  if (sort.key !== DEFAULT_LEAD_SORT.key || sort.dir !== DEFAULT_LEAD_SORT.dir) {
    params.push(["sort", sort.key]);
    params.push(["dir", sort.dir]);
  }
  return params;
}

/**
 * The same view with the SOURCE narrowing dropped and everything else kept.
 *
 * What `/leads`'s second download link is built from. A rep working one source
 * at a time still wants one sheet covering all of them, and before this they
 * had to clear the Source picker, download, then tick it back — losing their
 * place for a printout they could describe in a sentence.
 *
 * ⚠ ONE KEY EMPTIED, NOTHING ELSE TOUCHED, and it is spread from the caller's
 * own filters rather than built from `emptyLeadFilters()` so that stays true by
 * construction. A date range, an Application Status, a search and the sort all
 * survive — "all sources" answers the Source question and no other, which is
 * the only reading that makes the second link worth having rather than a
 * duplicate of Clear all.
 *
 * ⚠ IT IS DELIBERATELY NOT HIDDEN WHEN NO SOURCE IS PICKED. With an empty
 * picker this returns exactly what `leadViewParams()` does, so the two links
 * point at the same sheet — and a link that vanished and reappeared as a rep
 * ticked a source would be a control they could not learn. It means the same
 * thing every time it is read: every source of mine, whatever the picker says.
 *
 * See `LEAD_SOURCE_FILTER_KEY` for why "all sources" is all of THEIRS.
 */
export function leadAllSourcesParams(
  filters: LeadFilters,
  sort: LeadSort = DEFAULT_LEAD_SORT,
): [string, string][] {
  return leadViewParams({ ...filters, [LEAD_SOURCE_FILTER_KEY]: [] }, sort);
}

/** `/leads` with these filters and this order. */
export function leadViewHref(
  filters: LeadFilters,
  sort: LeadSort = DEFAULT_LEAD_SORT,
): string {
  const query = new URLSearchParams(leadViewParams(filters, sort)).toString();
  return query ? `/leads?${query}` : "/leads";
}

/**
 * Where one header's sort link points: the same view, ordered by that column.
 *
 * Null for a column that does not sort, which is what `headerLabel()`'s
 * `sortHrefFor` contract uses to render plain text instead of a link.
 */
export function leadSortHref(
  key: string,
  filters: LeadFilters,
  current: LeadSort,
): string | null {
  if (!leadColumnIsSortable(key)) return null;
  return leadViewHref(filters, {
    key: key as LeadColumnKey,
    dir: nextLeadSortDirection(key, current),
  });
}
