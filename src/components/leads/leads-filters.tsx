"use client";

import { useRouter } from "next/navigation";
import { SearchIcon } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** A Radix Select cannot hold an empty string, so "any" needs a sentinel. */
const ALL = "__all__";

/**
 * The rep's leads filters.
 *
 * ⚠ THEY WRITE THE URL RATHER THAN FILTERING IN MEMORY, which is the opposite
 * of `institutes-browser.tsx` and is forced by the pagination. That screen
 * filters the list the server already sent, which is right when the whole list
 * is on the page; here the server slices to fifteen rows before rendering, so a
 * filter applied in the browser would narrow one page of fifteen and leave the
 * other pages untouched — the classic bug where searching finds nothing because
 * the match is on page four. The URL is therefore the single source of what is
 * being looked at, which also makes a filtered view something a rep can
 * bookmark or send to their lead.
 *
 * `page` IS DROPPED ON EVERY CHANGE. Narrowing from four pages to one while
 * sitting on page three would otherwise land on an empty list — `auditWindow()`
 * clamps the page to the new total, so the row count would be right and the
 * rows would be the last fifteen of a shorter list rather than the first.
 * Resetting to page one is what a reader means by "filter".
 *
 * ⚠ THE SOURCE LIST COMES FROM THE ROWS THE SERVER ALREADY RETURNED, so it can
 * only ever offer a source this rep is mapped to. There is no "Unassigned"
 * option and there must not be one: `my_leads()` excludes a null source
 * entirely, so the option would be a filter that always finds nothing and an
 * invitation to ask why. The `__unassigned__` sentinel the registry uses has no
 * counterpart here for that reason — the bucket is admin-only by construction,
 * not by a filter being left out.
 *
 * ⚠ THE PROGRAM PICKER IS THE SOURCE PICKER, TO THE CHARACTER, and the one
 * place it is allowed to differ is the empty set. A rep always has at least one
 * source — `my_leads()` returns nothing for an unmapped rep, so a row on this
 * screen implies a source — but the Programs column is EMPTY in every export
 * the client has sent so far, so `programs` being `[]` is the normal state
 * rather than an edge case. The control is therefore rendered DISABLED rather
 * than hidden: it reads "All programs", it cannot be opened onto a list
 * containing nothing but "All programs", and a rep who has been told the filter
 * exists can see that it exists and has nothing to offer yet. Hiding it would
 * make a column that is about to be populated look like a feature that was
 * never built, and the same control appears the moment one upload carries a
 * programme.
 */
export function LeadsFilters({
  sources,
  programs,
  q,
  source,
  program,
}: {
  sources: string[];
  programs: string[];
  q: string;
  source: string;
  program: string;
}) {
  const router = useRouter();

  /*
   * ⚠ THE SEARCH BOX IS UNCONTROLLED, and that is the fix for a real problem
   * rather than a shortcut. Holding it in `useState(q)` needs
   * `useEffect(() => setSearch(q), [q])` to stay in step with the URL after a
   * navigation — and setState inside an effect body is the cascading-render
   * antipattern React now warns about and this repo's eslint config refuses to
   * build.
   *
   * `defaultValue` plus a `key` does the same job with no state at all: the key
   * changes when the URL does, React remounts the input, and it mounts showing
   * whatever the URL says. The same remount-to-reset trick
   * `/institutes/page.tsx` uses on `InstitutesBrowser` and
   * `purposes-panel.tsx` uses on its campus editor.
   */
  function apply(next: { q?: string; source?: string; program?: string }) {
    const params = new URLSearchParams();
    const nextQ = (next.q ?? q).trim();
    const nextSource = next.source ?? source;
    const nextProgram = next.program ?? program;
    if (nextQ) params.set("q", nextQ);
    if (nextSource && nextSource !== ALL) params.set("source", nextSource);
    // The sentinel is turned back into an ABSENT parameter here and nowhere
    // else, which is what lets `filterLeads()` read "" as "all" and never have
    // to know `__all__` exists. Same line, same reason, as the source above.
    if (nextProgram && nextProgram !== ALL) params.set("program", nextProgram);
    const query = params.toString();
    router.push(query ? `/leads?${query}` : "/leads");
  }

  return (
    <div className="mb-4 flex flex-wrap items-end gap-3">
      <div className="min-w-[12rem] flex-1 space-y-2">
        <Label htmlFor="leads-search">Search by name</Label>
        {/*
          A form, so Enter submits and a phone keyboard shows "Go". Searching
          is a navigation here rather than a keystroke-by-keystroke filter —
          every change is a round trip, and firing one per character would be
          fifteen navigations for a ten-letter name.
        */}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const typed = new FormData(event.currentTarget).get("q");
            apply({ q: typeof typed === "string" ? typed : "" });
          }}
          className="relative"
        >
          <SearchIcon
            className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
            aria-hidden
          />
          <Input
            // Remounts when the URL's `q` changes, which is what resets the box
            // after a navigation without any state to keep in step.
            key={q}
            id="leads-search"
            name="q"
            type="search"
            className="h-11 pl-9"
            placeholder="Name"
            defaultValue={q}
          />
        </form>
      </div>

      <div className="min-w-[12rem] flex-1 space-y-2">
        <Label>Source</Label>
        <Select
          value={source || ALL}
          onValueChange={(next) => apply({ source: next })}
        >
          <SelectTrigger className="h-11 w-full" aria-label="Source">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All sources</SelectItem>
            {sources.map((name) => (
              <SelectItem key={name} value={name}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <div className="min-w-[12rem] flex-1 space-y-2">
        <Label>Program</Label>
        <Select
          value={program || ALL}
          onValueChange={(next) => apply({ program: next })}
        >
          {/* Disabled on an empty option set — see the module header for why
              that is the normal state of this column today, and why the
              control stays on the screen saying "All programs" rather than
              disappearing. */}
          <SelectTrigger
            className="h-11 w-full"
            aria-label="Program"
            disabled={programs.length === 0}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All programs</SelectItem>
            {programs.map((name) => (
              <SelectItem key={name} value={name}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
