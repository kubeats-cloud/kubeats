import Link from "next/link";
import { ArrowLeftIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { SectionTitle } from "@/components/section-title";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/states";
import { LeadStatusesPanel } from "@/components/settings/lead-statuses-panel";
import { LeadSubStatusesPanel } from "@/components/settings/lead-sub-statuses-panel";
import { ProgramsPanel } from "@/components/settings/programs-panel";
import { requireAdmin } from "@/lib/admin";
import { listCampuses } from "@/lib/campuses";
import { settled } from "@/lib/errors";
import {
  listLeadStatusRows,
  listLeadSubStatusRows,
  listProgramRows,
} from "@/lib/student-lead-admin";

export const metadata = { title: "Lead Management" };

/**
 * Lead Management Settings — the Student Lead module's configuration layer
 * (migration 0087, Pass 1 of 4).
 *
 * ⚠ ADMIN-ONLY THREE TIMES OVER, AND THE FIRST OF THE THREE IS INHERITED. It
 * sits under `/settings/*`, and `src/app/(app)/settings/layout.tsx` ends with
 * `if (!isAdmin(user)) notFound()` — which is in a layout precisely "so every
 * future settings sub-route inherits it instead of each page having to
 * remember". This is that future sub-route. `requireAdmin()` refuses here as
 * well, and every policy and both RPCs in 0087 are keyed on `is_admin()`
 * underneath.
 *
 * ⚠ SO IT NEEDS NO NAV SLOT AND NO `ADMIN_ONLY_PATHS` ENTRY, which is the whole
 * reason it lives at this address. `nav.ts` holds `/settings` in
 * `ADMIN_ONLY_PATHS` and `matches()` is prefix-based with a `/` boundary, so
 * `proxy.ts` already turns a rep or a team lead away from everything under it —
 * exactly as `/leads/manage/targets` inherits its gate from `/leads/manage`.
 * `nav.test.ts` therefore stays green untouched: all three bars are pinned at
 * their current lengths (8 / ≤8 / 6) and none of them gains an item.
 *
 * ⚠ ITS OWN ROUTE RATHER THAN THREE MORE CARDS ON `/settings`, for the reason
 * `/leads/manage` gives: that page already mounts nine panels including two
 * status vocabularies, and three more would make the one screen an admin uses
 * for everything unreadable. Reached from a card there, which is the distance
 * `/data`, `/materials/manage` and `/leads/manage` all sit at.
 *
 * EACH READ IS WRAPPED. All three already degrade to an empty list on a
 * database error, but `Promise.all` rejects as a whole if any one of them
 * rejects, and this screen carries three independent panels — one unreachable
 * catalogue should empty its own card, not replace the other two with an error.
 * The same arrangement `/settings` describes for its own six.
 */
export default async function LeadManagementPage() {
  const gate = await requireAdmin();
  if (!gate.ok) {
    return (
      <>
        <PageHeader eyebrow="Admin" title="Lead Management" />
        <ErrorState message={gate.error} />
      </>
    );
  }

  const [programs, statuses, subStatuses, campuses] = await Promise.all([
    settled(listProgramRows(), [], "lead-management:programs"),
    settled(listLeadStatusRows(), [], "lead-management:statuses"),
    settled(listLeadSubStatusRows(), [], "lead-management:sub-statuses"),
    // Active campuses only — the same list every other campus picker is given,
    // and the same list `campusIsActiveOrAll()` validates a submission against,
    // so the control cannot offer a campus the action would refuse.
    settled(listCampuses(), [], "lead-management:campuses"),
  ]);

  return (
    <>
      <PageHeader
        eyebrow="Admin"
        title="Lead Management"
        description="The programmes, statuses and sub-statuses the student lead pipeline uses."
      />

      <Button asChild variant="outline" className="mb-6 h-10">
        <Link href="/settings">
          <ArrowLeftIcon className="size-4" aria-hidden />
          Back to Settings
        </Link>
      </Button>

      {/*
        PROGRAMMES FIRST, THEN STATUSES, THEN SUB-STATUSES — the order a reader
        has to fill them in. Sub-statuses cannot be added before a status
        exists, and its own panel says so rather than rendering a picker with
        nothing in it.
      */}
      <SectionTitle>Programmes</SectionTitle>
      <ProgramsPanel programs={programs} campuses={campuses} />

      <SectionTitle className="mt-8">Lead statuses</SectionTitle>
      <LeadStatusesPanel statuses={statuses} campuses={campuses} />

      <SectionTitle className="mt-8">Sub statuses</SectionTitle>
      <LeadSubStatusesPanel statuses={statuses} subStatuses={subStatuses} />
    </>
  );
}
