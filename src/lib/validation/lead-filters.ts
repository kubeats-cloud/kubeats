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
 * The shape a row must have to be filtered — every field the twelve read plus
 * the two the search reads, and nothing else.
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
  readonly [K in LeadFilterField | LeadSearchField]: string | null;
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
export type LeadFilters = { q: string } & { [K in LeadFilterKey]: string[] };

/** Nothing selected, nothing typed: the state `/leads` opens in. */
export function emptyLeadFilters(): LeadFilters {
  const filters = { q: "" } as LeadFilters;
  for (const def of LEAD_FILTER_FIELDS) filters[def.key] = [];
  return filters;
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
  return LEAD_FILTER_FIELDS.some((def) => filters[def.key].length > 0);
}

/** How many filters are narrowing the list, for the panel's own summary. */
export function leadFiltersActiveCount(filters: LeadFilters): number {
  let count = filters.q.trim() === "" ? 0 : 1;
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
