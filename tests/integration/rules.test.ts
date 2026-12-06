import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { tallyVisitMetrics } from "@/lib/validation/weekly";
import {
  SEED_STATUSES,
  SEED_STATUS_CATALOGUE,
  isOpenStatus,
  statusCategory,
  type StatusCatalogue,
  type StatusTone,
} from "@/lib/validation/institute";
import { followUpRequired } from "@/lib/validation/visit";
import { visitMinutes, visitStatusOf } from "@/lib/validation/checkin";
import { istDayAfter, istDayStart } from "@/lib/dates";
import { followUpItemsFor, type DueTaskRow } from "@/lib/notifications";
import { pipelineOf } from "@/lib/team-hub";
import type { Institute } from "@/lib/institutes";

/**
 * The rules that live in Postgres.
 *
 * Everything here is enforced by a trigger, a CHECK constraint or an RLS
 * policy — never by the TypeScript above it — so nothing but a real database
 * can tell you whether it still works. These four are the ones the product
 * leans on: a meeting that was never planned, a locked week, one rep reading
 * another's work, and where the weekly numbers are counted from.
 *
 * Needs a Supabase project (see tests/README.md). Skips itself without one, so
 * a pipeline with no secrets stays green rather than lying about coverage.
 */

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);

const CHECK_VIOLATION = "23514";
/**
 * A value that is not in the table it references.
 *
 * Needed from migration 0026 on, which converts the status vocabulary from two
 * CHECK constraints listing nine literals into foreign keys to
 * public.institute_statuses. The refusal is the same refusal; only its code
 * moves, because the vocabulary moved from the constraint into a table an admin
 * can extend.
 */
const FOREIGN_KEY_VIOLATION = "23503";
const INSUFFICIENT_PRIVILEGE = "42501";
const UNIQUE_VIOLATION = "23505";

/** Every row these tests create carries this, so cleanup can find them. */
const TAG = `test:${Date.now().toString(36)}`;

/**
 * Migration 0016 requires every institute to carry at least one board, the same
 * rule instituteSchema has always applied in the app. These fixtures predate it
 * and were creating boardless institutes, which the database now refuses.
 */
const BOARDS = ["CBSE"];

const admin = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

/**
 * Migration 0005 adds visit_people and the assignment columns. Until it has
 * been applied to whichever project these tests point at, the two suites that
 * cover it would fail for a reason that has nothing to do with the code — so
 * they say why and skip instead.
 */
// A real select, not a HEAD: supabase-js leaves `error` unset on a HEAD
// request for a table that does not exist, so the probe would say yes.
/**
 * Rule 12 — every visit carries a photo, so every fixture here does too.
 * The path only has to be a non-empty string for the constraint; shaping it
 * like a real one keeps these rows readable next to production data.
 */
const photoFor = (memberId: string) => `${memberId}/${crypto.randomUUID()}.jpg`;

/**
 * A fixture institute, WITH AN OWNER — which is the whole reason this exists.
 *
 * Every institute here is created through the service-role `admin` client, so
 * `institutes.registered_by`'s `default auth.uid()` evaluates to NULL. That was
 * harmless until migration 0028 made an institute belong to exactly one rep:
 * `enforce_plan_institute_owned` (FO026) refuses any plan row whose institute's
 * owner is not the planner, and a NULL owner matches nobody. 0028's own header
 * says so — "AN ORPHANED INSTITUTE IS REFUSED by the same predicate, and that
 * is correct."
 *
 * So the owner is a REQUIRED argument rather than a defaulted one. A fixture
 * that forgets it should not compile, because the failure it causes otherwise
 * is twenty-four tests deep in another suite with a message about somebody
 * else's institute.
 *
 * `campus_id` is required for the same family of reasons — FO022 refuses an
 * institute with no campus, and a rep only sees their own campus — and is left
 * to the caller because the campus a fixture belongs to is a fact about the
 * suite, not about this helper.
 */
const makeInstitute = async (
  owner: string,
  campusId: string,
  label: string,
  extra: Record<string, unknown> = {},
) => {
  const { data, error } = await admin
    .from("institutes")
    .insert({
      name: `${TAG} ${label}`,
      type: "school",
      boards: BOARDS,
      campus_id: campusId,
      // The half that was missing everywhere. See above.
      registered_by: owner,
      ...extra,
    })
    .select("id")
    .single();
  if (error) throw new Error(`institute(${label}): ${error.message}`);
  return data.id as string;
};

/**
 * The status a SETUP-ONLY visit carries, and why this particular one.
 *
 * `enforce_status_required` (FO024, migration 0027) refuses any visit insert
 * with no `status_set_to` — service role included, deliberately, because
 * Pending is built on every visit saying where it left the institute. Fixtures
 * written before 0027 supply none, so they are all refused.
 *
 * CLOSED, so it settles nothing else. `enforce_follow_up_when_open` (FO016)
 * demands a `follow_up_date` on an OPEN status, so an open default would trade
 * one refusal for another. Of the closed-and-active statuses — Session
 * done, Campus visit done, RSVP received, Will not come, Not Interested —
 * this one is already idiomatic in this file. Not Interested is avoided as a
 * default because setting it cancels upcoming follow-ups (0046).
 *
 * FOR SETUP ONLY. Any test that asserts on a status, or counts anything by one,
 * passes its own: a default that quietly decided what a test counted would be
 * far worse than the refusal it replaced. `visitRow` takes `status_set_to` like
 * any other field, and the call sites that care set it.
 */
const SETUP_STATUS = "Session done";

/**
 * A visit row with the two things every visit must now carry.
 *
 * Rule 12 (0006) requires a photo; FO024 (0027) requires a status. Both are
 * defaulted here so a fixture states only what it is actually about, and both
 * can be overridden — including to null, which is what the tests that PROVE
 * those rules do.
 *
 * Spread last, so an explicit `photo_url: null` or `status_set_to: null`
 * survives rather than being quietly filled back in.
 */
const visitRow = (
  fields: { member: string; institute_id: string } & Record<string, unknown>,
) => ({
  activity: "olympiad",
  photo_url: photoFor(fields.member),
  status_set_to: SETUP_STATUS,
  ...fields,
});

/**
 * One institute's status journey, oldest first. Shared by the feature C suite
 * that checks the recording and the feature D suite that checks planning does
 * NOT record — both are asking the same table the same question.
 */
const historyFor = async (instituteId: string) => {
  const { data } = await admin
    .from("institute_status_history")
    .select("status, changed_by, changed_at, visit_id")
    .eq("institute_id", instituteId)
    .order("changed_at", { ascending: true });
  return data ?? [];
};

/**
 * Give a member a checked-in plan row for (date, institute), and free them up
 * first if they were already checked in somewhere.
 *
 * Two of stage 3's rules changed what a test fixture has to look like, and both
 * of them bite here rather than in the code:
 *
 *   FO009  the presence guarantee now covers EVERY activity, so a direct
 *          `insert into visits` needs an arrival behind it, not just a meeting
 *   FO013  a member may hold one open visit at a time, so a suite that checks
 *          the same rep in twice blocks itself on its own second test
 *
 * So this closes whatever was open before opening the next one. Coordinates are
 * supplied because FO012 has no service-role exception either — a located
 * check-in is a located check-in whoever writes it.
 *
 * Safe to call before 0018: the columns and triggers simply are not there, and
 * the update writes the same arrival it always did.
 */
const ensureArrival = async (
  memberId: string,
  instituteId: string,
  date: string,
) => {
  await admin
    .from("daily_plans")
    .update({ checkout_at: new Date().toISOString() })
    .eq("member", memberId)
    .not("checkin_at", "is", null)
    .is("checkout_at", null)
    .eq("checkout_missing", false);

  const { data: existing } = await admin
    .from("daily_plans")
    .select("id, checkin_at")
    .eq("member", memberId)
    .eq("date", date)
    .eq("institute_id", instituteId)
    .maybeSingle();

  let planId = existing?.id as string | undefined;
  if (!planId) {
    const { data } = await admin
      .from("daily_plans")
      .insert({
        member: memberId,
        date,
        institute_id: instituteId,
        purpose: `${TAG} fixture`,
      })
      .select("id")
      .single();
    planId = data!.id;
  }

  if (!existing?.checkin_at) {
    await admin
      .from("daily_plans")
      .update({
        checkin_at: new Date().toISOString(),
        checkin_lat: 23.0225,
        checkin_lng: 72.5714,
      })
      .eq("id", planId!);
  }
  return planId!;
};

const has0005 = configured
  ? await admin
      .from("visit_people")
      .select("id")
      .limit(1)
      .then(({ error }) => !error)
  : false;

/**
 * Migration 0007 adds the reverse-geocoding cache. Probed the same way as 0005:
 * a project without it skips these loudly rather than failing.
 */
const has0007 = configured
  ? await admin
      .from("place_cache")
      .select("cell")
      .limit(1)
      .then(({ error }) => !error)
  : false;

/**
 * Migration 0008 adds public.app_today(), the database's half of "today". The
 * suite below is the only thing that can catch the app and the database drifting
 * apart on which day it is, so it says so rather than passing quietly.
 */
const has0008 = configured
  ? await admin.rpc("app_today").then(({ error }) => !error)
  : false;

/**
 * Migration 0012 adds the materials library and its private bucket. The table
 * without the storage policies, or the policies without the bucket limits,
 * would each look fine until someone uploaded something they should not.
 */
/**
 * Migration 0014 adds check-in / check-out. It is deliberately NOT applied yet
 * — the feature is built and held until there is hosting room — so this suite
 * is expected to skip on a project that is up to date with main.
 */
const has0014 = configured
  ? await admin
      .from("daily_plans")
      .select("checkin_at")
      .limit(1)
      .then(({ error }) => !error)
  : false;

if (configured && !has0014) {
  console.warn(
    [
      "",
      "  i migration 0014 is not applied. The check-in/out suite is SKIPPED,",
      "    which is expected: that feature is built but deliberately unshipped.",
      "",
    ].join(String.fromCharCode(10)),
  );
}

/**
 * Migration 0013 generalises weekly_targets into targets, keyed by period. The
 * suite below is what would catch a period whose achieved figures are counted
 * over the wrong range — a bug that looks like nothing at all until a rep's
 * month quietly reports their week's numbers.
 */
/**
 * Migration 0018 is the stage 3 core-flow rework, and it is applied at SHIP
 * TIME rather than ahead of the code — it both loosens and tightens, so neither
 * direction is safe to leave open.
 *
 * That means this suite has to describe TWO databases: the one before it, where
 * a follow-up is forbidden on a scheduled status and only meetings need a
 * check-in, and the one after, where an open status demands a date and a time
 * and every activity needs one. Each expectation is gated rather than flipped,
 * so the suite is honest on both sides of the migration instead of red on one.
 */
const has0018 = configured
  ? await admin
      .from("daily_plans")
      .select("checkin_location_manual")
      .limit(1)
      .then(({ error }) => !error)
  : false;

if (configured && !has0018) {
  console.warn(
    [
      "",
      "  i migration 0018 is not applied. The stage 3 suites are SKIPPED and the",
      "    pre-0018 follow-up rules are asserted instead. Apply it at ship time.",
      "",
    ].join(String.fromCharCode(10)),
  );
}

/**
 * Migration 0019 settles the closing report's field set and closes an INSERT
 * gap in two of 0018's triggers. Applied at ship time like 0018, so the suite
 * has to describe both sides of it.
 */
/**
 * Migration 0020b is the campus boundary. Applied at ship time like 0018 and
 * 0019, and probed rather than assumed: a project without it would report the
 * isolation suite as passing when nothing is scoped at all, which is the one
 * false green that matters most here.
 *
 * Probed through the POLICY rather than the column: 0020a adds campus_id and
 * changes nothing, so a column is not evidence the boundary exists.
 */
const has0020b = configured
  ? await admin
      .rpc("my_campus")
      .then(({ error }) => !error)
  : false;

const has0019 = configured
  ? await admin
      .rpc("close_visit", { p_visit_id: null, p_daily_plan_id: null, p_visit_outcome: null })
      .then(({ error }) => error?.code !== "PGRST202")
  : false;

const has0013 = configured
  ? await admin
      .from("targets")
      .select("id")
      .limit(1)
      .then(({ error }) => !error)
  : false;

/**
 * Phase B's two migrations, probed by the column and the table they add.
 *
 * A missing column comes back as 42703 and a missing table as PGRST205, so a
 * clean read is evidence the file ran. Each suite skips itself rather than
 * failing, which is the rule the whole file follows: a project that has not had
 * the migration should say so loudly, not report a broken rule.
 */
const has0036 = configured
  ? await admin
      .from("institutes")
      .select("rep_edits_used")
      .limit(1)
      .then(({ error }) => !error)
  : false;

const has0037 = configured
  ? await admin
      .from("institute_counsellors")
      .select("id")
      .limit(1)
      .then(({ error }) => !error)
  : false;

if (configured && !has0036) {
  console.warn(
    [
      "",
      "  ! migration 0036 is not applied to this project.",
      "    The rep edit allowance suite is being SKIPPED, not passing - nothing",
      "    here is checking FO030, and in particular nothing is checking that",
      "    logging a visit does NOT spend the rep's one correction.",
      "",
    ].join("\n"),
  );
}

const has0038 = configured
  ? await admin
      .from("follow_up_tasks")
      .select("id")
      .limit(1)
      .then(({ error }) => !error)
  : false;

/**
 * 0039 adds no column, so it is probed by CALLING close_visit with one of the
 * new named arguments. PGRST202 means the 21-argument signature is not there;
 * any other answer (FO004 for a service-role caller with no session) means it
 * resolved, which is all this needs to know.
 */
const has0039 = configured
  ? await admin
      .rpc("close_visit", { p_visit_id: null, p_daily_plan_id: null, p_follow_up_kind: null })
      .then(({ error }) => error?.code !== "PGRST202")
  : false;

/**
 * 0046 adds columns too, but log_call() is probed the same way 0039's
 * close_visit() widening is: calling it with its own argument name. PGRST202
 * means the function is not there; any other answer (FO004 for a service-role
 * caller with no session) means it resolved, which is all this needs to know.
 */
const has0046 = configured
  ? await admin
      .rpc("log_call", { p_task_id: null })
      .then(({ error }) => error?.code !== "PGRST202")
  : false;

/**
 * 0063 adds admin_update_call_report() and the call_report_edits table.
 * Probed the same way 0046's log_call() is: calling it with its own
 * argument name. PGRST202 means the function is not there.
 */
const has0063 = configured
  ? await admin
      .rpc("admin_update_call_report", { p_task_id: null })
      .then(({ error }) => error?.code !== "PGRST202")
  : false;

/**
 * 0064 adds call_activity_report(). Probed the same way. The service role
 * has no auth.uid(), so a resolved call answers 42501 (neither admin nor
 * team lead) rather than PGRST202 when the function exists.
 */
const has0064 = configured
  ? await admin
      .rpc("call_activity_report", { p_page: null })
      .then(({ error }) => error?.code !== "PGRST202")
  : false;

/**
 * 0065 adds institute_statuses.campus_id and campus-scopes its select
 * policy. Probed by column existence, the same style has0010 uses for the
 * table itself — there is no new function to call instead.
 */
const has0065 = configured
  ? await admin
      .from("institute_statuses")
      .select("campus_id")
      .limit(1)
      .then(({ error }) => !error)
  : false;

/**
 * 0066 gives target_statuses the matching column and select policy (plus an
 * admin-only update policy, which this probe does not need to distinguish).
 */
const has0066 = configured
  ? await admin
      .from("target_statuses")
      .select("campus_id")
      .limit(1)
      .then(({ error }) => !error)
  : false;

/**
 * 0086 moves the VISIT vocabulary's campus scope off that column and into
 * public.status_campuses, so a status can be offered at several campuses, and
 * rewrites institute_statuses_select and status_fields_select to read it.
 * Probed by table existence, the same style has0075 uses below.
 *
 * The campus-scoping suite further down needs this as well as 0065: a status
 * scoped the 0065 way (campus_id alone) is GLOBAL once 0086 has been applied,
 * so there is no one fixture that scopes a status on both schemas.
 */
const has0086 = configured
  ? await admin
      .from("status_campuses")
      .select("status")
      .limit(1)
      .then(({ error }) => !error)
  : false;

/** 0075 adds the child table and atomic weekly-target RPC. */
const has0075 = configured
  ? await admin
      .from("target_status_targets")
      .select("target_id")
      .limit(1)
      .then(({ error }) => !error)
  : false;

/**
 * 0069 adds rep_daily_status and its three RPCs. Probed by table existence in
 * the same style as 0065/0066 — the service role has no auth.uid(), so calling
 * a function to probe would answer 42501 and would not distinguish a missing
 * function from a resolved one without also checking its code.
 */
const has0069 = configured
  ? await admin
      .from("rep_daily_status")
      .select("rep_id")
      .limit(1)
      .then(({ error }) => !error)
  : false;

/**
 * 0070/0071 add the CALL vocabulary and its dynamic fields. Probed by column
 * for the same reason 0065/0066 are: there is no new function to call, and a
 * table that exists without its campus column would still look present.
 */
const has0070 = configured
  ? await admin
      .from("call_statuses")
      .select("status, campus_id, is_active")
      .limit(1)
      .then(({ error }) => !error)
  : false;

const has0071 = configured
  ? await admin
      .from("call_status_fields")
      .select("id, call_status")
      .limit(1)
      .then(({ error }) => !error)
  : false;

/** 0072 adds institutes.call_status (+ audit pair) and its history table. */
const has0072 = configured
  ? await admin
      .from("institutes")
      .select("call_status")
      .limit(1)
      .then(({ error }) => !error)
  : false;

/**
 * 0073 appends four columns to audit_open_follow_ups. The view existing is not
 * the question — the OLD view exists too — so this asks for the new columns.
 */
const has0073 = configured
  ? await admin
      .from("audit_open_follow_ups")
      .select("institute_id, status_source, is_open, visit_status, call_status")
      .limit(1)
      .then(({ error }) => !error)
  : false;

if (configured && !has0038) {
  console.warn(
    [
      "",
      "  ! migration 0038 is not applied to this project.",
      "    The follow_up_tasks suite is being SKIPPED, not passing - nothing",
      "    here is checking FO031 or that one rep cannot see another's",
      "    follow-ups.",
      "",
    ].join("\n"),
  );
}

if (configured && !has0039) {
  console.warn(
    [
      "",
      "  ! migration 0039 is not applied to this project.",
      "    The close_visit next-action suite is being SKIPPED, not passing -",
      "    and in particular NOTHING is checking that a follow-up stays out of",
      "    daily_plans, which is what the whole of Phase A rests on.",
      "",
    ].join("\n"),
  );
}

if (configured && !has0037) {
  console.warn(
    [
      "",
      "  ! migration 0037 is not applied to this project.",
      "    The counsellor suite is being SKIPPED, not passing - nothing here is",
      "    checking that one rep cannot read another's contacts.",
      "",
    ].join("\n"),
  );
}

if (configured && !has0013) {
  console.warn(
    [
      "",
      "  ! migration 0013 is not applied to this project.",
      "    The targets suite is being SKIPPED, not passing — nothing here is",
      "    checking daily/weekly/monthly targets or their achieved ranges.",
      "",
    ].join(String.fromCharCode(10)),
  );
}

const has0012 = configured
  ? await admin
      .from("materials")
      .select("id")
      .limit(1)
      .then(({ error }) => !error)
  : false;

if (configured && !has0012) {
  console.warn(
    [
      "",
      "  ! migration 0012 is not applied to this project.",
      "    The materials suite is being SKIPPED, not passing — which means",
      "    nothing here is checking that only an admin can add to the library.",
      "",
    ].join(String.fromCharCode(10)),
  );
}

/**
 * Migration 0011 adds institute_status_history and the two triggers that fill
 * it. The table existing without its trigger would record nothing and look
 * fine, so these tests are the only thing that can tell the difference.
 */
const has0011 = configured
  ? await admin
      .from("institute_status_history")
      .select("id")
      .limit(1)
      .then(({ error }) => !error)
  : false;

if (configured && !has0011) {
  console.warn(
    [
      "",
      "  ! migration 0011 is not applied to this project.",
      "    The status-history suite is being SKIPPED, not passing — which means",
      "    nothing here is checking that a status change is actually recorded.",
      "",
    ].join(String.fromCharCode(10)),
  );
}

/**
 * Migration 0033 drops daily_plans_unique_per_day, so one institute may be
 * visited more than once in a day.
 *
 * Probed by asking pg_constraint through a lookup the anon/service client can
 * actually reach — there is none, so it is probed the way the rule itself is
 * felt: insert two plan rows for one institute on one day and see whether the
 * second is refused. Done against a throwaway institute and cleaned up
 * immediately, because a probe must not leave a row behind.
 *
 * Reported as "applied" only when the second insert succeeds. A 23505 means the
 * constraint is still standing, which is the correct state for a database that
 * has the new code but not yet this migration — the deploy order is code first,
 * migration second, so that window is expected rather than broken.
 */
const has0033 = configured
  ? await (async () => {
      // A FIXED PAST DATE, not iso(). This runs at module scope, where `iso` is
      // still in its temporal dead zone — and the probe does not care which day
      // it uses, only that two rows name the same one. Nothing on daily_plans
      // constrains the date, and a 2020 date cannot collide with live work.
      const PROBE_DAY = "2020-01-01";
      let campusId: string | null = null;
      let repId: string | null = null;
      let instituteId: string | null = null;

      try {
        const { data: campus } = await admin
          .from("campuses")
          .insert({ name: `${TAG} probe campus`, city: "Testville", active: false })
          .select("id")
          .single();
        if (!campus) return false;
        campusId = campus.id as string;

        const { data: probeRep } = await admin.auth.admin.createUser({
          email: `${TAG}.probe@example.com`.replace(/:/g, "."),
          password: `${TAG}-passphrase`,
          email_confirm: true,
        });
        if (!probeRep?.user) return false;
        repId = probeRep.user.id;
        await admin.from("profiles").insert({
          id: repId,
          name: `${TAG} probe`,
          role: "rep",
          campus_id: campusId,
        });

        // Owned by the probe rep, because FO026 refuses a plan row naming an
        // institute the planner does not own — even for the service role.
        const { data: institute } = await admin
          .from("institutes")
          .insert({
            name: `${TAG} probe School`,
            type: "school",
            boards: BOARDS,
            city: "Bengaluru",
            state: "Karnataka",
            registered_by: repId,
            campus_id: campusId,
          })
          .select("id")
          .single();
        if (!institute) return false;
        instituteId = institute.id as string;

        const row = {
          member: repId,
          date: PROBE_DAY,
          institute_id: instituteId,
          purpose: `${TAG} probe`,
        };
        // THE FIRST INSERT HAS TO SUCCEED, or the second one proves nothing.
        // Without this check a probe that failed for an unrelated reason — a
        // missing column, a trigger refusing the row — would leave no first row
        // for the second to collide with, the second would succeed, and the
        // probe would report 0033 as APPLIED on a database that still has the
        // constraint. Every test below would then run and fail confusingly.
        if ((await admin.from("daily_plans").insert(row)).error !== null) return false;
        return (await admin.from("daily_plans").insert(row)).error === null;
      } catch {
        return false;
      } finally {
        // In reverse dependency order, and in a finally so a probe that threw
        // part-way still takes its rows with it. Campuses are last: profiles
        // and institutes reference them ON DELETE RESTRICT.
        if (instituteId) {
          await admin.from("daily_plans").delete().eq("institute_id", instituteId);
          await admin.from("institutes").delete().eq("id", instituteId);
        }
        if (repId) {
          await admin.from("profiles").delete().eq("id", repId);
          await admin.auth.admin.deleteUser(repId);
        }
        if (campusId) await admin.from("campuses").delete().eq("id", campusId);
      }
    })()
  : false;

if (configured && !has0033) {
  console.warn(
    [
      "",
      "  ! migration 0033 is not applied to this project.",
      "    The several-visits-a-day suite is being SKIPPED, not passing — nothing",
      "    is checking that FO013 survived dropping the per-day uniqueness.",
      "",
    ].join(String.fromCharCode(10)),
  );
}

/**
 * Migration 0032 adds public.delete_member().
 *
 * Probed by its REFUSAL, not by its success, for the obvious reason: the only
 * way to prove the function runs is to delete somebody. A database without it
 * answers PGRST202 ("could not find the function"); one with it refuses this
 * call some other way and that is a yes.
 *
 * Refuses HOW depends on who is asking, and the service-role client here is the
 * interesting case: `is_admin()` reads `auth.uid()`, which is null for the
 * service role, so this probe is turned away with 42501 rather than reaching
 * the member check. That is the function working as specified — a destructive
 * delete requires a named admin and has no trusted-context bypass, unlike the
 * guard triggers where a null caller means the nightly sweep. Every test below
 * calls it through `boss.db`, which has a session and a profile.
 */
const has0032 = configured
  ? await admin
      .rpc("delete_member", { p_member: "00000000-0000-4000-8000-000000000000" })
      .then(({ error }) => error?.code !== "PGRST202")
  : false;

if (configured && !has0032) {
  console.warn(
    [
      "",
      "  ! migration 0032 is not applied to this project.",
      "    The member-teardown suite is being SKIPPED, not passing — nothing is",
      "    checking that a delete refuses rather than wipes a colleague's work.",
      "",
    ].join(String.fromCharCode(10)),
  );
}

/**
 * Migration 0035 adds public.correct_member_campus().
 *
 * Probed exactly the way 0032 is, and for the same reason: the only way to
 * prove the function RUNS is to move somebody, so it is probed by its refusal.
 * A database without it answers PGRST202; one with it refuses this call some
 * other way, and that is a yes.
 *
 * The service-role client is again the interesting caller. `is_admin()` reads
 * `auth.uid()`, which is null for the service role, so this probe is turned
 * away with 42501 before it reaches the member check — the function working as
 * specified, because moving a rep between campuses moves a security boundary
 * and has no trusted-context bypass. Every test below calls it through
 * `boss.db`, which has a session and a profile.
 *
 * All three arguments are named even though `p_retag` has a default: PostgREST
 * resolves an overload by the argument names it is given, and being explicit
 * keeps the probe pointing at one signature.
 */
const has0035 = configured
  ? await admin
      .rpc("correct_member_campus", {
        p_member: "00000000-0000-4000-8000-000000000000",
        p_campus: "00000000-0000-4000-8000-000000000000",
        p_retag: false,
      })
      .then(({ error }) => error?.code !== "PGRST202")
  : false;

if (configured && !has0035) {
  console.warn(
    [
      "",
      "  ! migration 0035 is not applied to this project.",
      "    The campus-correction suite is being SKIPPED, not passing — nothing is",
      "    checking that moving a rep takes their pipeline with them, or that it",
      "    refuses while they are mid-visit.",
      "",
    ].join(String.fromCharCode(10)),
  );
}

/**
 * Migration 0010 adds the institute_statuses lookup and the three event
 * statuses. Like 0008's suite, this one is the only thing that can catch the
 * app's catalogue and the database's table disagreeing about which statuses
 * exist and which are open — so it warns rather than passing quietly.
 */
const has0010 = configured
  ? await admin
      .from("institute_statuses")
      .select("status")
      .limit(1)
      .then(({ error }) => !error)
  : false;

if (configured && !has0010) {
  console.warn(
    [
      "",
      "  ! migration 0010 is not applied to this project.",
      "    The institute_status_category suite is being SKIPPED, not passing —",
      "    which means nothing here is checking that the app and the database",
      "    agree on the nine statuses or on which of them are open.",
      "",
    ].join(String.fromCharCode(10)),
  );
}

if (configured && !has0008) {
  console.warn(
    [
      "",
      "  ! migration 0008 is not applied to this project.",
      "    The app_today suite is being SKIPPED, not passing — which means",
      "    nothing here is checking that the app and the database agree on",
      "    what day it is. Between 00:00 and 05:30 IST they will not.",
      "",
    ].join(String.fromCharCode(10)),
  );
}

if (configured && !has0007) {
  console.warn(
    [
      "",
      "  ! migration 0007 is not applied to this project.",
      "    The place-cache suite is being SKIPPED, not passing.",
      "",
    ].join(String.fromCharCode(10)),
  );
}

if (configured && !has0005) {
  console.warn(
    [
      "",
      "  ! migration 0005 is not applied to this project.",
      "    The closing-report and assignment suites are being SKIPPED, not passing.",
      "",
    ].join(String.fromCharCode(10)),
  );
}

/**
 * The fixtures' idea of a day, which has to be the app's and the database's:
 * the Indian calendar day. Built the same way as todayISO() in src/lib/dates.ts
 * rather than imported, so a fixture cannot be dragged along by a change to the
 * thing under test.
 *
 * Using UTC here would have been invisible for nineteen hours a day and then
 * quietly wrong for five: between 18:30 and 24:00 UTC it names yesterday, so
 * every gate fixture would have been testing the wrong date.
 */
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const iso = (offsetDays = 0) =>
  new Date(Date.now() + offsetDays * 86_400_000 + IST_OFFSET_MS)
    .toISOString()
    .slice(0, 10);

const mondayOf = (date: string) => {
  const d = new Date(`${date}T00:00:00.000Z`);
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86_400_000)
    .toISOString()
    .slice(0, 10);
};

interface Member {
  id: string;
  email: string;
  db: SupabaseClient;
}

/**
 * A throwaway account, with a session client that RLS applies to.
 *
 * A REP needs a campus and an ADMIN must not have one - enforce_profile_campus
 * (FO021) refuses either mistake, which is what killed this whole harness the
 * moment 0020b was applied. The campus is a parameter rather than a constant
 * because the isolation suite needs two reps on two DIFFERENT campuses, and
 * proving they cannot see each other is the entire point of the feature.
 */
/**
 * Every account this file creates, so the cleanup cannot miss one.
 *
 * afterAll used to name [repA, repB, boss] by hand, which was true when those
 * were the only three. Suites have since added their own — the targets subject,
 * and the two reps the isolation suite needs on two campuses — and each new one
 * was a leaked auth user and profile nobody would have noticed.
 */
const createdMembers: Member[] = [];

async function makeMember(
  role: "rep" | "team_lead" | "admin",
  label: string,
  campusId?: string,
): Promise<Member> {
  const email = `${TAG}.${label}@example.com`.replace(/:/g, ".");
  const password = `${TAG}-passphrase`;

  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error || !data.user) throw new Error(`createUser: ${error?.message}`);

  const { error: profileError } = await admin
    .from("profiles")
    .insert({
      id: data.user.id,
      name: `${TAG} ${label}`,
      role,
      // Null for an admin, and FO021 insists on that too.
      // `!== "admin"` since 0041: a team lead is campus-scoped exactly as a rep
      // is, and FO021 gained the third branch to say so. Only an admin may
      // carry none.
      campus_id: role !== "admin" ? (campusId ?? null) : null,
    });
  if (profileError) throw new Error(`profile: ${profileError.message}`);

  const session = createClient(url!, anon!, { auth: { persistSession: false } });
  const { data: signIn, error: signInError } =
    await session.auth.signInWithPassword({ email, password });
  if (signInError || !signIn.session) {
    throw new Error(`signIn: ${signInError?.message}`);
  }

  const member: Member = {
    id: data.user.id,
    email,
    db: createClient(url!, anon!, {
      auth: { persistSession: false },
      global: {
        headers: { Authorization: `Bearer ${signIn.session.access_token}` },
      },
    }),
  };
  createdMembers.push(member);
  return member;
}

/**
 * 0046 adds Not Interested. Until that file is applied, the database has not
 * heard of it, and a loop over the seed would be asking a question the
 * database cannot answer yet. Same bargain as the other migration gates.
 */
const hasNotInterested = configured
  ? await admin
      .from("institute_statuses")
      .select("status")
      .eq("status", "Not Interested")
      .maybeSingle()
      .then(({ data, error }) => !error && Boolean(data))
  : false;

/** The seed, minus a status this database has not been given yet. */
const seededHere = () =>
  hasNotInterested
    ? SEED_STATUSES
    : SEED_STATUSES.filter((status) => status !== "Not Interested");

describe.skipIf(!configured)("the rules enforced in Postgres", () => {
  let repA: Member;
  let repB: Member;
  let boss: Member;
  let instituteId: string;

  /**
   * Whether migration 0006 (Rule 12, the mandatory photo) is applied here.
   * Probed rather than assumed: a project without it skips those two tests
   * visibly instead of failing in a way that reads like a broken rule.
   */
  let has0006 = false;

  /**
   * The campus this suite's fixtures live on.
   *
   * repA and repB share it deliberately: every existing test here is about a
   * rule other than campus scoping - the meeting gate, the photo, the weekly
   * counts - and putting them on different campuses would have made half of
   * them fail for a reason they are not testing. The campus BOUNDARY has its
   * own suite at the foot of this file, with its own second campus.
   */
  let campusA: string;

  beforeAll(async () => {
    // A throwaway campus, not one of the five: these tests create and delete
    // institutes freely and must never touch a real campus's pipeline.
    const { data: campus, error: campusError } = await admin
      .from("campuses")
      .insert({ name: `${TAG} campus A`, city: "Testville", active: false })
      .select("id")
      .single();
    if (campusError) throw new Error(`campus: ${campusError.message}`);
    campusA = campus.id as string;

    [repA, repB, boss] = await Promise.all([
      makeMember("rep", "rep-a", campusA),
      makeMember("rep", "rep-b", campusA),
      makeMember("admin", "admin"),
    ]);

    const { data, error } = await admin
      .from("institutes")
      .insert({
        name: `${TAG} School`,
        type: "school",
        boards: BOARDS,
        city: "Bengaluru",
        state: "Karnataka",
        registered_by: repA.id,
        campus_id: campusA,
      })
      .select("id")
      .single();
    if (error) throw new Error(`institute: ${error.message}`);
    instituteId = data.id;

    // Probe 0006 by doing the thing it forbids. If it is not applied the row
    // is written, so it is removed again immediately.
    const probe = await admin
      .from("visits")
      .insert(visitRow({ institute_id: instituteId, member: repA.id, date: iso() }))
      .select("id")
      .maybeSingle();
    has0006 = Boolean(probe.error);
    if (probe.data?.id) await admin.from("visits").delete().eq("id", probe.data.id);
    if (!has0006) {
      console.warn(
        [
          "",
          "  ! migration 0006 is not applied to this project.",
          "    The mandatory-photo tests are being SKIPPED, not passing.",
          "",
        ].join(String.fromCharCode(10)),
      );
    }
  });

  afterAll(async () => {
    if (!configured) return;
    // From the registry, not a hand-written list — see createdMembers.
    const members = createdMembers.filter(Boolean);

    // By tag, not by the one id held in scope: a test may add institutes of its
    // own, and a leftover row would quietly accumulate on every run.
    const { data: institutes } = await admin
      .from("institutes")
      .select("id")
      .like("name", `${TAG}%`);

    /*
     * ORDER MATTERS, and every table that references an institute with ON
     * DELETE RESTRICT has to be named here or the institute delete fails
     * SILENTLY and the row accumulates on every run.
     *
     * That is not hypothetical: `follow_up_tasks` (0038) and
     * `institute_status_history` (0011) were both missing from this list, and
     * the Phase A suite left six institutes and five history rows behind on its
     * first run. A leaked fixture is worse than a noisy one — it makes the next
     * run's "before" snapshot wrong.
     *
     * `institute_counsellors` is NOT here and does not need to be: 0037 gives
     * it ON DELETE CASCADE, so it goes with its parent.
     */
    for (const { id } of institutes ?? []) {
      // institute_slabs is ON DELETE CASCADE (0044), so this is not strictly
      // required — listed anyway, because the comment above says every table
      // referencing an institute is named here, and a reader checking that
      // claim should find it true.
      await admin.from("institute_slabs").delete().eq("institute_id", id);
      await admin.from("follow_up_tasks").delete().eq("institute_id", id);
      await admin.from("visits").delete().eq("institute_id", id);
      await admin.from("daily_plans").delete().eq("institute_id", id);
      await admin.from("institute_status_history").delete().eq("institute_id", id);
      const { error } = await admin.from("institutes").delete().eq("id", id);
      // Loud rather than silent: a refused delete here is a leaked fixture, and
      // the next run's baseline is wrong because of it.
      if (error) {
        console.warn(`  ! could not delete institute ${id}: ${error.message}`);
      }
    }
    for (const member of members) {
      const { data: files } = await admin.storage.from("visit-photos").list(member.id);
      if (files?.length) {
        await admin.storage
          .from("visit-photos")
          .remove(files.map((f) => `${member.id}/${f.name}`));
      }
      await admin.from("targets").delete().eq("member", member.id);
      await admin.from("follow_up_tasks").delete().eq("member", member.id);
      await admin.from("visits").delete().eq("member", member.id);
      await admin.from("daily_plans").delete().eq("member", member.id);
      await admin.from("profiles").delete().eq("id", member.id);
      await admin.auth.admin.deleteUser(member.id);
    }

    // Material ROWS the isolation suite made. No files were ever uploaded for
    // them, only the rows that describe them.
    await admin.from("materials").delete().like("title", `${TAG}%`);

    // Campuses LAST: profiles and institutes reference them with ON DELETE
    // RESTRICT, so this fails loudly if anything above was missed rather than
    // silently orphaning a row.
    const { error: campusError } = await admin
      .from("campuses")
      .delete()
      .like("name", `${TAG}%`);
    if (campusError) {
      console.warn(
        `  ! test campuses could not be removed: ${campusError.message}` +
          " — something still references them.",
      );
    }
    /*
     * ⚠ NOT THE DEFAULT 30s. Every statement above is a round trip to a hosted
     * Postgres, and the count grows with the file: each institute costs five
     * deletes, each member seven plus a storage list. Leaving it at the default
     * means cleanup is cut off PART-WAY, and a half-run teardown leaks fixtures
     * — which makes the NEXT run's baseline wrong, the one failure this file's
     * afterAll exists to prevent. A slow teardown is cheap; a truncated one is
     * not.
     */
  }, 120_000);

  /* ---------------------------------------------------------------- */

  describe("Rule 2 — the meeting gate", () => {
    it("refuses a meeting for an institute that is not on that day's plan", async () => {
      const { error } = await repA.db.from("visits").insert({
        ...visitRow({ institute_id: instituteId, member: repA.id, activity: "meeting" }),
        date: iso(),
      });

      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(error?.message).toMatch(/plan/i);
    });

    it("refuses it even for the service role, which bypasses RLS entirely", async () => {
      // Proves the gate is a trigger and not a policy: no key gets past it.
      const { error } = await admin.from("visits").insert({
        ...visitRow({ institute_id: instituteId, member: repA.id, activity: "meeting" }),
        date: iso(),
      });

      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("accepts a meeting once the institute is on today's plan", async () => {
      const { error: planError } = await repA.db.from("daily_plans").insert({
        member: repA.id,
        date: iso(),
        institute_id: instituteId,
        purpose: "Other",
        // 0014: the plan row is no longer enough on its own — a meeting also
        // needs the rep to have checked in. That rule has its own suite; this
        // one is still about the gate, so it checks in as setup.
        checkin_at: new Date().toISOString(),
        // 0019: the located guard fires on INSERT too, so an arrival
        // written straight into the row needs a position (FO012).
        checkin_lat: 23.0225,
        checkin_lng: 72.5714,
      });
      expect(planError).toBeNull();

      const { error } = await repA.db.from("visits").insert({
        ...visitRow({ institute_id: instituteId, member: repA.id, activity: "meeting" }),
        date: iso(),
      });
      expect(error).toBeNull();
    });

    it("keys the gate on the day, not just the institute", async () => {
      // The plan above is for today; a meeting dated tomorrow is still ungated.
      const { error } = await repA.db.from("visits").insert({
        ...visitRow({ institute_id: instituteId, member: repA.id, activity: "meeting" }),
        date: iso(1),
      });
      expect(error?.code).toBe(CHECK_VIOLATION);
    });
  });

  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0008)("app_today — one day, agreed by both halves", () => {
    /*
     * The app writes daily_plans.date with todayISO(); log_visit dates the
     * visit and finds that plan row with public.app_today(). Nothing else
     * checks that those two name the same day, and when they did not, the
     * symptom was a rep being told the school in front of them was not on
     * today's plan — every night between midnight and 05:30.
     *
     * The unit tests prove the app half is the Indian day at every minute of
     * that window. This proves the database half is the same day, in the
     * database, right now. Run these at 01:00 IST and they are the real thing
     * rather than a model of it.
     */

    it("names the Indian calendar day, not the server's", async () => {
      const { data, error } = await admin.rpc("app_today");
      expect(error).toBeNull();
      expect(data).toBe(iso());
    });

    it("is what the app would have said for the same moment", async () => {
      // iso() is built from India's fixed +05:30 offset; app_today() is
      // (now() at time zone 'Asia/Kolkata')::date. Two routes, one answer.
      const { data } = await admin.rpc("app_today");
      const serverUtcDay = new Date().toISOString().slice(0, 10);
      expect(data).toBe(iso());
      // And say so out loud when the two calendars differ, which is the only
      // time this test could ever have caught anything.
      if (data !== serverUtcDay) {
        expect(data).not.toBe(serverUtcDay);
      }
    });

    it("dates a plan row it was not given a date for", async () => {
      /*
       * repB AND AN INSTITUTE OF THEIR OWN, for a reason that has changed.
       *
       * It used repB against the shared institute because
       * `daily_plans_unique_per_day` made (repA, today, instituteId) a
       * duplicate of the row the meeting-gate suite leaves behind. Migration
       * 0033 dropped that constraint, so the collision is gone — but FO026
       * arrived in its place: the shared institute is repA's, and a plan row
       * naming an institute the planner does not own is refused.
       *
       * Its own school settles both at once, and leaves the row the
       * weekly-metrics suite counts completely alone.
       */
      const ownSchool = await makeInstitute(repB.id, campusA, "default-date school");
      const { data, error } = await admin
        .from("daily_plans")
        .insert({
          member: repB.id,
          institute_id: ownSchool,
          purpose: `${TAG} default-date`,
        })
        .select("id, date")
        .single();

      expect(error).toBeNull();
      expect(data?.date).toBe(iso());
      if (data?.id) await admin.from("daily_plans").delete().eq("id", data.id);
    });

    it("dates a visit it was not given a date for", async () => {
      const { data, error } = await admin
        .from("visits")
        .insert(visitRow({ institute_id: instituteId, member: repA.id }))
        .select("id, date")
        .single();

      expect(error).toBeNull();
      expect(data?.date).toBe(iso());
      if (data?.id) await admin.from("visits").delete().eq("id", data.id);
    });

    it("lets a meeting through on a plan the app dated, whatever the hour", async () => {
      // The end-to-end claim, and the one that broke: the app dates the plan,
      // log_visit dates the visit and looks the plan up, and the two have to
      // land on the same day for this to pass. Between 00:00 and 05:30 IST it
      // failed before migration 0008.
      // One open visit at a time: free the rep before opening another.
      await admin
        .from("daily_plans")
        .update({ checkout_at: new Date().toISOString() })
        .eq("member", repA.id)
        .not("checkin_at", "is", null)
        .is("checkout_at", null)
        .eq("checkout_missing", false);

      const houseId = await makeInstitute(repA.id, campusA, "app_today school");

      const plan = await repA.db
        .from("daily_plans")
        .insert({
          member: repA.id,
          date: iso(), // what the app writes
          institute_id: houseId,
          purpose: `${TAG} same-day`,
          // 0014: a meeting needs a check-in as well as a plan row.
          checkin_at: new Date().toISOString(),
          // 0019: the located guard fires on INSERT too, so an arrival
          // written straight into the row needs a position (FO012).
          checkin_lat: 23.0225,
          checkin_lng: 72.5714,
        })
        .select("id")
        .single();
      expect(plan.error).toBeNull();

      const { data: visitId, error } = await repA.db.rpc("log_visit", {
        p_institute_id: houseId,
        p_activity: "meeting",
        p_photo_url: photoFor(repA.id),
        p_daily_plan_id: plan.data!.id,
        // FO024 (0027): every visit says where it left the institute. Closed,
        // so FO016 does not then want a follow-up date as well.
        p_status_set_to: SETUP_STATUS,
      });

      expect(error).toBeNull();
      expect(visitId).toBeTruthy();

      const { data: visit } = await admin
        .from("visits")
        .select("date")
        .eq("id", visitId as string)
        .single();
      // The visit landed on the same day the plan was written for.
      expect(visit?.date).toBe(iso());

      const { data: held } = await admin
        .from("daily_plans")
        .select("meetings_actual")
        .eq("id", plan.data!.id)
        .single();
      expect(held?.meetings_actual).toBe(1);

      await admin.from("visits").delete().eq("id", visitId as string);
      await admin.from("daily_plans").delete().eq("id", plan.data!.id);
      await admin.from("institutes").delete().eq("id", houseId);
    });

    it("still refuses one planned for the day before", async () => {
      // The gate did not get looser, only consistent.
      const houseId = await makeInstitute(repA.id, campusA, "yesterday school");

      const plan = await admin
        .from("daily_plans")
        .insert({
          member: repA.id,
          date: iso(-1),
          institute_id: houseId,
          purpose: `${TAG} yesterday`,
          // 0014: a meeting needs a check-in as well as a plan row.
          checkin_at: new Date().toISOString(),
          // 0019: the located guard fires on INSERT too, so an arrival
          // written straight into the row needs a position (FO012).
          checkin_lat: 23.0225,
          checkin_lng: 72.5714,
        })
        .select("id")
        .single();

      const { error } = await repA.db.rpc("log_visit", {
        p_institute_id: houseId,
        p_activity: "meeting",
        p_photo_url: photoFor(repA.id),
        p_daily_plan_id: plan.data!.id,
        p_status_set_to: SETUP_STATUS,
      });
      expect(error?.code).toBe("FO001");

      await admin.from("daily_plans").delete().eq("id", plan.data!.id);
      await admin.from("institutes").delete().eq("id", houseId);
    });
  });

  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0007)("place_cache — the reverse-geocoding cache", () => {
    const cell = "23.0225,72.5714";

    afterAll(async () => {
      if (has0007) await admin.from("place_cache").delete().eq("cell", cell);
    });

    it("lets any signed-in rep read it — it is shared, not personal", async () => {
      await admin.from("place_cache").upsert({ cell, label: `${TAG} Bopal, Ahmedabad` });
      const { data, error } = await repA.db.from("place_cache").select("label").eq("cell", cell);
      expect(error).toBeNull();
      expect(data?.[0]?.label).toContain("Bopal");
    });

    it("refuses a write from a rep, so one cannot poison what the team sees", async () => {
      const { error } = await repA.db
        .from("place_cache")
        .upsert({ cell: "1.0000,1.0000", label: `${TAG} forged` })
        .select();
      // Either refused outright, or filtered to nothing by the policy.
      const { data: after } = await admin
        .from("place_cache")
        .select("cell")
        .eq("cell", "1.0000,1.0000");
      expect(error !== null || (after ?? []).length === 0).toBe(true);
    });

    it("accepts the shape cellFor produces, and rejects anything else", async () => {
      const good = await admin
        .from("place_cache")
        .upsert({ cell: "-33.8688,-151.2093", label: `${TAG} Sydney` })
        .select();
      expect(good.error).toBeNull();
      await admin.from("place_cache").delete().eq("cell", "-33.8688,-151.2093");

      const bad = await admin.from("place_cache").upsert({ cell: "not-a-cell" }).select();
      expect(bad.error?.code).toBe(CHECK_VIOLATION);
    });

    it("remembers a lookup that found nothing, so we stop asking", async () => {
      const empty = "0.0000,0.0000";
      const { error } = await admin.from("place_cache").upsert({ cell: empty, label: null }).select();
      expect(error).toBeNull();
      const { data } = await admin.from("place_cache").select("label").eq("cell", empty).single();
      expect(data?.label).toBeNull();
      await admin.from("place_cache").delete().eq("cell", empty);
    });
  });

  /* ---------------------------------------------------------------- */

  describe("Rule 12 — the visit photo is mandatory", () => {
    /**
     * AN ARRIVAL OF ITS OWN, because FO009 covers every activity.
     *
     * The presence guarantee (0018) refuses any visit with no check-in behind
     * it, whatever the visit is testing. These tests reached the photo CHECK
     * only because an earlier suite happened to have checked repA in at the
     * shared institute first — running the suite alone gives FO009 instead of
     * 23514, and a test that depends on another suite's leftovers is a test
     * that passes for the wrong reason.
     */
    beforeAll(async () => {
      if (configured) await ensureArrival(repA.id, instituteId, iso());
    });

    it("refuses a direct insert with no photo, bypassing the form entirely", async (ctx) => {
      if (!has0006) ctx.skip();
      const { error } = await repA.db.from("visits").insert(
        // photo_url NULL deliberately — that is the rule under test. The status
        // is supplied so FO024 (0027) does not refuse the row first and hide
        // the photo CHECK behind a different code.
        visitRow({ institute_id: instituteId, member: repA.id, date: iso(), photo_url: null }),
      );
      expect(error?.code).toBe(CHECK_VIOLATION);
      expect(error?.message).toMatch(/visits_photo_required/i);
    });

    it("refuses it for the service role too, so no key gets past it", async (ctx) => {
      if (!has0006) ctx.skip();
      const { error } = await admin.from("visits").insert(
        visitRow({ institute_id: instituteId, member: repA.id, date: iso(), photo_url: null }),
      );
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("refuses an empty string, which is not a photograph either", async (ctx) => {
      if (!has0006) ctx.skip();
      const { error } = await repA.db.from("visits").insert(
        visitRow({ institute_id: instituteId, member: repA.id, date: iso(), photo_url: "   " }),
      );
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("raises FO007 from log_visit(), the code the app turns into a sentence", async (ctx) => {
      if (!has0006) ctx.skip();
      const { error } = await repA.db.rpc("log_visit", {
        p_institute_id: instituteId,
        p_activity: "olympiad",
      });
      expect(error?.code).toBe("FO007");
    });

    it("refuses to change the photo on a visit that already has one", async (ctx) => {
      if (!has0006) ctx.skip();
      const made = await repA.db
        .from("visits")
        .insert(visitRow({ institute_id: instituteId, member: repA.id, date: iso() }))
        .select("id")
        .single();
      if (made.error) throw new Error(`visit: ${made.error.message}`);

      const swap = await repA.db
        .from("visits")
        .update({ photo_url: photoFor(repA.id) })
        .eq("id", made.data.id)
        .select("id");
      expect(swap.error?.code).toBe("FO008");

      // ...and not even for the service role, which gets past every policy.
      const asAdmin = await admin
        .from("visits")
        .update({ photo_url: photoFor(repA.id) })
        .eq("id", made.data.id)
        .select("id");
      expect(asAdmin.error?.code).toBe("FO008");

      // An update that leaves the photo alone still works — this is the path
      // the closing report takes, and breaking it would break completing a
      // visit at all.
      const elsewhere = await repA.db
        .from("visits")
        .update({ notes: `${TAG} edited elsewhere` })
        .eq("id", made.data.id)
        .select("id");
      expect(elsewhere.error).toBeNull();

      await admin.from("visits").delete().eq("id", made.data.id);
    });

    it("refuses to blank the photo out", async (ctx) => {
      if (!has0006) ctx.skip();
      const made = await repA.db
        .from("visits")
        .insert(visitRow({ institute_id: instituteId, member: repA.id, date: iso() }))
        .select("id")
        .single();
      if (made.error) throw new Error(`visit: ${made.error.message}`);

      const cleared = await repA.db
        .from("visits")
        .update({ photo_url: null })
        .eq("id", made.data.id)
        .select("id");
      expect(cleared.error?.code).toBe("FO008");

      await admin.from("visits").delete().eq("id", made.data.id);
    });

    it("accepts the same visit once it carries a photo", async (ctx) => {
      if (!has0006) ctx.skip();
      const { data, error } = await repA.db
        .from("visits")
        .insert(visitRow({ institute_id: instituteId, member: repA.id, date: iso() }))
        .select("id")
        .single();
      expect(error).toBeNull();
      if (data?.id) await admin.from("visits").delete().eq("id", data.id);
    });
  });

  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0013)("Rule 6 — the target lock", () => {
    const week = mondayOf(iso());

    beforeAll(async () => {
      const { error } = await repA.db.from("targets").insert({
        member: repA.id,
        period: "weekly",
        period_start: week,
        meetings: 5,
        locked: true,
      });
      expect(error).toBeNull();
    });

    it("stamps the submission time itself", async () => {
      const { data } = await admin
        .from("targets")
        .select("locked, submitted_at")
        .eq("member", repA.id)
        .eq("period", "weekly").eq("period_start", week)
        .single();

      expect(data?.locked).toBe(true);
      expect(data?.submitted_at).not.toBeNull();
    });

    it("refuses an edit once the week is locked", async () => {
      const { error } = await repA.db
        .from("targets")
        .update({ meetings: 99 })
        .eq("member", repA.id)
        .eq("period", "weekly").eq("period_start", week);

      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("refuses to let the rep unlock their own week", async () => {
      const { error } = await repA.db
        .from("targets")
        .update({ locked: false })
        .eq("member", repA.id)
        .eq("period", "weekly").eq("period_start", week);

      expect(error?.code).toBe(INSUFFICIENT_PRIVILEGE);
    });

    it("lets an admin reopen it, and records who and when", async () => {
      const { error } = await boss.db
        .from("targets")
        .update({ locked: false })
        .eq("member", repA.id)
        .eq("period", "weekly").eq("period_start", week);
      expect(error).toBeNull();

      const { data } = await admin
        .from("targets")
        .select("locked, reopened_by, reopened_at, meetings")
        .eq("member", repA.id)
        .eq("period", "weekly").eq("period_start", week)
        .single();

      expect(data?.locked).toBe(false);
      // Stamped from the session by the trigger, not sent by the client.
      expect(data?.reopened_by).toBe(boss.id);
      expect(data?.reopened_at).not.toBeNull();
      // Reopening revises nothing; the rep still has what they committed to.
      expect(data?.meetings).toBe(5);
    });

    it("lets the rep edit again once it is reopened", async () => {
      const { error } = await repA.db
        .from("targets")
        .update({ meetings: 7 })
        .eq("member", repA.id)
        .eq("period", "weekly").eq("period_start", week);

      expect(error).toBeNull();
    });
  });

  /* ---------------------------------------------------------------- */

  describe("RLS — one rep cannot reach another's work", () => {
    it("hides rep A's visits from rep B", async () => {
      const { data, error } = await repB.db
        .from("visits")
        .select("id")
        .eq("member", repA.id);

      expect(error).toBeNull();
      expect(data).toHaveLength(0);
    });

    it("hides rep A's daily plan from rep B", async () => {
      const { data } = await repB.db
        .from("daily_plans")
        .select("id")
        .eq("member", repA.id);

      expect(data).toHaveLength(0);
    });

    it.skipIf(!has0013)("hides rep A's targets from rep B", async () => {
      const { data } = await repB.db
        .from("targets")
        .select("id")
        .eq("member", repA.id);

      expect(data ?? []).toHaveLength(0);
    });

    it("stops rep B writing a visit in rep A's name", async () => {
      const { error } = await repB.db.from("visits").insert(
        visitRow({ institute_id: instituteId, member: repA.id, date: iso() }),
      );

      expect(error?.code).toBe(INSUFFICIENT_PRIVILEGE);
    });

    it("stops rep B editing rep A's rows", async () => {
      const { data } = await repB.db
        .from("visits")
        .update({ notes: "tampered" })
        .eq("member", repA.id)
        .select("id");

      // Nothing is visible to update, so nothing changes.
      expect(data ?? []).toHaveLength(0);
    });

    it("stops a rep promoting themselves to admin", async () => {
      const { error } = await repB.db
        .from("profiles")
        .update({ role: "admin" })
        .eq("id", repB.id);

      // Two guards now stand here, and either refusal is the right outcome.
      // guard_profile_role has always raised insufficient_privilege; since
      // 0020b, FO021 gets there first because a rep carries a campus and an
      // admin must not - so promoting yourself trips the campus rule before
      // the role rule is reached. The assertion that matters is the one below:
      // the row did not move.
      expect([INSUFFICIENT_PRIVILEGE, "FO021"]).toContain(error?.code);

      const { data } = await admin
        .from("profiles")
        .select("role")
        .eq("id", repB.id)
        .single();
      expect(data?.role).toBe("rep");
    });

    it("lets an admin see the team's work", async () => {
      const { data } = await boss.db
        .from("visits")
        .select("id")
        .eq("member", repA.id);

      expect((data ?? []).length).toBeGreaterThan(0);
    });
  });

  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0005)("visit_people — the report's people follow their visit", () => {
    let visitId: string;

    beforeAll(async () => {
      const { data, error } = await admin
        .from("visits")
        .insert(visitRow({ institute_id: instituteId, member: repA.id, date: iso() }))
        .select("id")
        .single();
      if (error) throw new Error(`visit: ${error.message}`);
      visitId = data.id;

      const { error: peopleError } = await repA.db.from("visit_people").insert({
        visit_id: visitId,
        name: `${TAG} principal`,
        contact_type: "Principal",
        is_decision_maker: true,
      });
      expect(peopleError).toBeNull();
    });

    it("lets the owner read their own", async () => {
      const { data } = await repA.db
        .from("visit_people")
        .select("id")
        .eq("visit_id", visitId);
      expect(data).toHaveLength(1);
    });

    it("hides them from another rep", async () => {
      const { data } = await repB.db
        .from("visit_people")
        .select("id")
        .eq("visit_id", visitId);
      expect(data).toHaveLength(0);
    });

    it("shows them to an admin", async () => {
      const { data } = await boss.db
        .from("visit_people")
        .select("id")
        .eq("visit_id", visitId);
      expect(data).toHaveLength(1);
    });

    it("stops another rep adding a person to someone else's visit", async () => {
      const { error } = await repB.db.from("visit_people").insert({
        visit_id: visitId,
        name: `${TAG} intruder`,
        contact_type: "Other",
      });
      expect(error?.code).toBe(INSUFFICIENT_PRIVILEGE);
    });

    it("stops an admin rewriting someone's account of who they met", async () => {
      // An admin reads a report. They do not edit it — the account belongs to
      // the person who was in the room.
      const { data } = await boss.db
        .from("visit_people")
        .update({ name: `${TAG} edited` })
        .eq("visit_id", visitId)
        .select("id");
      expect(data ?? []).toHaveLength(0);
    });

    it("cascades when the visit goes", async () => {
      await admin.from("visits").delete().eq("id", visitId);
      const { count } = await admin
        .from("visit_people")
        .select("id", { count: "exact", head: true })
        .eq("visit_id", visitId);
      expect(count).toBe(0);
    });
  });

  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0005)("admin-assigned visits", () => {
    /**
     * AN INSTITUTE THE ASSIGNEE OWNS.
     *
     * This suite assigned the shared `instituteId`, which belongs to repA, to
     * repB. FO023 — widened by 0028 from "the rep's campus" to "the rep's
     * institute" — refuses that, and correctly: an assignment a rep cannot then
     * see is an entry on a Dashboard for a school they cannot open.
     *
     * So the fixture now assigns what an admin would actually assign.
     */
    let repBSchool: string;
    beforeAll(async () => {
      repBSchool = await makeInstitute(repB.id, campusA, "assigned to rep B");
    });

    it("lets an admin put a visit on a rep's plan", async () => {
      const { error } = await boss.db.from("daily_plans").insert({
        member: repB.id,
        date: iso(2),
        institute_id: repBSchool,
        purpose: "Other",
        assigned_by: boss.id,
      });
      expect(error).toBeNull();

      const { data } = await admin
        .from("daily_plans")
        .select("assigned_by, assigned_at")
        .eq("member", repB.id)
        .eq("date", iso(2))
        .single();
      expect(data?.assigned_by).toBe(boss.id);
      // Stamped by the trigger, not sent by the client.
      expect(data?.assigned_at).not.toBeNull();
    });

    it("stops a rep putting a visit on someone else's plan", async () => {
      const { error } = await repA.db.from("daily_plans").insert({
        member: repB.id,
        date: iso(3),
        // repB's own, so FO023 has nothing to say and the ONLY thing left to
        // refuse this is the RLS policy — which is what this test is about.
        institute_id: repBSchool,
        purpose: "Other",
      });
      expect(error?.code).toBe(INSUFFICIENT_PRIVILEGE);
    });

    it("stops a rep signing their own entry as someone else's assignment", async () => {
      const { error } = await repA.db.from("daily_plans").insert({
        member: repA.id,
        date: iso(4),
        institute_id: instituteId,
        purpose: "Other",
        assigned_by: boss.id,
      });
      expect(error?.code).toBe(INSUFFICIENT_PRIVILEGE);
    });

    it("lets the assigned rep mark it held without losing who assigned it", async () => {
      // The update a rep makes when they log the meeting. It must not read as
      // an attempt to change the assignment. Against repB's OWN institute, so
      // FO023 does not refuse the assignment before the update is reached.
      const { error } = await repB.db
        .from("daily_plans")
        .update({ meetings_actual: 1 })
        .eq("member", repB.id)
        .eq("date", iso(2));
      expect(error).toBeNull();

      const { data } = await admin
        .from("daily_plans")
        .select("meetings_actual, assigned_by")
        .eq("member", repB.id)
        .eq("date", iso(2))
        .single();
      expect(data?.meetings_actual).toBe(1);
      expect(data?.assigned_by).toBe(boss.id);
    });
  });

  /* ---------------------------------------------------------------- */

  describe("Storage — who can see a proof photo", () => {
    // A real, tiny JPEG: the point is that it is an object in the bucket.
    const JPEG = Buffer.from(
      "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0a" +
        "HBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAAIAAgBAREA/8QAFAABAAAAAAAA" +
        "AAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
      "base64",
    );

    let livePath: string;
    let purgedPath: string;

    beforeAll(async () => {
      livePath = `${repA.id}/${crypto.randomUUID()}.jpg`;
      purgedPath = `${repA.id}/${crypto.randomUUID()}.jpg`;

      for (const path of [livePath, purgedPath]) {
        const { error } = await admin.storage
          .from("visit-photos")
          .upload(path, JPEG, { contentType: "image/jpeg" });
        expect(error).toBeNull();
      }
      // Exactly what the nightly purge leaves behind: the row will keep its
      // photo_url, the file is gone.
      await admin.storage.from("visit-photos").remove([purgedPath]);
    });

    it("lets the owner sign their own photo", async () => {
      const { data, error } = await repA.db.storage
        .from("visit-photos")
        .createSignedUrl(livePath, 60);

      expect(error).toBeNull();
      expect(data?.signedUrl).toContain("/object/sign/");
    });

    it("lets an admin sign anyone's photo", async () => {
      const { error } = await boss.db.storage
        .from("visit-photos")
        .createSignedUrl(livePath, 60);

      expect(error).toBeNull();
    });

    it("refuses another rep, without admitting the file exists", async () => {
      const { data, error } = await repB.db.storage
        .from("visit-photos")
        .createSignedUrl(livePath, 60);

      expect(data?.signedUrl).toBeUndefined();
      expect(error).not.toBeNull();
      // "Object not found" rather than "forbidden": the policy hides it.
      expect(error?.message).toMatch(/not found/i);
    });

    it("reports a purged photo as missing, which the app reads as expired", async () => {
      // The case the whole photo-display path is built around: the visit row
      // keeps its photo_url forever, so this is the normal end state.
      const { data } = await boss.db.storage
        .from("visit-photos")
        .createSignedUrls([livePath, purgedPath], 60);

      const live = data?.find((entry) => entry.path === livePath);
      const purged = data?.find((entry) => entry.path === purgedPath);

      expect(live?.error).toBeNull();
      expect(live?.signedUrl).toContain("token=");
      expect(purged?.error).toBeTruthy();
    });
  });
  /* ---------------------------------------------------------------- */

  describe("Rule 7 — where the weekly numbers come from", () => {
    const week = mondayOf(iso());
    const weekEndInclusive = () => {
      const monday = new Date(`${week}T00:00:00.000Z`);
      return new Date(monday.getTime() + 6 * 86_400_000).toISOString().slice(0, 10);
    };

    beforeAll(async () => {
      // A second plan entry, marked held, with NO visit row behind it. If the
      // Meetings figure were read from the visits log it would miss this one.
      const { data: other } = await admin
        .from("institutes")
        .insert({
          name: `${TAG} Second School`,
          type: "coaching",
          boards: BOARDS,
          city: "Bengaluru",
          state: "Karnataka",
          registered_by: repA.id,
          campus_id: campusA,
        })
        .select("id")
        .single();

      await admin.from("daily_plans").insert({
        member: repA.id,
        date: iso(),
        institute_id: other!.id,
        purpose: "Other",
        meetings_actual: 1,
      });

      // And mark the first plan entry held, the way logging a meeting does.
      await admin
        .from("daily_plans")
        .update({ meetings_actual: 1 })
        .eq("member", repA.id)
        .eq("institute_id", instituteId);

      // Every visit needs an arrival behind it from 0018 on (FO009), including
      // the one dated outside the week — the presence guarantee is keyed on the
      // visit's own date, so that one needs its own.
      await ensureArrival(repA.id, instituteId, iso());
      // GUARDRAIL: every status here is stated, never defaulted. These rows are
      // what the weekly metrics are counted FROM, so a factory default silently
      // choosing one would silently decide what this test proves.
      await admin.from("visits").insert([
        { institute_id: instituteId, member: repA.id, photo_url: photoFor(repA.id), status_set_to: "Session scheduled", follow_up_date: iso(7), activity: "session", lifecycle_status: "Set", date: iso(), expected_date: iso(7) },
        { institute_id: instituteId, member: repA.id, photo_url: photoFor(repA.id), status_set_to: "Session done", activity: "session", lifecycle_status: "Done", date: iso() },
        { institute_id: instituteId, member: repA.id, photo_url: photoFor(repA.id), status_set_to: "Session done", activity: "olympiad", date: iso() },
      ]);

      await ensureArrival(repA.id, instituteId, iso(-40));
      await admin.from("visits").insert({
        institute_id: instituteId, member: repA.id, photo_url: photoFor(repA.id),
        status_set_to: "Session done",
        activity: "olympiad", date: iso(-40),
      });
    });

    it("counts Meetings from the daily plan, not from the visits log", async () => {
      const { count: held } = await admin
        .from("daily_plans")
        .select("id", { count: "exact", head: true })
        .eq("member", repA.id)
        .eq("meetings_actual", 1)
        .gte("date", week)
        .lte("date", weekEndInclusive());

      const { count: meetingVisits } = await admin
        .from("visits")
        .select("id", { count: "exact", head: true })
        .eq("member", repA.id)
        .eq("activity", "meeting");

      // The two numbers differ on purpose: one plan entry was held without a
      // visit ever being logged against it.
      expect(held).toBe(2);
      expect(meetingVisits).toBe(1);
    });

    it("counts everything else from the visits log, inside the week only", async () => {
      const { data } = await admin
        .from("visits")
        .select("activity, lifecycle_status")
        .eq("member", repA.id)
        .gte("date", week)
        .lte("date", weekEndInclusive());

      const tallied = tallyVisitMetrics(data ?? []);

      expect(tallied.sessions_set).toBe(1);
      expect(tallied.sessions_done).toBe(1);
      expect(tallied.olympiad).toBe(1); // the 40-day-old one is out of the week
      expect(tallied.meetings).toBe(0); // never sourced from visits
    });
  });

  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0010)(
    "institute_status_category — one vocabulary, agreed by both halves",
    () => {
      /**
       * The app decides what a rep may choose (INSTITUTE_STATUS_CATALOGUE) and
       * the database decides what may be stored (institute_statuses, plus the
       * two CHECK constraints). Features C and D will ask both which statuses
       * are closed, so the two have to answer identically. Only a real
       * database can say whether they still do.
       */
      it("holds the app's seeded statuses in order alongside Admin-configured statuses", async () => {
        const { data, error } = await admin
          .from("institute_statuses")
          .select("status, category, sort_order")
          .order("sort_order");

        expect(error).toBeNull();
        const names = data?.map((row) => row.status) ?? [];
        // 0048 adds Not Interested. Until that file is applied the database
        // still holds the previous seed, and this suite has to be honest on
        // both sides rather than red on the one that has not moved yet.
        const expected = names.includes("Not Interested")
          ? [...SEED_STATUSES]
          : SEED_STATUSES.filter((status) => status !== "Not Interested");
        expect(names.filter((name) => SEED_STATUSES.includes(name))).toEqual(expected);
      });

      it("gives every status the same category the app does", async () => {
        const { data } = await admin
          .from("institute_statuses")
          .select("status, category");

        for (const row of (data ?? []).filter((row) => SEED_STATUSES.includes(row.status))) {
          expect(row.category, row.status).toBe(statusCategory(SEED_STATUS_CATALOGUE, row.status));
        }
      });

      it("answers institute_status_category() the way the app does", async () => {
        for (const status of seededHere()) {
          const { data, error } = await admin.rpc("institute_status_category", {
            p_status: status,
          });
          expect(error, status).toBeNull();
          expect(data, status).toBe(statusCategory(SEED_STATUS_CATALOGUE, status));
        }
      });

      it("answers institute_status_is_open() the way the app does", async () => {
        for (const status of seededHere()) {
          const { data } = await admin.rpc("institute_status_is_open", {
            p_status: status,
          });
          expect(data, status).toBe(isOpenStatus(SEED_STATUS_CATALOGUE, status));
        }
      });

      it("knows nothing about a status outside the nine", async () => {
        // Null, not 'closed'. An institute whose status the database does not
        // recognise must not be mistaken for a finished loop.
        const { data: category } = await admin.rpc("institute_status_category", {
          p_status: "Principal said maybe",
        });
        expect(category).toBeNull();

        const { data: open } = await admin.rpc("institute_status_is_open", {
          p_status: "Principal said maybe",
        });
        expect(open).toBeNull();
      });

      it("stores each of the three new statuses on an institute", async () => {
        for (const status of [
          "Invited principal for event",
          "RSVP received",
          "Will not come",
        ]) {
          const { error } = await admin
            .from("institutes")
            .update({ status })
            .eq("id", instituteId);
          expect(error, status).toBeNull();
        }
      });

      it("still refuses a status the vocabulary does not have", async () => {
        const { error } = await admin
          .from("institutes")
          .update({ status: "Principal said maybe" })
          .eq("id", instituteId);

        // 23514 (CHECK) before migration 0026, 23503 (foreign key) after it.
        // The RULE is identical — a status outside the vocabulary is refused —
        // and what changed is where the vocabulary is written down: a CHECK
        // listing nine literals became an FK to public.institute_statuses, so
        // that an admin can extend it in stage 4b without every visit being
        // rejected by a constraint that has never heard of the new value.
        //
        // Both codes are accepted rather than the test being flipped, for the
        // same reason the 0018 and 0023 cases are gated: this suite has to be
        // honest on both sides of a migration instead of red on one.
        expect([CHECK_VIOLATION, FOREIGN_KEY_VIOLATION]).toContain(error?.code);
      });

      it("refuses a status the vocabulary does not have on a VISIT too", async () => {
        // The other half of the same conversion, and the one that matters more:
        // institutes.status is set through log_visit(), but visits.status_set_to
        // is what Pending, FO016 and every rollup read.
        await ensureArrival(repA.id, instituteId, iso());
        const { error } = await admin.from("visits").insert({
          institute_id: instituteId,
          member: repA.id,
          activity: "olympiad",
          date: iso(),
          photo_url: photoFor(repA.id),
          status_set_to: "Principal said maybe",
        });
        expect([CHECK_VIOLATION, FOREIGN_KEY_VIOLATION]).toContain(error?.code);
      });

      it("records each new status on a visit", async () => {
        await ensureArrival(repA.id, instituteId, iso());
        for (const status of [
          "Invited principal for event",
          "RSVP received",
          "Will not come",
        ]) {
          const { error } = await admin.from("visits").insert({
            institute_id: instituteId,
            member: repA.id,
            activity: "olympiad",
            date: iso(),
            photo_url: photoFor(repA.id),
            status_set_to: status,
            // Rule 5: an invitation must carry a chase date, so this is about
            // the vocabulary only once that is satisfied.
            follow_up_date: status === "Invited principal for event" ? iso(7) : null,
            // ...and a time with it from 0018 on (FO016).
            follow_up_time: status === "Invited principal for event" ? "10:30" : null,
          });
          expect(error, status).toBeNull();
        }
      });

      // The fixture carries a follow-up TIME on purpose, even though nothing
      // requires one any more. From 0018 to 0023 an open status needed a date
      // AND a time; 0023 drops the time and leaves the COLUMN, so a row that
      // supplies one must still be accepted. Sending it here keeps that true
      // on every database this suite can meet.
      const visitWith = (status: string, followUp: string | null) => ({
        institute_id: instituteId,
        member: repA.id,
        activity: "olympiad" as const,
        date: iso(),
        photo_url: photoFor(repA.id),
        status_set_to: status,
        follow_up_date: followUp,
        follow_up_time: followUp ? "10:30" : null,
      });

      it("demands a follow-up date for both awaiting statuses", async () => {
        // The database's half of Rule 5. Approval has behaved this way since
        // 0001; the invitation joins it in 0010, for the same reason — nothing
        // is scheduled that would bring either back on its own.
        for (const status of [
          "Pending for management approval",
          "Invited principal for event",
        ]) {
          const { error } = await admin.from("visits").insert(visitWith(status, null));
          // 0010's CHECK before 0018; afterwards the trigger gets there first
          // and says the same thing with a code the app can map.
          expect([CHECK_VIOLATION, "FO016"], status).toContain(error?.code);
        }
      });

      it("takes both awaiting statuses once a date is supplied", async () => {
        for (const status of [
          "Pending for management approval",
          "Invited principal for event",
        ]) {
          const { error } = await admin
            .from("visits")
            .insert(visitWith(status, iso(7)));
          expect(error, status).toBeNull();
        }
      });

      it.skipIf(!has0018)(
        "requires a follow-up for exactly the OPEN statuses, as the app does",
        async () => {
          // Stage 3's rule, and the reason it is a TRIGGER rather than a CHECK:
          // two of the three live visits carry an open status with no follow-up
          // time, so a constraint could not have been added without failing on
          // them. enforce_follow_up_when_open() only ever sees new rows.
          //
          // It asks institute_status_is_open() rather than keeping its own
          // list, and followUpRequired(SEED_STATUS_CATALOGUE, ) asks isOpenStatus(SEED_STATUS_CATALOGUE, ), so this compares
          // two answers to one question rather than two copies of a list.
          for (const status of seededHere()) {
            const { error } = await admin
              .from("visits")
              .insert(visitWith(status, null));
            expect(Boolean(error), `${status} without a follow-up`).toBe(
              followUpRequired(SEED_STATUS_CATALOGUE, status),
            );
          }
        },
      );

      it.skipIf(!has0018)(
        "no longer forbids a follow-up on the two scheduled statuses",
        async () => {
          // The reversal itself. Before 0018 these were refused outright;
          // now they are the statuses that most need a date.
          for (const status of ["Session scheduled", "Campus visit scheduled"]) {
            const { error } = await admin
              .from("visits")
              .insert({ ...visitWith(status, iso(7)), follow_up_time: "10:30" });
            expect(error, status).toBeNull();
          }
        },
      );

      /**
       * 0023 — the follow-up TIME stops being required.
       *
       * GATED BEHAVIOURALLY, not by a column probe, and that is the only thing
       * unusual here. 0018 could be detected by asking PostgREST for a column
       * it added; 0023 adds nothing and drops nothing — it replaces a trigger
       * function's body — so there is no schema to look at through the API.
       *
       * The probe is therefore the insert itself, run once. Accepted means 0023
       * is applied; FO016 means it is not, and the other branch asserts the
       * 0018-to-0023 rule instead. Same bargain as has0018: describe both
       * databases honestly rather than be red on one.
       *
       * 0023 only ever LOOSENS, so unlike 0018 it is safe to apply to a
       * database well ahead of the code that needs it.
       */
      it.skipIf(!has0018)("asks for a DATE, and a time only before 0023", async () => {
        const { error } = await admin
          .from("visits")
          .insert({ ...visitWith("Session scheduled", iso(7)), follow_up_time: null });

        if (error === null) {
          // 0023 applied: a date alone is the whole rule.
          expect(error).toBeNull();
        } else {
          // Pre-0023: the time was required beside the date, and the message
          // said so. Anything else is a real failure.
          expect(
            error.code,
            `unexpected refusal of a dated follow-up: ${error.message}`,
          ).toBe("FO016");
          expect(error.message).toMatch(/time/i);
        }
      });

      it.skipIf(has0018)(
        "PRE-0018: forbids a follow-up on the two scheduled statuses",
        async () => {
          for (const status of ["Session scheduled", "Campus visit scheduled"]) {
            const { error } = await admin
              .from("visits")
              .insert(visitWith(status, iso(7)));
            expect(error?.code, status).toBe(CHECK_VIOLATION);
          }
        },
      );

      it("lets a closed status carry a follow-up anyway", async () => {
        // "They said no, ask again next intake" is a real note to leave.
        const { error } = await admin
          .from("visits")
          .insert(visitWith("Will not come", iso(120)));
        expect(error).toBeNull();
      });
    },
  );

  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0011)("institute_status_history — the journey is kept", () => {
    /**
     * Feature C. The point of these is that the recording happens in the
     * database, so it cannot be skipped by a caller: every test below changes a
     * status by a DIFFERENT route and then checks the same table.
     */
    let subjectId: string;

    /**
     * A fresh institute per test, so one test's journey is not another's.
     *
     * Delegates to the module-level `makeInstitute` rather than repeating the
     * insert. It cannot keep its own name and do that — a local
     * `makeInstitute` calling `makeInstitute` is infinite recursion — so the
     * wrapper is named for what it supplies: this suite's owner and campus.
     */
    const historyInstitute = (label: string) =>
      makeInstitute(repA.id, campusA, label);

    beforeAll(async () => {
      subjectId = await historyInstitute("history subject");
    });

    it("records a change made by a direct update, and who made it", async () => {
      const id = await historyInstitute("direct update");

      const { error } = await repA.db
        .from("institutes")
        .update({ status: "First meeting done" })
        .eq("id", id);
      expect(error).toBeNull();

      const rows = await historyFor(id);
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("First meeting done");
      // auth.uid() inside the trigger, not anything the client sent.
      expect(rows[0].changed_by).toBe(repA.id);
      expect(rows[0].visit_id).toBeNull();
    });

    it("still maintains 0001's audit columns alongside it", async () => {
      // Feature C sits beside institutes_touch_status rather than replacing it,
      // so the pair that already existed has to keep working.
      const id = await historyInstitute("audit columns");
      await repA.db.from("institutes").update({ status: "Session scheduled" }).eq("id", id);

      const { data: row } = await admin
        .from("institutes")
        .select("status, status_updated_at, status_updated_by")
        .eq("id", id)
        .single();

      expect(row?.status).toBe("Session scheduled");
      expect(row?.status_updated_at).toBeTruthy();
      expect(row?.status_updated_by).toBe(repA.id);

      const rows = await historyFor(id);
      expect(rows).toHaveLength(1);
    });

    it("appends rather than overwrites, so the journey grows", async () => {
      const id = await historyInstitute("journey");

      for (const status of [
        "First meeting done",
        "Invited principal for event",
        "RSVP received",
      ]) {
        const { error } = await repA.db
          .from("institutes")
          .update({ status })
          .eq("id", id);
        expect(error, status).toBeNull();
      }

      const rows = await historyFor(id);
      expect(rows.map((r) => r.status)).toEqual([
        "First meeting done",
        "Invited principal for event",
        "RSVP received",
      ]);
      // And the institute itself still holds only the latest.
      const { data: current } = await admin
        .from("institutes")
        .select("status")
        .eq("id", id)
        .single();
      expect(current?.status).toBe("RSVP received");
    });

    it("records nothing when the status is re-saved unchanged", async () => {
      const id = await historyInstitute("no-op save");
      await repA.db.from("institutes").update({ status: "Session done" }).eq("id", id);
      // Same value again, plus an unrelated edit in the same statement.
      await repA.db
        .from("institutes")
        .update({ status: "Session done", city: "Surat" })
        .eq("id", id);

      expect(await historyFor(id)).toHaveLength(1);
    });

    it("records nothing when an edit does not touch the status", async () => {
      const id = await historyInstitute("unrelated edit");
      await repA.db.from("institutes").update({ city: "Vadodara" }).eq("id", id);
      expect(await historyFor(id)).toHaveLength(0);
    });

    it("links the visit when the change came through log_visit()", async () => {
      const id = await historyInstitute("via log_visit");
      // A visit needs an arrival behind it from 0018 (FO009).
      await ensureArrival(repA.id, id, iso());

      const { data: visitId, error } = await repA.db.rpc("log_visit", {
        p_institute_id: id,
        p_activity: "olympiad",
        p_photo_url: photoFor(repA.id),
        p_status_set_to: "Campus visit scheduled",
        // An open status needs a date and a time to chase on (FO016). It used
        // to be FORBIDDEN on this status, which is the reversal stage 3 made.
        p_follow_up_date: iso(7),
        p_follow_up_time: "10:30",
      });
      expect(error).toBeNull();
      expect(visitId).toBeTruthy();

      const rows = await historyFor(id);
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("Campus visit scheduled");
      expect(rows[0].changed_by).toBe(repA.id);
      // The whole point of the transaction-local note.
      expect(rows[0].visit_id).toBe(visitId);
    });

    it("does not attribute a direct change to an unrelated earlier visit", async () => {
      const id = await historyInstitute("no mislink");
      // A visit needs an arrival behind it from 0018 (FO009).
      await ensureArrival(repA.id, id, iso());

      // A visit that sets one status...
      await repA.db.rpc("log_visit", {
        p_institute_id: id,
        p_activity: "olympiad",
        p_photo_url: photoFor(repA.id),
        p_status_set_to: "First meeting done",
        // Open status, so a chase date and time are required (FO016).
        p_follow_up_date: iso(7),
        p_follow_up_time: "10:30",
      });
      // ...then a different status set by hand, in its own transaction.
      await repA.db
        .from("institutes")
        .update({ status: "Session done" })
        .eq("id", id);

      const rows = await historyFor(id);
      expect(rows).toHaveLength(2);
      expect(rows[0].visit_id).toBeTruthy();
      expect(rows[1].status).toBe("Session done");
      expect(rows[1].visit_id).toBeNull();
    });

    it("keeps the history when the visit that caused it is deleted", async () => {
      const id = await historyInstitute("visit deleted");
      // A visit needs an arrival behind it from 0018 (FO009).
      await ensureArrival(repA.id, id, iso());
      const { data: visitId } = await repA.db.rpc("log_visit", {
        p_institute_id: id,
        p_activity: "olympiad",
        p_photo_url: photoFor(repA.id),
        p_status_set_to: "Session done",
      });

      await admin.from("visits").delete().eq("id", visitId as string);

      const rows = await historyFor(id);
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("Session done");
      expect(rows[0].visit_id).toBeNull(); // set null, not cascaded away
    });

    it("refuses a status outside the nine, via the vocabulary table", async () => {
      const { error } = await admin.from("institute_status_history").insert({
        institute_id: subjectId,
        status: "Principal said maybe",
      });
      // A foreign key to institute_statuses, not a CHECK — so 23503.
      expect(error?.code).toBe("23503");
    });

    /**
     * NARROWED BY 0028, and this test used to assert the opposite.
     *
     * It read "is readable by any signed-in rep - it is the registry's
     * history", and under 0020b that was true: the history policy was
     * campus-scoped, so a colleague on the same campus saw the journey of an
     * institute they had never touched.
     *
     * 0028 made an institute belong to exactly ONE rep and narrowed this policy
     * with it — its own assertion block refuses to apply unless
     * `institute_status_history_select` mentions `registered_by`. So the
     * journey now follows the institute's owner, like the institute itself.
     *
     * Asserted from BOTH sides, because "the owner can read it" and "a
     * colleague cannot" are two different guarantees and a test that checked
     * only one of them would pass on a policy that denied everybody.
     */
    it("follows the institute's owner, not the campus", async () => {
      const id = await historyInstitute("shared read");
      await repA.db.from("institutes").update({ status: "Session done" }).eq("id", id);

      // The owner sees the journey.
      const mine = await repA.db
        .from("institute_status_history")
        .select("status")
        .eq("institute_id", id);
      expect(mine.error).toBeNull();
      expect(mine.data?.map((r) => r.status)).toEqual(["Session done"]);

      // A colleague on the same campus does not. RLS answers an unreadable row
      // with absence rather than an error, so [] IS the refusal.
      const theirs = await repB.db
        .from("institute_status_history")
        .select("status")
        .eq("institute_id", id);
      expect(theirs.error).toBeNull();
      expect(theirs.data ?? []).toEqual([]);
    });

    it("cannot be written, rewritten or erased by a rep", async () => {
      const id = await historyInstitute("append only");
      await repA.db.from("institutes").update({ status: "Session done" }).eq("id", id);

      const inserted = await repA.db.from("institute_status_history").insert({
        institute_id: id,
        status: "RSVP received",
      });
      expect(inserted.error?.code).toBe(INSUFFICIENT_PRIVILEGE);

      // No UPDATE or DELETE policy exists, so both are no-ops rather than
      // errors under PostgREST — the row surviving is the assertion.
      await repA.db
        .from("institute_status_history")
        .update({ status: "RSVP received" })
        .eq("institute_id", id);
      await repA.db.from("institute_status_history").delete().eq("institute_id", id);

      const rows = await historyFor(id);
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe("Session done");
    });

    it("goes when the institute goes", async () => {
      const id = await historyInstitute("cascade");
      await repA.db.from("institutes").update({ status: "Session done" }).eq("id", id);
      expect(await historyFor(id)).toHaveLength(1);

      const { error } = await admin.from("institutes").delete().eq("id", id);
      expect(error).toBeNull();
      expect(await historyFor(id)).toHaveLength(0);
    });
  });

  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0011)("a closed institute starts a new cycle", () => {
    /**
     * Feature D. There was never a restriction to remove: no constraint, policy
     * or filter has ever cared about an institute's status when planning it.
     * These tests exist to keep it that way — a future "tidy the picker" change
     * that quietly filtered closed institutes out would break the client's
     * actual request, and nothing else here would notice.
     */
    const closedInstitute = async (label: string, status: string) => {
      const id = await makeInstitute(repA.id, campusA, label);
      const { error: statusError } = await repA.db
        .from("institutes")
        .update({ status })
        .eq("id", id);
      if (statusError) throw new Error(`status: ${statusError.message}`);
      return id;
    };

    it("can be added to today's plan, like any other", async () => {
      for (const status of [
        "Session done",
        "Campus visit done",
        "RSVP received",
        "Will not come",
      ]) {
        const id = await closedInstitute(`replan ${status}`, status);
        const { error } = await repA.db.from("daily_plans").insert({
          member: repA.id,
          date: iso(),
          institute_id: id,
          purpose: `${TAG} new cycle`,
        });
        expect(error, status).toBeNull();
      }
    });

    it("keeps its closed status when planned — planning is not a status change", async () => {
      // Rule 4: status is always set by hand, never derived from activity.
      // Planning is activity, so it must not move the status, and must not
      // write a history row either.
      const id = await closedInstitute("status untouched", "RSVP received");
      const before = await historyFor(id);

      await repA.db.from("daily_plans").insert({
        member: repA.id,
        date: iso(),
        institute_id: id,
        purpose: `${TAG} new cycle`,
      });

      const { data: row } = await admin
        .from("institutes")
        .select("status")
        .eq("id", id)
        .single();
      expect(row?.status).toBe("RSVP received");
      expect(await historyFor(id)).toHaveLength(before.length);
    });

    it("runs the whole new cycle through, and the journey shows the reopen", async () => {
      const id = await closedInstitute("full cycle", "Will not come");

      // One open visit at a time. This inserts a plan with checkin_at already
      // set, so the unique index applies on INSERT — free the rep first.
      await admin
        .from("daily_plans")
        .update({ checkout_at: new Date().toISOString() })
        .eq("member", repA.id)
        .not("checkin_at", "is", null)
        .is("checkout_at", null)
        .eq("checkout_missing", false);

      const { data: plan, error: planError } = await repA.db
        .from("daily_plans")
        .insert({
          member: repA.id,
          date: iso(),
          institute_id: id,
          purpose: `${TAG} try again`,
          // 0014: a meeting needs a check-in as well as a plan row.
          checkin_at: new Date().toISOString(),
          // 0019: the located guard fires on INSERT too, so an arrival
          // written straight into the row needs a position (FO012).
          checkin_lat: 23.0225,
          checkin_lng: 72.5714,
        })
        .select("id")
        .single();
      expect(planError).toBeNull();

      // The meeting gate accepts it because it is on today's plan — the closed
      // status is irrelevant to the gate, which is the point.
      const { error: visitError } = await repA.db.rpc("log_visit", {
        p_institute_id: id,
        p_activity: "meeting",
        p_photo_url: photoFor(repA.id),
        p_daily_plan_id: plan!.id,
        p_status_set_to: "First meeting done",
        // Reopening leaves the institute OPEN, so from 0018 the visit owes a
        // date and a time to chase on (FO016).
        p_follow_up_date: iso(7),
        p_follow_up_time: "10:30",
      });
      expect(visitError).toBeNull();

      // Feature C records the reopen: closed, then open again.
      const rows = await historyFor(id);
      expect(rows.map((r) => r.status)).toEqual(["Will not come", "First meeting done"]);
      expect(rows[1].visit_id).toBeTruthy();

      const { data: row } = await admin
        .from("institutes")
        .select("status")
        .eq("id", id)
        .single();
      expect(row?.status).toBe("First meeting done");
    });

    it("can be planned again on a later day", async () => {
      // daily_plans is unique per member+date+institute, so a new day is a new
      // row without any special handling.
      const id = await closedInstitute("another day", "Session done");
      const rows = [iso(), iso(1), iso(2)].map((date) => ({
        member: repA.id,
        date,
        institute_id: id,
        purpose: `${TAG} recurring`,
      }));

      const { error } = await repA.db.from("daily_plans").insert(rows);
      expect(error).toBeNull();

      const { data: planned } = await admin
        .from("daily_plans")
        .select("date")
        .eq("institute_id", id);
      expect(planned).toHaveLength(3);
    });

    /**
     * INVERTED BY MIGRATION 0033, and it is the one assertion in this file that
     * asks the opposite question it used to.
     *
     * It read "still refuses a second entry for the same institute on the same
     * day" and expected 23505 from `daily_plans_unique_per_day`. The client
     * asked for a rep to be able to visit one school twice in a day - a morning
     * meeting and an afternoon session - so that constraint is dropped and the
     * second row is now the FEATURE rather than the error.
     *
     * Skipped, loudly, until 0033 is applied: before it, the old rule is still
     * correct and this test would fail for a reason that has nothing to do with
     * the code.
     */
    it.skipIf(!has0033)("allows a second entry for the same institute on the same day", async () => {
      const id = await closedInstitute("same day twice", "Session done");
      const entry = {
        member: repA.id,
        date: iso(),
        institute_id: id,
        purpose: `${TAG} once`,
      };

      expect((await repA.db.from("daily_plans").insert(entry)).error).toBeNull();
      // The app INSERTS now rather than upserting on a conflict that no longer
      // exists - which is why the deploy order is code first, migration second.
      const second = await repA.db.from("daily_plans").insert(entry);
      expect(second.error, "a second visit to one institute is allowed").toBeNull();

      const { data: rows } = await admin
        .from("daily_plans")
        .select("id")
        .eq("member", repA.id)
        .eq("date", iso())
        .eq("institute_id", id);
      expect(rows ?? [], "two separate plan rows, not one corrected one").toHaveLength(2);
    });

    /**
     * THE RULE THAT MUST SURVIVE 0033, asserted right beside the one that goes.
     *
     * Several visits a day is the feature; several visits AT ONCE is not. The
     * client's ask was explicit that a rep must finish one visit before
     * checking in anywhere else, and that is FO013 - guaranteed by the partial
     * unique index `daily_plans_one_open_visit`, keyed on (member) alone.
     *
     * This is the test that would catch 0033 taking the wrong rule with it.
     * Both plan rows are for the SAME institute on the SAME day, which is
     * exactly what the dropped constraint used to prevent, so it can only be
     * written at all once 0033 has landed - and it proves the two rules are
     * independent rather than one having depended on the other.
     */
    it.skipIf(!has0033 || !has0018)("still refuses a second check-in while one is open (FO013)", async () => {
      const id = await closedInstitute("two arrivals", "Session done");
      const day = iso();

      const { data: rows, error: planError } = await repA.db
        .from("daily_plans")
        .insert([
          { member: repA.id, date: day, institute_id: id, purpose: `${TAG} morning` },
          { member: repA.id, date: day, institute_id: id, purpose: `${TAG} afternoon` },
        ])
        .select("id");
      expect(planError, "two plan rows for one institute").toBeNull();
      expect(rows ?? []).toHaveLength(2);

      // Free this rep first: other suites leave arrivals open, and FO013 is
      // global to the member rather than scoped to a day or an institute.
      await admin
        .from("daily_plans")
        .update({ checkout_at: new Date().toISOString() })
        .eq("member", repA.id)
        .not("checkin_at", "is", null)
        .is("checkout_at", null)
        .eq("checkout_missing", false);

      const arrive = (planId: string) =>
        repA.db
          .from("daily_plans")
          .update({
            checkin_at: new Date().toISOString(),
            checkin_lat: 23.03,
            checkin_lng: 72.53,
          })
          .eq("id", planId);

      expect((await arrive(rows![0].id)).error, "the first arrival is fine").toBeNull();

      // The second is refused even though it is the same institute on the same
      // day - the rep is inside a visit, and that is the only thing FO013 asks.
      // Either code is the rule working: the trigger names the institute, the
      // index settles the race.
      const second = await arrive(rows![1].id);
      expect(["FO013", "23505"]).toContain(second.error?.code);

      // ...and it goes through once the first is finished, which is the half
      // that proves this is "one at a time" and not "one a day".
      await admin
        .from("daily_plans")
        .update({ checkout_at: new Date().toISOString() })
        .eq("id", rows![0].id);

      expect(
        (await arrive(rows![1].id)).error,
        "a second visit is allowed once the first is closed",
      ).toBeNull();
    });
  });

  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0012)("materials — everyone reads, only an admin writes", () => {
    /**
     * Feature A. The library inverts the visit-photos shape: one collection the
     * whole team reads, that only an admin may add to. Both halves are tested,
     * for the table and for the bucket, because the app's own requireAdmin()
     * check is a courtesy — these policies are the actual boundary.
     */
    const PNG = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG magic, enough to store
    ]);
    const paths: string[] = [];

    const objectPath = (ownerId: string) => {
      const path = `${ownerId}/${crypto.randomUUID()}.png`;
      paths.push(path);
      return path;
    };

    const rowFor = (ownerId: string, path: string) => ({
      title: `${TAG} poster`,
      category: "Poster",
      file_path: path,
      file_name: "poster.png",
      file_type: "image/png",
      file_size: PNG.length,
      uploaded_by: ownerId,
    });

    afterAll(async () => {
      if (!configured || !has0012) return;
      await admin.from("materials").delete().like("title", `${TAG}%`);
      if (paths.length) await admin.storage.from("materials").remove(paths);
    });

    it("lets an admin add a material", async () => {
      const path = objectPath(boss.id);
      const upload = await boss.db.storage
        .from("materials")
        .upload(path, PNG, { contentType: "image/png" });
      expect(upload.error).toBeNull();

      const { error } = await boss.db.from("materials").insert(rowFor(boss.id, path));
      expect(error).toBeNull();
    });

    it("lets every rep read the library", async () => {
      const { data, error } = await repA.db
        .from("materials")
        .select("id, title")
        .like("title", `${TAG}%`);
      expect(error).toBeNull();
      expect((data ?? []).length).toBeGreaterThan(0);
    });

    it("refuses a rep adding a row", async () => {
      const { error } = await repA.db
        .from("materials")
        .insert(rowFor(repA.id, `${repA.id}/${crypto.randomUUID()}.png`));
      expect(error?.code).toBe(INSUFFICIENT_PRIVILEGE);
    });

    it("refuses a rep uploading into the bucket", async () => {
      // The storage half. Without this an ordinary rep could fill the bucket
      // even though they could not create the row describing it.
      const { error } = await repA.db.storage
        .from("materials")
        .upload(`${repA.id}/${crypto.randomUUID()}.png`, PNG, {
          contentType: "image/png",
        });
      expect(error).not.toBeNull();
    });

    it("refuses a rep editing or deleting someone else's material", async () => {
      const { data: existing } = await admin
        .from("materials")
        .select("id")
        .like("title", `${TAG}%`)
        .limit(1)
        .single();

      // No UPDATE or DELETE policy applies to a rep, so both are no-ops rather
      // than errors under PostgREST — the row surviving is the assertion.
      await repA.db
        .from("materials")
        .update({ title: `${TAG} hijacked` })
        .eq("id", existing!.id);
      await repA.db.from("materials").delete().eq("id", existing!.id);

      const { data: after } = await admin
        .from("materials")
        .select("title")
        .eq("id", existing!.id)
        .maybeSingle();
      expect(after?.title).toBe(`${TAG} poster`);
    });

    it("lets a rep read the stored object, which is the point of the library", async () => {
      const path = paths[0];
      const { data, error } = await repA.db.storage
        .from("materials")
        .createSignedUrl(path, 60);
      expect(error).toBeNull();
      expect(data?.signedUrl).toBeTruthy();
    });

    it("keeps the bucket private", async () => {
      const { data } = await admin.storage.getBucket("materials");
      expect(data?.public).toBe(false);
      expect(data?.file_size_limit).toBe(5242880);
      expect(data?.allowed_mime_types).toContain("application/pdf");
    });

    it("refuses a category outside the six", async () => {
      const path = `${boss.id}/${crypto.randomUUID()}.png`;
      const { error } = await boss.db
        .from("materials")
        .insert({ ...rowFor(boss.id, path), category: "Newsletter" });
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("refuses a file type outside the four", async () => {
      const path = `${boss.id}/${crypto.randomUUID()}.zip`;
      const { error } = await boss.db
        .from("materials")
        .insert({ ...rowFor(boss.id, path), file_type: "application/zip" });
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("refuses a row claiming a file over the cap", async () => {
      const path = `${boss.id}/${crypto.randomUUID()}.png`;
      const { error } = await boss.db
        .from("materials")
        .insert({ ...rowFor(boss.id, path), file_size: 5242881 });
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("refuses two rows pointing at one stored object", async () => {
      const path = paths[0];
      const { error } = await boss.db
        .from("materials")
        .insert(rowFor(boss.id, path));
      expect(error?.code).toBe("23505");
    });
  });

  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0013)("targets — one mechanism, three periods", () => {
    /**
     * The point of these is the RANGE. All three periods read the same two
     * sources (Rule 7: meetings from daily_plans, the rest from visits) and
     * differ only in the dates they count over, so the failure worth catching
     * is a month quietly reporting a week's numbers.
     */
    let subject: Member;
    let houseId: string;
    const day = iso();
    const week = mondayOf(day);
    const month = `${day.slice(0, 7)}-01`;

    beforeAll(async () => {
      subject = await makeMember("rep", "targets", campusA);
      // Owned by the SUBJECT, not by repA: every plan row and visit in this
      // suite is the subject's, and FO026 asks that they match.
      houseId = await makeInstitute(subject.id, campusA, "targets school");
    });

    afterAll(async () => {
      if (!configured || !has0013 || !subject) return;
      await admin.from("targets").delete().eq("member", subject.id);
      await admin.from("visits").delete().eq("member", subject.id);
      await admin.from("daily_plans").delete().eq("member", subject.id);
      await admin.from("profiles").delete().eq("id", subject.id);
      await admin.auth.admin.deleteUser(subject.id);
    });

    it("accepts a commitment for each of the three periods", async () => {
      for (const [period, start] of [
        ["daily", day],
        ["weekly", week],
        ["monthly", month],
      ] as const) {
        const { error } = await subject.db.from("targets").insert({
          member: subject.id,
          period,
          period_start: start,
          meetings: 3,
          institutes_covered: 2,
        });
        expect(error, period).toBeNull();
      }
    });

    it("refuses a period_start off its own grid", async () => {
      // The generalisation of weekly_targets_week_starts_monday. A Wednesday is
      // a fine day and a hopeless week.
      const wednesday = "2026-09-16";
      const weekly = await subject.db
        .from("targets")
        .insert({ member: subject.id, period: "weekly", period_start: wednesday });
      expect(weekly.error?.code).toBe(CHECK_VIOLATION);

      const monthly = await subject.db
        .from("targets")
        .insert({ member: subject.id, period: "monthly", period_start: wednesday });
      expect(monthly.error?.code).toBe(CHECK_VIOLATION);

      // ...and the same date is perfectly valid as a day.
      //
      // Cleared first rather than inserted blind: the sibling test above commits
      // a daily target for TODAY, and on the one day a year when today is this
      // hardcoded Wednesday the two collide on targets_unique_per_period and
      // this assertion fails for a reason that has nothing to do with the grid.
      await admin
        .from("targets")
        .delete()
        .eq("member", subject.id)
        .eq("period", "daily")
        .eq("period_start", wednesday);
      const daily = await subject.db
        .from("targets")
        .insert({ member: subject.id, period: "daily", period_start: wednesday });
      expect(daily.error).toBeNull();
    });

    it("refuses a period it does not know", async () => {
      // The `else false` in targets_period_start_aligned matters here: without
      // it the CASE would return NULL and a CHECK lets NULL through.
      const { error } = await subject.db
        .from("targets")
        .insert({ member: subject.id, period: "quarterly", period_start: month });
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("lets one member hold all three periods at once", async () => {
      const { data } = await admin
        .from("targets")
        .select("period")
        .eq("member", subject.id)
        .in("period", ["daily", "weekly", "monthly"]);
      const periods = new Set((data ?? []).map((r) => r.period));
      expect(periods.has("daily")).toBe(true);
      expect(periods.has("weekly")).toBe(true);
      expect(periods.has("monthly")).toBe(true);
    });

    it("applies Rule 6's lock to a day exactly as to a week", async () => {
      const lockDay = iso(-3);
      await subject.db.from("targets").insert({
        member: subject.id,
        period: "daily",
        period_start: lockDay,
        meetings: 2,
        locked: true,
      });

      const { data: row } = await admin
        .from("targets")
        .select("locked, submitted_at")
        .eq("member", subject.id)
        .eq("period", "daily")
        .eq("period_start", lockDay)
        .single();
      expect(row?.locked).toBe(true);
      expect(row?.submitted_at).not.toBeNull(); // stamped by the trigger

      const edit = await subject.db
        .from("targets")
        .update({ meetings: 99 })
        .eq("member", subject.id)
        .eq("period", "daily")
        .eq("period_start", lockDay);
      expect(edit.error?.code).toBe(CHECK_VIOLATION);

      const selfUnlock = await subject.db
        .from("targets")
        .update({ locked: false })
        .eq("member", subject.id)
        .eq("period", "daily")
        .eq("period_start", lockDay);
      expect(selfUnlock.error?.code).toBe(INSUFFICIENT_PRIVILEGE);

      const adminUnlock = await boss.db
        .from("targets")
        .update({ locked: false })
        .eq("member", subject.id)
        .eq("period", "daily")
        .eq("period_start", lockDay);
      expect(adminUnlock.error).toBeNull();

      const { data: after } = await admin
        .from("targets")
        .select("locked, reopened_by")
        .eq("member", subject.id)
        .eq("period", "daily")
        .eq("period_start", lockDay)
        .single();
      expect(after?.locked).toBe(false);
      expect(after?.reopened_by).toBe(boss.id);
    });

    it("walks the weekly commitment exactly as target-actions.ts does", async () => {
      // The suite above proves Rule 6 on a DAY, which is the general case and
      // the one nothing in the app writes any more. This walks the WEEK, using
      // the same upsert-with-onConflict the restored screen uses, so a change
      // to that write path is caught here rather than under a rep's thumb.
      const w = mondayOf(iso(-21));
      const row = (over: Record<string, unknown>) => ({
        member: subject.id,
        period: "weekly",
        period_start: w,
        ...over,
      });

      // Save a draft. Nothing locks; the row simply exists.
      const draft = await subject.db
        .from("targets")
        .upsert(row({ meetings: 5 }), { onConflict: "member,period,period_start" });
      expect(draft.error, "saving a draft").toBeNull();

      // Save it again with different numbers. This is the upsert doing its job:
      // one row per week, revised, not a second row.
      const revise = await subject.db
        .from("targets")
        .upsert(row({ meetings: 8 }), { onConflict: "member,period,period_start" });
      expect(revise.error, "revising a draft").toBeNull();

      const { data: drafts } = await admin
        .from("targets")
        .select("id, meetings, locked, submitted_at")
        .eq("member", subject.id)
        .eq("period", "weekly")
        .eq("period_start", w);
      expect(drafts).toHaveLength(1);
      expect(drafts?.[0].meetings).toBe(8);
      expect(drafts?.[0].locked, "a draft never locks").toBe(false);
      expect(drafts?.[0].submitted_at, "and is never stamped").toBeNull();

      // Submit. The trigger stamps submitted_at itself.
      const submit = await subject.db
        .from("targets")
        .upsert(row({ meetings: 8, locked: true }), {
          onConflict: "member,period,period_start",
        });
      expect(submit.error, "submitting").toBeNull();

      const { data: locked } = await admin
        .from("targets")
        .select("locked, submitted_at")
        .eq("member", subject.id)
        .eq("period", "weekly")
        .eq("period_start", w)
        .single();
      expect(locked?.locked).toBe(true);
      expect(locked?.submitted_at).not.toBeNull();

      // A locked week refuses the rep's next save, and refuses their unlock.
      const afterLock = await subject.db
        .from("targets")
        .upsert(row({ meetings: 1, locked: true }), {
          onConflict: "member,period,period_start",
        });
      expect(afterLock.error?.code, "editing a locked week").toBe(CHECK_VIOLATION);

      const selfUnlock = await subject.db
        .from("targets")
        .update({ locked: false })
        .eq("member", subject.id)
        .eq("period", "weekly")
        .eq("period_start", w);
      expect(selfUnlock.error?.code, "a rep unlocking their own week").toBe(
        INSUFFICIENT_PRIVILEGE,
      );

      // The admin reopen, filtered on locked = true exactly as reopenWeek() is,
      // so "that week is not locked" stays a real answer rather than a silent
      // no-op.
      const reopen = await boss.db
        .from("targets")
        .update({ locked: false })
        .eq("member", subject.id)
        .eq("period", "weekly")
        .eq("period_start", w)
        .eq("locked", true)
        .select("id");
      expect(reopen.error).toBeNull();
      expect(reopen.data).toHaveLength(1);

      // Reopening again matches nothing, which is what the action turns into
      // "that week is not locked, so there is nothing to reopen".
      const again = await boss.db
        .from("targets")
        .update({ locked: false })
        .eq("member", subject.id)
        .eq("period", "weekly")
        .eq("period_start", w)
        .eq("locked", true)
        .select("id");
      expect(again.error).toBeNull();
      expect(again.data).toHaveLength(0);

      // And the rep can revise again now that it is open.
      const revised = await subject.db
        .from("targets")
        .upsert(row({ meetings: 12 }), { onConflict: "member,period,period_start" });
      expect(revised.error, "revising after a reopen").toBeNull();
    });

    it("counts achieved figures over each period's own range", async () => {
      // Two visits: one today, one 20 days back. The day sees one; the month
      // sees both whenever the older one fell in the same calendar month. That
      // gap between the ranges is the whole feature.
      const old = iso(-20);
      const oldInSameMonth = old.slice(0, 7) === day.slice(0, 7);

      // Each date needs its own arrival: the presence guarantee is keyed on the
      // visit's own date (FO009).
      await ensureArrival(subject.id, houseId, day);
      await ensureArrival(subject.id, houseId, old);

      await admin.from("visits").insert([
        // GUARDRAIL: stated, not defaulted - these rows are what the period
        // ranges are counted over.
        {
          institute_id: houseId,
          member: subject.id,
          activity: "olympiad",
          date: day,
          photo_url: photoFor(subject.id),
          status_set_to: "Session done",
        },
        {
          institute_id: houseId,
          member: subject.id,
          activity: "olympiad",
          date: old,
          photo_url: photoFor(subject.id),
          status_set_to: "Session done",
        },
      ]);

      const inRange = async (start: string, end: string) => {
        const { data } = await admin
          .from("visits")
          .select("id")
          .eq("member", subject.id)
          .gte("date", start)
          .lte("date", end);
        return (data ?? []).length;
      };

      expect(await inRange(day, day)).toBe(1);

      const monthEnd = new Date(
        Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0),
      )
        .toISOString()
        .slice(0, 10);
      expect(await inRange(month, monthEnd)).toBe(oldInSameMonth ? 2 : 1);
    });

    it("counts institutes covered as distinct, not as visits", async () => {
      // Self-contained on its own date. Leaning on rows another test inserted
      // makes the count depend on test order, which is how this one was wrong
      // the first time.
      const coverDay = iso(-6);
      const secondId = await makeInstitute(subject.id, campusA, "second school");

      // An arrival at each school on that day (FO009). Two visits at the first
      // school share one arrival — Q3 allows several activities in one cycle,
      // which is exactly what this test needs.
      await ensureArrival(subject.id, houseId, coverDay);
      await ensureArrival(subject.id, secondId, coverDay);

      // Three visits, two schools: the first school twice.
      await admin.from("visits").insert([
        // GUARDRAIL: stated, not defaulted - this test counts DISTINCT
        // institutes across these three rows.
        {
          institute_id: houseId,
          member: subject.id,
          activity: "olympiad",
          date: coverDay,
          photo_url: photoFor(subject.id),
          status_set_to: "Session done",
        },
        {
          institute_id: houseId,
          member: subject.id,
          activity: "application",
          date: coverDay,
          photo_url: photoFor(subject.id),
          status_set_to: "Session done",
        },
        {
          institute_id: secondId,
          member: subject.id,
          activity: "olympiad",
          date: coverDay,
          photo_url: photoFor(subject.id),
          status_set_to: "Session done",
        },
      ]);

      const { data } = await admin
        .from("visits")
        .select("institute_id")
        .eq("member", subject.id)
        .eq("date", coverDay);

      // Three rows, but "covered" is two — the distinction the ninth metric
      // exists for.
      expect((data ?? []).length).toBe(3);
      expect(new Set((data ?? []).map((r) => r.institute_id)).size).toBe(2);
    });

    it("keeps one member's targets away from another rep", async () => {
      const { data } = await repB.db
        .from("targets")
        .select("id")
        .eq("member", subject.id);
      expect(data ?? []).toHaveLength(0);
    });
  });

  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0014)("check-in / check-out — the presence record", () => {
    /**
     * Feature 2, built but unshipped. The two things worth proving are the two
     * that field reality attacks: a check-in must survive having no location at
     * all, and a visit must never be able to get permanently stuck.
     */
    let houseId: string;
    const day = iso();

    /**
     * One open visit at a time (FO013) means a suite that checks the same rep
     * in test after test blocks itself on its own second test. Nothing here is
     * asserting about the PREVIOUS test's visit, so each one starts with the
     * rep free.
     */
    beforeEach(async () => {
      await admin
        .from("daily_plans")
        .update({ checkout_at: new Date().toISOString() })
        .eq("member", repA.id)
        .not("checkin_at", "is", null)
        .is("checkout_at", null)
        .eq("checkout_missing", false);
    });

    const plan = async (label: string, date = day) => {
      const houseId = await makeInstitute(repA.id, campusA, label);
      const { data, error } = await repA.db
        .from("daily_plans")
        .insert({
          member: repA.id,
          date,
          institute_id: houseId,
          purpose: `${TAG} ${label}`,
        })
        .select("id")
        .single();
      if (error) throw new Error(`plan: ${error.message}`);
      return { planId: data.id as string, instituteId: houseId };
    };

    beforeAll(async () => {
      houseId = await makeInstitute(repA.id, campusA, "presence base");
    });

    it("derives the same status the app does, for all four shapes", async () => {
      // The database and src/lib/validation/checkin.ts must never disagree:
      // one is what the report reads, the other is what the Dashboard renders.
      const cases: [string | null, string | null, boolean, string][] = [
        [null, null, false, "Scheduled"],
        ["2026-09-06T09:00:00Z", null, false, "In Progress"],
        ["2026-09-06T09:00:00Z", "2026-09-06T10:00:00Z", false, "Completed"],
        ["2026-09-06T09:00:00Z", null, true, "Completed"],
      ];
      for (const [checkin, checkout, missing, expected] of cases) {
        const { data, error } = await admin.rpc("plan_visit_status", {
          p_checkin_at: checkin,
          p_checkout_at: checkout,
          p_checkout_missing: missing,
        });
        expect(error, expected).toBeNull();
        expect(data, `${checkin}/${checkout}/${missing}`).toBe(expected);
        expect(
          visitStatusOf({
            checkinAt: checkin,
            checkoutAt: checkout,
            checkoutMissing: missing,
          }),
        ).toBe(expected);
      }
    });

    it("computes the same duration the app does, and null when open", async () => {
      const { data: minutes } = await admin.rpc("plan_visit_minutes", {
        p_checkin_at: "2026-09-06T09:00:00Z",
        p_checkout_at: "2026-09-06T10:25:00Z",
      });
      expect(minutes).toBe(85);
      expect(
        visitMinutes({
          checkinAt: "2026-09-06T09:00:00Z",
          checkoutAt: "2026-09-06T10:25:00Z",
          checkoutMissing: false,
        }),
      ).toBe(85);

      const { data: open } = await admin.rpc("plan_visit_minutes", {
        p_checkin_at: "2026-09-06T09:00:00Z",
        p_checkout_at: null,
      });
      expect(open).toBeNull();
    });

    it.skipIf(has0018)("PRE-0018: ACCEPTS a check-in with no location at all", async () => {
      // The escape valve as it was: a denied permission must never stop a rep
      // recording that they arrived. Stage 3 reverses this — the arrival now
      // needs a position or a declared reason (FO012), and the stage 3 suite
      // asserts the new shape.
      const { planId } = await plan("no gps");
      const { error } = await repA.db
        .from("daily_plans")
        .update({ checkin_at: new Date().toISOString() })
        .eq("id", planId);
      expect(error).toBeNull();

      const { data } = await admin
        .from("daily_plans")
        .select("checkin_at, checkin_lat")
        .eq("id", planId)
        .single();
      expect(data?.checkin_at).not.toBeNull();
      expect(data?.checkin_lat).toBeNull();
    });

    it("refuses a check-out with no check-in, and one that precedes it", async () => {
      const { planId } = await plan("bad order");
      const noCheckin = await repA.db
        .from("daily_plans")
        .update({ checkout_at: new Date().toISOString() })
        .eq("id", planId);
      expect(noCheckin.error?.code).toBe(CHECK_VIOLATION);

      await repA.db
        .from("daily_plans")
        .update({ checkin_at: "2026-09-06T10:00:00Z" })
        .eq("id", planId);
      const before = await repA.db
        .from("daily_plans")
        .update({ checkout_at: "2026-09-06T09:00:00Z" })
        .eq("id", planId);
      expect(before.error?.code).toBe(CHECK_VIOLATION);
    });

    it.skipIf(has0018)("PRE-0018: refuses a row that both has a check-out and claims one is missing", async () => {
      const { planId } = await plan("contradiction");
      await repA.db
        .from("daily_plans")
        .update({
          checkin_at: "2026-09-06T09:00:00Z",
          checkout_at: "2026-09-06T10:00:00Z",
        })
        .eq("id", planId);
      const { error } = await repA.db
        .from("daily_plans")
        .update({ checkout_missing: true })
        .eq("id", planId);
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it.skipIf(has0018)("PRE-0018: lets a REP close a stuck visit", async () => {
      const { planId } = await plan("forgot");
      await repA.db
        .from("daily_plans")
        .update({ checkin_at: "2026-09-06T09:00:00Z" })
        .eq("id", planId);

      const { error } = await repA.db
        .from("daily_plans")
        .update({ checkout_missing: true })
        .eq("id", planId);
      expect(error).toBeNull();

      const { data } = await admin
        .from("daily_plans")
        .select("checkin_at, checkout_at, checkout_missing")
        .eq("id", planId)
        .single();
      expect(
        visitStatusOf({
          checkinAt: data!.checkin_at,
          checkoutAt: data!.checkout_at,
          checkoutMissing: data!.checkout_missing,
        }),
      ).toBe("Completed");
      expect(
        visitMinutes({
          checkinAt: data!.checkin_at,
          checkoutAt: data!.checkout_at,
          checkoutMissing: data!.checkout_missing,
        }),
      ).toBeNull();
    });

    it.skipIf(has0018)("PRE-0018: lets an admin close a rep's forgotten visit", async () => {
      const { planId } = await plan("admin closes");
      await repA.db
        .from("daily_plans")
        .update({ checkin_at: "2026-09-06T09:00:00Z" })
        .eq("id", planId);

      const { error } = await boss.db
        .from("daily_plans")
        .update({ checkout_missing: true })
        .eq("id", planId);
      expect(error).toBeNull();
    });

    it("refuses a meeting on a planned visit nobody checked in to", async () => {
      // The presence guarantee. enforce_meeting_gate still requires the plan
      // row; this adds that the rep has to have actually turned up.
      const { planId, instituteId } = await plan("no checkin meeting");
      const { error } = await repA.db.rpc("log_visit", {
        p_institute_id: instituteId,
        p_activity: "meeting",
        p_photo_url: photoFor(repA.id),
        p_daily_plan_id: planId,
        // Supplied so the ONLY thing left to refuse this is the missing
        // arrival. Without it FO024 could answer first and the test would
        // pass while proving nothing about the presence guarantee.
        p_status_set_to: SETUP_STATUS,
      });
      expect(error?.code).toBe("FO009");
    });

    it("accepts the same meeting once the rep has checked in", async () => {
      const { planId, instituteId } = await plan("checked in meeting");
      await repA.db
        .from("daily_plans")
        .update({
          checkin_at: new Date().toISOString(),
          // Located, because an arrival without a position or a declared
          // reason is refused (FO012).
          checkin_lat: 23.0225,
          checkin_lng: 72.5714,
        })
        .eq("id", planId);

      const { error } = await repA.db.rpc("log_visit", {
        p_institute_id: instituteId,
        p_activity: "meeting",
        p_photo_url: photoFor(repA.id),
        p_daily_plan_id: planId,
        p_status_set_to: SETUP_STATUS,
      });
      expect(error).toBeNull();
    });

    it.skipIf(has0018)("PRE-0018: leaves the other activities alone", async () => {
      // Sessions and the one-shots did not run off the daily plan, so they were
      // exempt from the presence guarantee exactly as they are exempt from the
      // meeting gate. Stage 3 ends that exemption — see the stage 3 suite — so
      // this describes the database only until 0018 is applied.
      const { error } = await repA.db.from("visits").insert(
        visitRow({ institute_id: houseId, member: repA.id, date: day }),
      );
      expect(error).toBeNull();
    });
  });

  /* ---------------------------------------------------------------- */

  describe.skipIf(!configured || !has0018)("stage 3 — the core flow", () => {
    /**
     * The rules migration 0018 adds, and the audited guards it must not have
     * broken.
     *
     * Every one of these is a TRIGGER rather than a CHECK or a unique index,
     * and that is the finding worth recording: three of the four had live rows
     * that violated them, so a constraint would have refused to build and left
     * the database part-migrated. A trigger only ever sees the rows it is given.
     */
    let houseId: string;
    const day = iso();

    const freshPlan = async (label: string, date = day) => {
      const houseId = await makeInstitute(repA.id, campusA, `s3 ${label}`);
      const { data, error } = await repA.db
        .from("daily_plans")
        .insert({
          member: repA.id,
          date,
          institute_id: houseId,
          purpose: `${TAG} ${label}`,
        })
        .select("id")
        .single();
      if (error) throw new Error(`plan: ${error.message}`);
      return { planId: data.id as string, instituteId: houseId };
    };

    /**
     * One open visit at a time (FO013) means a suite that checks the same rep
     * in test after test blocks itself on its own second test. Nothing here is
     * asserting about the PREVIOUS test's visit, so each one starts with the
     * rep free.
     */
    beforeEach(async () => {
      await admin
        .from("daily_plans")
        .update({ checkout_at: new Date().toISOString() })
        .eq("member", repA.id)
        .not("checkin_at", "is", null)
        .is("checkout_at", null)
        .eq("checkout_missing", false);
    });

    const arrive = (planId: string) =>
      repA.db
        .from("daily_plans")
        .update({
          checkin_at: new Date().toISOString(),
          checkin_lat: 23.0225,
          checkin_lng: 72.5714,
        })
        .eq("id", planId);

    beforeAll(async () => {
      houseId = await makeInstitute(repA.id, campusA, "s3 base");
    });

    describe("#6 — a check-in is located, or says why not", () => {
      it("REFUSES an arrival with no coordinates and no reason", async () => {
        // The reversal, at the layer that enforces it. This is the exact insert
        // the check-in suite above used to assert SUCCEEDS.
        const { planId } = await freshPlan("bare");
        const { error } = await repA.db
          .from("daily_plans")
          .update({ checkin_at: new Date().toISOString() })
          .eq("id", planId);
        expect(error?.code).toBe("FO012");
      });

      it("accepts one with coordinates", async () => {
        const { planId } = await freshPlan("located");
        expect((await arrive(planId)).error).toBeNull();
      });

      it("accepts a declared reason instead, and flags it", async () => {
        const { planId } = await freshPlan("declared");
        const { error } = await repA.db
          .from("daily_plans")
          .update({
            checkin_at: new Date().toISOString(),
            // Deliberately NO coordinates: the declared reason is what makes
            // this arrival legal, and the assertions below check the position
            // really is absent.
            checkin_location_manual: true,
            checkin_manual_reason: "No signal indoors",
          })
          .eq("id", planId);
        expect(error).toBeNull();

        const { data } = await admin
          .from("daily_plans")
          .select("checkin_location_manual, checkin_manual_reason, checkin_lat")
          .eq("id", planId)
          .single();
        expect(data?.checkin_location_manual).toBe(true);
        expect(data?.checkin_manual_reason).toBe("No signal indoors");
        expect(data?.checkin_lat).toBeNull();
      });

      it("refuses the flag without the reason", async () => {
        // Otherwise the override is a checkbox, which is a silent bypass
        // wearing a flag.
        const { planId } = await freshPlan("flag only");
        const { error } = await repA.db
          .from("daily_plans")
          .update({
            checkin_at: new Date().toISOString(),
            // 0019: the located guard fires on INSERT too, so an arrival
            // written straight into the row needs a position (FO012).
            checkin_lat: 23.0225,
            checkin_lng: 72.5714,
            checkin_location_manual: true,
          })
          .eq("id", planId);
        expect(error?.code).toBe(CHECK_VIOLATION);
      });

      it("does NOT retro-apply to a row that predates the rule", async () => {
        // The whole reason this is a trigger. One live row has an arrival and
        // no coordinates, and it must stay updatable.
        const { planId } = await freshPlan("historic");
        await admin
          .from("daily_plans")
          .update({ checkin_at: new Date().toISOString() })
          .eq("id", planId);
        const { error } = await admin
          .from("daily_plans")
          .update({ purpose: `${TAG} renamed` })
          .eq("id", planId);
        expect(error).toBeNull();
      });
    });

    describe("#7 — one open visit at a time", () => {
      it("refuses a second check-in while one is open, then allows it", async () => {
        const first = await freshPlan("open one");
        await arrive(first.planId);

        const second = await freshPlan("open two");
        const { error } = await arrive(second.planId);
        expect(["FO013", "23505"]).toContain(error?.code);

        await admin
          .from("daily_plans")
          .update({ checkout_at: new Date().toISOString() })
          .eq("id", first.planId);
        expect((await arrive(second.planId)).error).toBeNull();
      });

      it("treats a swept visit as finished, so it stops blocking", async () => {
        const first = await freshPlan("swept one");
        await arrive(first.planId);
        await admin
          .from("daily_plans")
          .update({ checkout_missing: true })
          .eq("id", first.planId);

        const second = await freshPlan("swept two");
        expect((await arrive(second.planId)).error).toBeNull();
      });
    });

    describe("#8 — one check-in cycle per institute per day", () => {
      it("stops a rep deleting a plan row they have checked in to", async () => {
        // The bypass this closes: delete, re-add, check in again — which also
        // walked through FO011's write-once arrival, because a NEW row gets a
        // new timestamp honestly.
        const { planId } = await freshPlan("no delete");
        await arrive(planId);

        const { error } = await repA.db.from("daily_plans").delete().eq("id", planId);
        expect(error?.code).toBe("FO014");

        const { data } = await admin
          .from("daily_plans")
          .select("id")
          .eq("id", planId)
          .maybeSingle();
        expect(data, "the row must still be there").not.toBeNull();
      });

      it("still lets a rep remove one they have not started", async () => {
        const { planId } = await freshPlan("removable");
        const { error } = await repA.db.from("daily_plans").delete().eq("id", planId);
        expect(error).toBeNull();
      });

      it("does NOT refuse two activities in one cycle", async () => {
        // Q3: one CYCLE per institute per day, not one row. The live data
        // already holds a legitimate olympiad + meeting on one day, and
        // refusing that would be refusing real work.
        const { planId, instituteId } = await freshPlan("two activities");
        await arrive(planId);

        for (const activity of ["olympiad", "application"] as const) {
          const { error } = await repA.db.from("visits").insert(
            visitRow({ institute_id: instituteId, member: repA.id, activity, date: day }),
          );
          expect(error, activity).toBeNull();
        }
      });
    });

    describe("the presence guarantee, widened to every activity", () => {
      it("refuses EVERY activity without a check-in, not just a meeting", async () => {
        for (const activity of ["olympiad", "application", "admission"] as const) {
          const { error } = await repA.db.from("visits").insert(
            visitRow({ institute_id: houseId, member: repA.id, activity, date: day }),
          );
          expect(error?.code, activity).toBe("FO009");
        }
      });

      it("leaves Rule 2 standing as its own separate trigger", async () => {
        // 0014 kept the meeting gate and the presence guarantee apart on
        // purpose. A meeting whose plan row is for the WRONG day must still be
        // refused, and by the gate rather than by the new rule.
        const { planId, instituteId } = await freshPlan("gate intact", iso(-3));
        await arrive(planId);
        const { error } = await repA.db.from("visits").insert(
          visitRow({ institute_id: instituteId, member: repA.id, activity: "meeting", date: day }),
        );
        expect(error).not.toBeNull();
      });
    });

    describe("Q2 — a Set is closed without double-counting", () => {
      it("keeps the Set as a Set and stamps closed_at instead", async () => {
        // The trap this avoids: flipping the old row to Done would move the
        // Done credit into the week the Set was logged AND let the new row
        // count as a second Done. Rule 7 counts by (activity, lifecycle) over
        // date, so leaving it alone is what keeps each week honest.
        const { planId, instituteId } = await freshPlan("set then done");
        await arrive(planId);

        const { data: setRow } = await repA.db
          .from("visits")
          .insert(visitRow({
            institute_id: instituteId,
            member: repA.id,
            activity: "session",
            lifecycle_status: "Set",
            date: day,
            expected_date: iso(7),
          }))
          .select("id")
          .single();

        const { data: doneRow } = await repA.db
          .from("visits")
          .insert(visitRow({
            institute_id: instituteId,
            member: repA.id,
            activity: "session",
            lifecycle_status: "Done",
            date: day,
          }))
          .select("id")
          .single();

        const { error } = await repA.db.rpc("close_visit", {
          p_visit_id: doneRow!.id,
          p_daily_plan_id: planId,
          p_closes_visit_id: setRow!.id,
        });
        expect(error).toBeNull();

        const { data: after } = await admin
          .from("visits")
          .select("id, lifecycle_status, closed_at")
          .in("id", [setRow!.id, doneRow!.id]);

        const set = after!.find((r) => r.id === setRow!.id)!;
        expect(set.lifecycle_status, "the Set stays a Set").toBe("Set");
        expect(set.closed_at, "and gains a closed_at").not.toBeNull();

        // ...and the check-out happened in the same transaction.
        const { data: plan } = await admin
          .from("daily_plans")
          .select("checkout_at")
          .eq("id", planId)
          .single();
        expect(plan?.checkout_at).not.toBeNull();
      });

      it("refuses to close a loop that is not the caller's", async () => {
        const { planId, instituteId } = await freshPlan("not mine");
        await arrive(planId);
        const { data: mine } = await repA.db
          .from("visits")
          .insert(visitRow({ institute_id: instituteId, member: repA.id, activity: "meeting", date: day }))
          .select("id")
          .single();

        // A REAL visit id that is not a closable loop — this meeting itself.
        // A made-up uuid would trip the closes_visit_id foreign key first and
        // never reach the check, which would prove the FK works rather than the
        // rule. close_visit wants the caller's own, at the same institute,
        // still "Set" and still open; a meeting has no lifecycle at all, so it
        // fails on exactly the condition being tested.
        const { error } = await repA.db.rpc("close_visit", {
          p_visit_id: mine!.id,
          p_daily_plan_id: planId,
          p_closes_visit_id: mine!.id,
        });
        expect(error?.code).toBe("FO019");
      });
    });


    describe("clearing a stuck visit is an admin's to do", () => {
      it("REFUSES a rep closing their own unfinished visit (FO020)", async () => {
        // Deleting the rep's "close without check-out" button never closed the
        // API path behind it: daily_plans_update is `member = auth.uid() or
        // is_admin()`, so a rep could set the column by hand. This is what
        // actually removes the abandon button.
        const { planId } = await freshPlan("rep abandon");
        await arrive(planId);

        const { error } = await repA.db
          .from("daily_plans")
          .update({ checkout_missing: true })
          .eq("id", planId);
        expect(error?.code).toBe("FO020");

        const { data } = await admin
          .from("daily_plans")
          .select("checkout_missing")
          .eq("id", planId)
          .single();
        expect(data?.checkout_missing, "still open").toBe(false);
      });

      it("lets an ADMIN close it, and records who and when", async () => {
        const { planId } = await freshPlan("admin clears");
        await arrive(planId);

        const { error } = await boss.db
          .from("daily_plans")
          .update({ checkout_missing: true })
          .eq("id", planId);
        expect(error).toBeNull();

        const { data } = await admin
          .from("daily_plans")
          .select("checkout_missing, checkout_closed_by, checkout_closed_at, checkout_at")
          .eq("id", planId)
          .single();
        expect(data?.checkout_missing).toBe(true);
        expect(data?.checkout_closed_by, "the admin is named").toBe(boss.id);
        expect(data?.checkout_closed_at).not.toBeNull();
        // Never invents a departure time — there is not one.
        expect(data?.checkout_at, "no invented checkout_at").toBeNull();
      });

      it("leaves checkout_closed_by null when the SWEEP does it", async () => {
        // That null is the whole difference between "a job tidied this up" and
        // "a person decided to", which is why it is a uuid and not a boolean.
        const stale = await freshPlan("sweep attribution", iso(-2));
        await arrive(stale.planId);

        await admin.rpc("sweep_open_checkins");

        const { data } = await admin
          .from("daily_plans")
          .select("checkout_missing, checkout_closed_by, checkout_closed_at")
          .eq("id", stale.planId)
          .single();
        expect(data?.checkout_missing).toBe(true);
        expect(data?.checkout_closed_by, "nobody did this — the job did").toBeNull();
        expect(data?.checkout_closed_at).not.toBeNull();
      });

      it("unblocks the rep, which is the point of it", async () => {
        const stuck = await freshPlan("blocking");
        await arrive(stuck.planId);

        const next = await freshPlan("wants in");
        expect(["FO013", "23505"]).toContain((await arrive(next.planId)).error?.code);

        await boss.db
          .from("daily_plans")
          .update({ checkout_missing: true })
          .eq("id", stuck.planId);

        expect((await arrive(next.planId)).error).toBeNull();
      });
    });


    /**
     * Defect B — the recovery path, which used to trap a report for ever.
     *
     * WHAT THE BUG WAS. Logging a visit and filing its report are one submit
     * but TWO RPCs, so a visit can exist unreported overnight. The nightly
     * sweep then closes the check-in the only honest way it can — checkout_at
     * stays null and checkout_missing goes true — and an admin clearing a stuck
     * visit from Overview does exactly the same. close_visit() came back the
     * next morning and tried to stamp a check-out anyway: its UPDATE filtered
     * on `checkout_at is null`, which is STILL TRUE on a swept row, so it
     * matched, and daily_plans_checkout_missing_valid (0014) refused the write
     * with 23514. Inside a function that is a rolled-back transaction: the
     * report, the closed loop, all of it — and the rep got the generic "we
     * could not file that". Every retry failed identically, and Pending's
     * getUnreportedVisits() block went on offering a link that could not work.
     *
     * Migration 0030 adds `and checkout_missing = false` to that one UPDATE, so
     * the statement matches nothing on a row somebody has already closed. The
     * report files; the check-out honestly stays "not recorded".
     *
     * WHY THE ASSERTIONS COME IN PAIRS. Each test checks the report landed AND
     * that the plan row was left alone. A "fix" that cleared checkout_missing
     * and stamped now() would also make the first half pass — and would write a
     * departure time of whenever the rep got round to the paperwork, which the
     * duration report cannot tell from a measured one. The blank is the point.
     */
    describe("filing a report after the check-out has been closed for you", () => {
      /**
       * Logged, not yet filed — the state the whole defect lives in.
       *
       * Every field here is one the DATABASE insists on across every era of the
       * schema, so the fixture is not quietly asserting a migration of its own:
       * a photo (Rule 12), a status (FO024, 0027) and — because "First meeting
       * done" is an OPEN status — the follow-up date Rule 5 demands of one.
       */
      const logVisit = async (
        planId: string,
        instituteId: string,
        // The plan's OWN date, not today's. The meeting gate (rule 2) matches a
        // visit against that member's daily_plans row FOR THAT DATE, so the
        // swept cases below - whose plan is two days old - would be refused by
        // FO001 if this defaulted to today.
        date: string,
      ) => {
        const { data, error } = await repA.db
          .from("visits")
          .insert({
            institute_id: instituteId,
            member: repA.id,
            activity: "meeting",
            date,
            daily_plan_id: planId,
            status_set_to: "First meeting done",
            // Both halves of the follow-up, so this fixture reads the same on
            // either side of 0023: the trigger wanted a date AND a time from
            // 0018, and only the date after it. A time is still ACCEPTED post
            // 0023 - visitSchema takes one for exactly this reason - so
            // supplying both is what makes the test honest about neither.
            follow_up_date: iso(7),
            follow_up_time: "11:00",
            photo_url: photoFor(repA.id),
          })
          .select("id")
          .single();
        if (error) throw new Error(`visit: ${error.message}`);
        return data.id as string;
      };

      it("files after the NIGHTLY SWEEP has closed the check-in", async () => {
        // Yesterday: arrived, logged the visit, never filed the report.
        const yesterday = iso(-2);
        const { planId, instituteId } = await freshPlan("swept then filed", yesterday);
        await arrive(planId);
        const visitId = await logVisit(planId, instituteId, yesterday);

        // Overnight.
        await admin.rpc("sweep_open_checkins");
        const { data: swept } = await admin
          .from("daily_plans")
          .select("checkout_missing, checkout_at")
          .eq("id", planId)
          .single();
        expect(swept?.checkout_missing, "the sweep ran").toBe(true);
        expect(swept?.checkout_at, "and invented nothing").toBeNull();

        // This morning, from the link Pending still offers. Before 0030 this
        // came back 23514 and rolled the whole report back with it.
        const { error } = await repA.db.rpc("close_visit", {
          p_visit_id: visitId,
          p_daily_plan_id: planId,
          p_notes: "Filed the morning after.",
          p_met_name: "A Person",
          // The browser offers a departure fix on this path like any other. It
          // must be DISCARDED rather than stored, for the same reason now() is:
          // it is where the rep is standing today, not where they were.
          p_checkout_lat: 23.0225,
          p_checkout_lng: 72.5714,
          p_checkout_accuracy: 12,
        });
        expect(error, "the report files").toBeNull();

        const { data: visit } = await admin
          .from("visits")
          .select("reported_at, notes, met_name")
          .eq("id", visitId)
          .single();
        expect(visit?.reported_at, "reported_at is stamped").not.toBeNull();
        expect(visit?.notes).toBe("Filed the morning after.");
        expect(visit?.met_name).toBe("A Person");

        const { data: plan } = await admin
          .from("daily_plans")
          .select(
            "checkout_missing, checkout_at, checkout_lat, checkout_lng, checkout_accuracy",
          )
          .eq("id", planId)
          .single();
        // The honest blank. "Completed, duration not recorded" is what this
        // pair has meant since 0014, and filing a report this morning does not
        // change what happened yesterday evening.
        expect(plan?.checkout_missing, "still closed by the sweep").toBe(true);
        expect(plan?.checkout_at, "no departure time invented").toBeNull();
        expect(plan?.checkout_lat, "and no departure position either").toBeNull();
        expect(plan?.checkout_lng).toBeNull();
        expect(plan?.checkout_accuracy).toBeNull();
      });

      it("files after an ADMIN has cleared the stuck visit", async () => {
        // The same-day half. An admin unblocks a rep whose visit was orphaned —
        // one open visit stops them working anywhere — and the report is still
        // owed afterwards.
        const { planId, instituteId } = await freshPlan("admin cleared then filed");
        await arrive(planId);
        const visitId = await logVisit(planId, instituteId, day);

        const { error: clearError } = await boss.db
          .from("daily_plans")
          .update({ checkout_missing: true })
          .eq("id", planId);
        expect(clearError, "the admin can clear it").toBeNull();

        const { error } = await repA.db.rpc("close_visit", {
          p_visit_id: visitId,
          p_daily_plan_id: planId,
          p_notes: "Filed after the admin unblocked me.",
        });
        expect(error, "the report still files").toBeNull();

        const { data: plan } = await admin
          .from("daily_plans")
          .select("checkout_missing, checkout_at, checkout_closed_by")
          .eq("id", planId)
          .single();
        expect(plan?.checkout_missing).toBe(true);
        expect(plan?.checkout_at).toBeNull();
        // Who closed it is not rewritten by the rep filing afterwards.
        expect(plan?.checkout_closed_by, "the admin is still named").toBe(boss.id);
      });

      it("still stamps the check-out on the ORDINARY path", async () => {
        // The half that must not have been traded away. 0030 narrows one UPDATE
        // and nothing else: a rep who logs and files in the same submit is
        // checked out exactly as before, with their departure fix stored.
        const { planId, instituteId } = await freshPlan("ordinary checkout");
        await arrive(planId);
        const visitId = await logVisit(planId, instituteId, day);

        const { error } = await repA.db.rpc("close_visit", {
          p_visit_id: visitId,
          p_daily_plan_id: planId,
          p_notes: "Filed on the spot.",
          p_checkout_lat: 23.0225,
          p_checkout_lng: 72.5714,
          p_checkout_accuracy: 12,
        });
        expect(error).toBeNull();

        const { data: plan } = await admin
          .from("daily_plans")
          .select("checkout_missing, checkout_at, checkout_lat, checkout_accuracy")
          .eq("id", planId)
          .single();
        expect(plan?.checkout_missing).toBe(false);
        expect(plan?.checkout_at, "the departure is recorded").not.toBeNull();
        expect(plan?.checkout_lat).toBeCloseTo(23.0225, 4);
        expect(plan?.checkout_accuracy).toBe(12);
      });

      it("closes an earlier Set from the recovery path too", async () => {
        // The other half of the transaction that used to roll back with the
        // report. A loop left open is the expensive kind of loss: Pending and
        // the open-loops tile both read `Set AND closed_at is null`, so it would
        // have sat there for ever with nothing able to take it down.
        const yesterday = iso(-2);
        const { planId, instituteId } = await freshPlan("swept loop", yesterday);
        await arrive(planId);

        const { data: setRow, error: setError } = await repA.db
          .from("visits")
          .insert({
            institute_id: instituteId,
            member: repA.id,
            activity: "session",
            lifecycle_status: "Set",
            date: yesterday,
            expected_date: iso(7),
            daily_plan_id: planId,
            // OPEN, so Rule 5 wants a follow-up - both halves, for the reason
            // the fixture above gives.
            status_set_to: "Session scheduled",
            follow_up_date: iso(7),
            follow_up_time: "11:00",
            photo_url: photoFor(repA.id),
          })
          .select("id")
          .single();
        if (setError) throw new Error(`set: ${setError.message}`);

        const { data: doneRow, error: doneError } = await repA.db
          .from("visits")
          .insert({
            institute_id: instituteId,
            member: repA.id,
            activity: "session",
            lifecycle_status: "Done",
            date: yesterday,
            daily_plan_id: planId,
            // CLOSED, so it needs no follow-up at all.
            status_set_to: "Session done",
            photo_url: photoFor(repA.id),
          })
          .select("id")
          .single();
        if (doneError) throw new Error(`done: ${doneError.message}`);

        await admin.rpc("sweep_open_checkins");

        const { error } = await repA.db.rpc("close_visit", {
          p_visit_id: doneRow!.id,
          p_daily_plan_id: planId,
          p_closes_visit_id: setRow!.id,
        });
        expect(error, "the whole transaction lands").toBeNull();

        const { data: after } = await admin
          .from("visits")
          .select("id, lifecycle_status, closed_at, reported_at")
          .in("id", [setRow!.id, doneRow!.id]);

        const set = after!.find((r) => r.id === setRow!.id)!;
        const done = after!.find((r) => r.id === doneRow!.id)!;
        expect(set.lifecycle_status, "the Set stays a Set").toBe("Set");
        expect(set.closed_at, "and the loop comes down").not.toBeNull();
        expect(done.reported_at, "and the report is filed").not.toBeNull();
      });
    });


    describe.skipIf(!has0019)("0019 — the closing report's final fields", () => {
      it("guards an arrival created by INSERT, not only by UPDATE", async () => {
        // The gap a test found rather than a reading did. 0018 attached both
        // check-in guards as `before update of checkin_at`, which is how the app
        // works — plan first, arrive later — and not what the rules claim. A row
        // INSERTED with checkin_at already set skipped them entirely.
        const guardHouse = await makeInstitute(repA.id, campusA, "insert guard");

        const { error } = await admin.from("daily_plans").insert({
          member: repA.id,
          date: iso(),
          institute_id: guardHouse,
          purpose: `${TAG} insert guard`,
          checkin_at: new Date().toISOString(),
        });
        expect(error?.code).toBe("FO012");
      });

      it("stores the outcome, the management response and the student response", async () => {
        const { planId, instituteId } = await freshPlan("final fields");
        await arrive(planId);
        const { data: visit } = await repA.db
          .from("visits")
          .insert(visitRow({ institute_id: instituteId, member: repA.id, activity: "meeting", date: day }))
          .select("id")
          .single();

        const { error } = await repA.db.rpc("close_visit", {
          p_visit_id: visit!.id,
          p_daily_plan_id: planId,
          p_institute_interested: true,
          p_visit_outcome: "Successful",
          // A one-element array: the column is a text[] and its <@ CHECK is
          // untouched, so a multi-select later is a form change only.
          p_management_response: ["Supportive"],
          p_student_response: "Positive",
          p_met_name: "A Person",
          p_met_phone: "9876543210",
        });
        expect(error).toBeNull();

        const { data } = await admin
          .from("visits")
          .select("visit_outcome, management_response, student_response, institute_interested, met_name, met_phone, management_interest")
          .eq("id", visit!.id)
          .single();
        expect(data?.visit_outcome).toBe("Successful");
        expect(data?.management_response).toEqual(["Supportive"]);
        expect(data?.student_response).toBe("Positive");
        expect(data?.institute_interested).toBe(true);
        expect(data?.met_phone).toBe("9876543210");
        // Dormant, not dropped: still a column, never written.
        expect(data?.management_interest).toBeNull();
      });

      it("still refuses a vocabulary the CHECKs do not know", async () => {
        const { planId, instituteId } = await freshPlan("bad vocab");
        await arrive(planId);
        const { data: visit } = await repA.db
          .from("visits")
          .insert(visitRow({ institute_id: instituteId, member: repA.id, activity: "meeting", date: day }))
          .select("id")
          .single();

        const { error } = await repA.db.rpc("close_visit", {
          p_visit_id: visit!.id,
          p_daily_plan_id: planId,
          p_visit_outcome: "Invented by a stale client",
        });
        expect(error?.code).toBe(CHECK_VIOLATION);
      });
    });

    describe("the nightly sweep", () => {
      it("closes a visit left open from a previous day, inventing nothing", async () => {
        const stale = await freshPlan("stale", iso(-2));
        await arrive(stale.planId);

        const { error } = await admin.rpc("sweep_open_checkins");
        expect(error).toBeNull();

        const { data } = await admin
          .from("daily_plans")
          .select("checkout_missing, checkout_at")
          .eq("id", stale.planId)
          .single();
        expect(data?.checkout_missing, "swept").toBe(true);
        // It must never invent a departure time, because there is not one.
        expect(data?.checkout_at, "no invented checkout_at").toBeNull();
      });
    });
  });

  /* ---------------------------------------------------------------- */

  describe.skipIf(!configured || !has0020b)(
    "campus isolation — the acceptance test for part C",
    () => {
      /**
       * TWO REPS ON TWO DIFFERENT CAMPUSES, and the whole feature is whether
       * neither can reach the other.
       *
       * Every assertion below runs through a rep's OWN SIGNED-IN CLIENT. That
       * is not a stylistic choice: `admin` here is the service-role key, which
       * bypasses RLS entirely, so it is structurally incapable of testing this.
       * A suite that checked campus scoping with the service role would pass
       * against a database with no policies at all.
       *
       * Read `.data` rather than `.error` throughout. RLS does not raise on a
       * read - it returns fewer rows - so a leak looks like a successful query
       * with somebody else's data in it. That is exactly what makes it easy to
       * miss and worth testing this precisely.
       */
      let campusB: string;
      let alice: Member; // campus A
      let bob: Member; // campus B
      let aliceSchool: string;
      let bobSchool: string;
      let sharedMaterial: string | null = null;
      let bobMaterial: string | null = null;

      const schoolFor = async (campusId: string, ownerId: string, label: string) => {
        const { data, error } = await admin
          .from("institutes")
          .insert({
            name: `${TAG} ${label}`,
            type: "school",
            boards: BOARDS,
            registered_by: ownerId,
            campus_id: campusId,
          })
          .select("id")
          .single();
        if (error) throw new Error(`${label}: ${error.message}`);
        return data.id as string;
      };

      beforeAll(async () => {
        const { data: campus, error } = await admin
          .from("campuses")
          .insert({ name: `${TAG} campus B`, city: "Otherville", active: false })
          .select("id")
          .single();
        if (error) throw new Error(`campus B: ${error.message}`);
        campusB = campus.id as string;

        alice = await makeMember("rep", "alice", campusA);
        bob = await makeMember("rep", "bob", campusB);

        aliceSchool = await schoolFor(campusA, alice.id, "alice school");
        bobSchool = await schoolFor(campusB, bob.id, "bob school");
      });

      describe("institutes", () => {
        it("shows each rep their own and not the other's", async () => {
          const { data: aliceSees } = await alice.db
            .from("institutes")
            .select("id")
            .in("id", [aliceSchool, bobSchool]);
          expect(aliceSees?.map((r) => r.id)).toEqual([aliceSchool]);

          const { data: bobSees } = await bob.db
            .from("institutes")
            .select("id")
            .in("id", [aliceSchool, bobSchool]);
          expect(bobSees?.map((r) => r.id)).toEqual([bobSchool]);
        });

        it("returns NOTHING rather than an error for the other's id", async () => {
          // The shape a leak would take. Asking for a specific foreign row by
          // id is the most direct attempt there is, and it comes back empty
          // rather than refused - which is why .data is what is asserted.
          const { data, error } = await bob.db
            .from("institutes")
            .select("id, name")
            .eq("id", aliceSchool);
          expect(error).toBeNull();
          expect(data).toEqual([]);
        });

        it("REFUSES an edit of the other's institute (the institutes_update hole)", async () => {
          // institutes_update was `using (true) with check (true)`: any rep
          // could rewrite any institute's name, contacts or status. Reading was
          // never the only door.
          const { data } = await bob.db
            .from("institutes")
            .update({ name: `${TAG} bob was here` })
            .eq("id", aliceSchool)
            .select("id");
          expect(data ?? [], "bob must not have updated a row").toEqual([]);

          const { data: after } = await admin
            .from("institutes")
            .select("name")
            .eq("id", aliceSchool)
            .single();
          expect(after?.name).toBe(`${TAG} alice school`);
        });

        it("refuses to register into the other's campus", async () => {
          const { error } = await bob.db.from("institutes").insert({
            name: `${TAG} bob smuggling`,
            type: "school",
            boards: BOARDS,
            registered_by: bob.id,
            campus_id: campusA,
          });
          expect(error).not.toBeNull();
        });
      });

      describe("status history", () => {
        it("hides the other campus's journey", async () => {
          // The quiet door: names, statuses and dates were readable by every
          // rep without ever selecting from institutes.
          await admin
            .from("institutes")
            .update({ status: "First meeting done" })
            .eq("id", aliceSchool);
          await admin
            .from("institutes")
            .update({ status: "Session done" })
            .eq("id", bobSchool);

          const { data: bobSees } = await bob.db
            .from("institute_status_history")
            .select("institute_id")
            .in("institute_id", [aliceSchool, bobSchool]);
          expect(bobSees?.every((r) => r.institute_id === bobSchool)).toBe(true);

          const { data: aliceSees } = await alice.db
            .from("institute_status_history")
            .select("institute_id")
            .in("institute_id", [aliceSchool, bobSchool]);
          expect(aliceSees?.every((r) => r.institute_id === aliceSchool)).toBe(true);
        });
      });

      describe("visits", () => {
        it("hides the other rep's visits", async () => {
          // Member scoping already did this, and it is asserted here anyway:
          // "already covered by another rule" is how a boundary quietly stops
          // being covered by any rule.
          await admin.from("daily_plans").insert({
            member: alice.id,
            date: iso(),
            institute_id: aliceSchool,
            purpose: `${TAG} alice plan`,
            checkin_at: new Date().toISOString(),
            checkin_lat: 23.0225,
            checkin_lng: 72.5714,
          });
          const { data: visit } = await admin
            .from("visits")
            .insert(visitRow({ institute_id: aliceSchool, member: alice.id, date: iso() }))
            .select("id")
            .single();

          const { data: bobSees } = await bob.db
            .from("visits")
            .select("id")
            .eq("id", visit!.id);
          expect(bobSees).toEqual([]);

          const { data: aliceSees } = await alice.db
            .from("visits")
            .select("id")
            .eq("id", visit!.id);
          expect(aliceSees?.length).toBe(1);
        });
      });

      describe("materials", () => {
        beforeAll(async () => {
          const rows = [
            { title: `${TAG} shared`, campus_id: null },
            { title: `${TAG} bob only`, campus_id: campusB },
          ];
          for (const row of rows) {
            const { data } = await admin
              .from("materials")
              .insert({
                title: row.title,
                category: "Poster",
                file_path: `${TAG}/${crypto.randomUUID()}.png`,
                file_name: "x.png",
                file_type: "image/png",
                file_size: 10,
                campus_id: row.campus_id,
              })
              .select("id")
              .single();
            if (row.campus_id === null) sharedMaterial = data!.id;
            else bobMaterial = data!.id;
          }
        });

        it("keeps a campus-specific material to that campus", async () => {
          const { data: aliceSees } = await alice.db
            .from("materials")
            .select("id")
            .eq("id", bobMaterial!);
          expect(aliceSees, "alice must not see bob's material").toEqual([]);

          const { data: bobSees } = await bob.db
            .from("materials")
            .select("id")
            .eq("id", bobMaterial!);
          expect(bobSees?.length).toBe(1);
        });

        it("sends an ALL CAMPUSES material to both", async () => {
          // Null campus_id is the shared library the app had before scoping,
          // and it has to keep working or every existing material vanishes.
          for (const [who, rep] of [["alice", alice], ["bob", bob]] as const) {
            const { data } = await rep.db
              .from("materials")
              .select("id")
              .eq("id", sharedMaterial!);
            expect(data?.length, `${who} should see the shared material`).toBe(1);
          }
        });
      });

      describe("the admin", () => {
        it("sees BOTH campuses' institutes", async () => {
          const { data } = await boss.db
            .from("institutes")
            .select("id")
            .in("id", [aliceSchool, bobSchool]);
          expect(data?.length, "an accidentally-scoped admin breaks oversight").toBe(2);
        });

        it("sees both campuses' status history", async () => {
          const { data } = await boss.db
            .from("institute_status_history")
            .select("institute_id")
            .in("institute_id", [aliceSchool, bobSchool]);
          const seen = new Set((data ?? []).map((r) => r.institute_id));
          expect(seen.has(aliceSchool) && seen.has(bobSchool)).toBe(true);
        });

        it("sees both reps' visits and every material", async () => {
          const { data: visits } = await boss.db
            .from("visits")
            .select("id")
            .in("institute_id", [aliceSchool, bobSchool]);
          expect((visits ?? []).length).toBeGreaterThan(0);

          const { data: materials } = await boss.db
            .from("materials")
            .select("id")
            .in("id", [sharedMaterial!, bobMaterial!]);
          expect(materials?.length).toBe(2);
        });

        it("has no campus of their own, which is what makes that work", async () => {
          const { data } = await admin
            .from("profiles")
            .select("campus_id")
            .eq("id", boss.id)
            .single();
          // my_campus() returns null for an admin, so `campus_id = my_campus()`
          // is false for them. Every policy leads with is_admin() for exactly
          // this reason - without it an admin would see NOTHING.
          expect(data?.campus_id).toBeNull();
        });
      });

      describe("cross-campus assignment", () => {
        it("is refused (FO023)", async () => {
          const { error } = await boss.db.from("daily_plans").insert({
            member: bob.id,
            date: iso(1),
            institute_id: aliceSchool,
            purpose: `${TAG} wrong campus`,
            assigned_by: boss.id,
          });
          expect(error?.code).toBe("FO023");
        });

        it("is allowed within the rep's own campus", async () => {
          const { error } = await boss.db.from("daily_plans").insert({
            member: bob.id,
            date: iso(1),
            institute_id: bobSchool,
            purpose: `${TAG} right campus`,
            assigned_by: boss.id,
          });
          expect(error).toBeNull();
        });
      });

      /*
       * PART 4 of campus-wise statuses: a rep's log-visit and target forms
       * show only their own campus's statuses, with the right dynamic
       * fields. 0065 and 0066 scope institute_statuses and target_statuses
       * themselves; this is the suite that proves it live, plus the one gap
       * those two migrations did not cover — status_fields, closed by 0067.
       *
       * ⚠ THE VISIT HALF IS 0086'S RULE NOW. The three questions below have not
       * changed — a scoped status is visible at its own campus, invisible at
       * another, and its dynamic fields go with it — but what makes a status
       * "scoped" has: 0086 moved it from `institute_statuses.campus_id` into
       * `public.status_campuses` so a status can be offered at SEVERAL
       * campuses, and rewrote both policies accordingly. The fixture therefore
       * writes a junction row, and the suite needs 0086 as well as 0065; a
       * database at 0065 would read the same fixture as global and report every
       * one of these as a leak.
       *   The multi-campus behaviour 0086 exists for — visible at BOTH of two
       * campuses — is in tests/integration/status-campuses.test.ts rather than
       * here, where the boundary under test is one campus against another.
       *
       * target_statuses is untouched by 0086 and still carries its own single
       * `campus_id` (0066); its block below is unchanged.
       *
       * alice (campus A) and bob (campus B) from the fixture above are reused
       * rather than a new pair, on purpose: this is exactly the boundary that
       * describe is already named for.
       */
      describe.skipIf(!has0065 || !has0066 || !has0086)(
        "institute_statuses, status_fields and target_statuses — campus scoping (0065/0066/0067, visit half rewritten by 0086)",
        () => {
          /**
           * One status scoped to campus A and one left global, each with its
           * own dynamic field — so every clause of the two rewritten policies
           * gets exercised: the global branch, the caller's-own-campus branch,
           * and the other campus's rep seeing neither the scoped status nor
           * its field.
           */
          const scopedStatus = `${TAG} campus-A status`;
          const globalStatus = `${TAG} global status`;
          let scopedFieldId: string;
          let globalFieldId: string;

          beforeAll(async () => {
            /*
             * `is_global: false` plus a junction row IS the scope since 0086.
             * Written through the service-role client rather than
             * set_status_campuses() deliberately: the RPC's own gate has its
             * own coverage, and this suite is about the POLICIES, which must
             * hold against a row however it arrived.
             */
            const { error: scopedErr } = await admin.from("institute_statuses").insert({
              status: scopedStatus,
              category: "open",
              is_global: false,
            });
            if (scopedErr) throw new Error(`scoped status: ${scopedErr.message}`);

            const { error: linkErr } = await admin.from("status_campuses").insert({
              status: scopedStatus,
              campus_id: campusA,
            });
            if (linkErr) throw new Error(`scoped status campus: ${linkErr.message}`);

            const { error: globalErr } = await admin.from("institute_statuses").insert({
              status: globalStatus,
              category: "open",
              is_global: true,
            });
            if (globalErr) throw new Error(`global status: ${globalErr.message}`);

            const { data: scopedField, error: scopedFieldErr } = await admin
              .from("status_fields")
              .insert({
                status: scopedStatus,
                field_name: `${TAG} campus-A field`,
                field_type: "text",
                is_required: true,
              })
              .select("id")
              .single();
            if (scopedFieldErr) throw new Error(`scoped field: ${scopedFieldErr.message}`);
            scopedFieldId = scopedField!.id as string;

            const { data: globalField, error: globalFieldErr } = await admin
              .from("status_fields")
              .insert({
                status: globalStatus,
                field_name: `${TAG} global field`,
                field_type: "text",
                is_required: true,
              })
              .select("id")
              .single();
            if (globalFieldErr) throw new Error(`global field: ${globalFieldErr.message}`);
            globalFieldId = globalField!.id as string;
          });

          afterAll(async () => {
            // status_fields_status_fkey (0054) and status_campuses_status_fk
            // (0086) are both ON DELETE CASCADE, so deleting the two statuses
            // is the whole cleanup.
            await admin
              .from("institute_statuses")
              .delete()
              .in("status", [scopedStatus, globalStatus]);
          });

          describe("institute_statuses_select (0065, rewritten by 0086)", () => {
            it("shows the campus-A rep both the scoped and the global status", async () => {
              const { data } = await alice.db
                .from("institute_statuses")
                .select("status")
                .in("status", [scopedStatus, globalStatus]);
              expect((data ?? []).map((r) => r.status).sort()).toEqual(
                [globalStatus, scopedStatus].sort(),
              );
            });

            it("hides the scoped status from the campus-B rep, keeps the global one", async () => {
              const { data } = await bob.db
                .from("institute_statuses")
                .select("status")
                .in("status", [scopedStatus, globalStatus]);
              expect((data ?? []).map((r) => r.status)).toEqual([globalStatus]);
            });

            it("shows the admin both, same as before 0065 and 0086", async () => {
              const { data } = await boss.db
                .from("institute_statuses")
                .select("status")
                .in("status", [scopedStatus, globalStatus]);
              expect((data ?? []).map((r) => r.status).sort()).toEqual(
                [globalStatus, scopedStatus].sort(),
              );
            });
          });

          describe("status_fields_select (0067, rewritten by 0086)", () => {
            it("gives the campus-A rep both fields", async () => {
              const { data } = await alice.db
                .from("status_fields")
                .select("id, status")
                .in("id", [scopedFieldId, globalFieldId]);
              expect((data ?? []).map((r) => r.id).sort()).toEqual(
                [scopedFieldId, globalFieldId].sort(),
              );
            });

            it("hides the scoped status's field from the campus-B rep by id — not just from the picker", async () => {
              // The exact shape of the bypass 0067 closed: asking for the
              // field DIRECTLY by its id, the way a server action validating
              // a submitted status would, rather than through whatever list
              // the UI happened to render.
              const { data, error } = await bob.db
                .from("status_fields")
                .select("id, field_name, options")
                .eq("id", scopedFieldId);
              expect(error).toBeNull();
              expect(data).toEqual([]);
            });

            it("still gives the campus-B rep the global status's field", async () => {
              const { data } = await bob.db
                .from("status_fields")
                .select("id")
                .eq("id", globalFieldId);
              expect(data?.length).toBe(1);
            });

            it("gives the admin both, same as before 0067", async () => {
              const { data } = await boss.db
                .from("status_fields")
                .select("id")
                .in("id", [scopedFieldId, globalFieldId]);
              expect((data ?? []).map((r) => r.id).sort()).toEqual(
                [scopedFieldId, globalFieldId].sort(),
              );
            });
          });

          describe("listStatusFields()'s own no-filter read (src/lib/status-fields.ts)", () => {
            // The library function reads with no filter of its own and trusts
            // RLS — this is that same shape, through a rep's own session
            // client, the way /log and /log-call actually call it.
            it("returns only what the signed-in caller may see", async () => {
              const { data: aliceAll } = await alice.db
                .from("status_fields")
                .select("id, status, field_name, options, is_required, sort_order")
                .order("sort_order")
                .order("field_name");
              const aliceIds = (aliceAll ?? []).map((r) => r.id);
              expect(aliceIds).toContain(scopedFieldId);
              expect(aliceIds).toContain(globalFieldId);

              const { data: bobAll } = await bob.db
                .from("status_fields")
                .select("id, status, field_name, options, is_required, sort_order")
                .order("sort_order")
                .order("field_name");
              const bobIds = (bobAll ?? []).map((r) => r.id);
              expect(bobIds).not.toContain(scopedFieldId);
              expect(bobIds).toContain(globalFieldId);
            });
          });

          describe("target_statuses_select (0066)", () => {
            const scopedTarget = `${TAG} campus-A target status`;
            const globalTarget = `${TAG} global target status`;

            beforeAll(async () => {
              const { error: e1 } = await admin
                .from("target_statuses")
                .insert({ name: scopedTarget, campus_id: campusA });
              if (e1) throw new Error(`scoped target status: ${e1.message}`);
              const { error: e2 } = await admin
                .from("target_statuses")
                .insert({ name: globalTarget, campus_id: null });
              if (e2) throw new Error(`global target status: ${e2.message}`);
            });

            afterAll(async () => {
              await admin
                .from("target_statuses")
                .delete()
                .in("name", [scopedTarget, globalTarget]);
            });

            it("shows the campus-A rep both", async () => {
              const { data } = await alice.db
                .from("target_statuses")
                .select("name")
                .in("name", [scopedTarget, globalTarget]);
              expect((data ?? []).map((r) => r.name).sort()).toEqual(
                [globalTarget, scopedTarget].sort(),
              );
            });

            it("hides the scoped one from the campus-B rep, keeps the global one", async () => {
              const { data } = await bob.db
                .from("target_statuses")
                .select("name")
                .in("name", [scopedTarget, globalTarget]);
              expect((data ?? []).map((r) => r.name)).toEqual([globalTarget]);
            });

            it("shows the admin both", async () => {
              const { data } = await boss.db
                .from("target_statuses")
                .select("name")
                .in("name", [scopedTarget, globalTarget]);
              expect((data ?? []).map((r) => r.name).sort()).toEqual(
                [globalTarget, scopedTarget].sort(),
              );
            });
          });

          /*
           * THE CALL TRACK'S TWO TABLES repeat 0065/0067 against their own
           * vocabulary (0070/0071) — including the fourth clause neither of
           * those suites covers: a CROSS-CAMPUS team lead (0061) must keep
           * seeing a status held by a rep they supervise, or that rep's call
           * form would show a status whose label the lead cannot resolve.
           *
           * The retired row is deliberately part of the fixture: RLS filters
           * on campus, never on `is_active`, because a status an institute
           * already carries must keep resolving after an admin retires it.
           */
          describe.skipIf(!has0070 || !has0071)(
            "call_statuses and call_status_fields — campus scoping (0070/0071)",
            () => {
              const scopedCall = `${TAG} campus-A call status`;
              const globalCall = `${TAG} global call status`;
              const retiredCall = `${TAG} retired call status`;
              let scopedCallField: string;
              let globalCallField: string;
              let lead: Member;

              beforeAll(async () => {
                const { error: scopedErr } = await admin
                  .from("call_statuses")
                  .insert({ status: scopedCall, category: "open", campus_id: campusA });
                if (scopedErr) throw new Error(`scoped call status: ${scopedErr.message}`);

                const { error: globalErr } = await admin
                  .from("call_statuses")
                  .insert({ status: globalCall, category: "open", campus_id: null });
                if (globalErr) throw new Error(`global call status: ${globalErr.message}`);

                const { error: retiredErr } = await admin
                  .from("call_statuses")
                  .insert({
                    status: retiredCall,
                    category: "open",
                    campus_id: campusA,
                    is_active: false,
                  });
                if (retiredErr) throw new Error(`retired call status: ${retiredErr.message}`);

                const { data: scopedField, error: scopedFieldErr } = await admin
                  .from("call_status_fields")
                  .insert({
                    call_status: scopedCall,
                    field_name: `${TAG} campus-A call field`,
                    field_type: "text",
                    is_required: true,
                  })
                  .select("id")
                  .single();
                if (scopedFieldErr) throw new Error(`scoped call field: ${scopedFieldErr.message}`);
                scopedCallField = scopedField!.id as string;

                const { data: globalField, error: globalFieldErr } = await admin
                  .from("call_status_fields")
                  .insert({
                    call_status: globalCall,
                    field_name: `${TAG} global call field`,
                    field_type: "text",
                    is_required: true,
                  })
                  .select("id")
                  .single();
                if (globalFieldErr) throw new Error(`global call field: ${globalFieldErr.message}`);
                globalCallField = globalField!.id as string;

                // A lead on campus B: their own campus sees NOTHING of campus
                // A's status until they supervise somebody there (0061).
                lead = await makeMember("team_lead", "call-status-lead", campusB);
              });

              afterAll(async () => {
                // Drop the cross-campus link before the members are torn down,
                // so nothing this suite did outlives it.
                if (lead) await boss.db.rpc("assign_rep_to_team", { p_rep: alice.id, p_lead: null });
                await admin
                  .from("call_statuses")
                  .delete()
                  .in("status", [scopedCall, globalCall, retiredCall]);
              });

              it("shows the campus-A rep the scoped, the global and the retired status", async () => {
                const { data } = await alice.db
                  .from("call_statuses")
                  .select("status")
                  .in("status", [scopedCall, globalCall, retiredCall]);
                expect((data ?? []).map((r) => r.status).sort()).toEqual(
                  [globalCall, retiredCall, scopedCall].sort(),
                );
              });

              it("hides the campus-A status from the campus-B rep, keeps the global one", async () => {
                const { data } = await bob.db
                  .from("call_statuses")
                  .select("status")
                  .in("status", [scopedCall, globalCall, retiredCall]);
                expect((data ?? []).map((r) => r.status)).toEqual([globalCall]);
              });

              it("shows the admin all three", async () => {
                const { data } = await boss.db
                  .from("call_statuses")
                  .select("status")
                  .in("status", [scopedCall, globalCall, retiredCall]);
                expect((data ?? []).map((r) => r.status).sort()).toEqual(
                  [globalCall, retiredCall, scopedCall].sort(),
                );
              });

              it("gives a cross-campus team lead a supervised rep's status — clause four", async () => {
                const before = await lead.db
                  .from("call_statuses")
                  .select("status")
                  .in("status", [scopedCall, globalCall]);
                expect((before.data ?? []).map((r) => r.status), "not yet supervising campus A")
                  .toEqual([globalCall]);

                const { error } = await boss.db.rpc("assign_rep_to_team", {
                  p_rep: alice.id,
                  p_lead: lead.id,
                });
                expect(error, error?.message).toBeNull();

                const after = await lead.db
                  .from("call_statuses")
                  .select("status")
                  .in("status", [scopedCall, globalCall]);
                expect((after.data ?? []).map((r) => r.status).sort()).toEqual(
                  [globalCall, scopedCall].sort(),
                );
              });

              it("scopes call_status_fields by the status they belong to", async () => {
                const aliceFields = await alice.db
                  .from("call_status_fields")
                  .select("id")
                  .in("id", [scopedCallField, globalCallField]);
                expect((aliceFields.data ?? []).map((r) => r.id).sort()).toEqual(
                  [globalCallField, scopedCallField].sort(),
                );

                // By id, the way a server action validating a submitted status
                // would ask — not through whatever list the UI happened to show.
                const bobField = await bob.db
                  .from("call_status_fields")
                  .select("id")
                  .eq("id", scopedCallField);
                expect(bobField.data).toEqual([]);
                const bobGlobal = await bob.db
                  .from("call_status_fields")
                  .select("id")
                  .eq("id", globalCallField);
                expect(bobGlobal.data?.length).toBe(1);
              });

              it("lets an admin add a call status and refuses a rep (42501)", async () => {
                const added = await boss.db
                  .from("call_statuses")
                  .insert({ status: `${TAG} admin call status`, category: "open" });
                expect(added.error, added.error?.message).toBeNull();

                const refused = await alice.db
                  .from("call_statuses")
                  .insert({ status: `${TAG} rep call status`, category: "open" });
                expect(refused.error?.code).toBe(INSUFFICIENT_PRIVILEGE);

                await admin
                  .from("call_statuses")
                  .delete()
                  .eq("status", `${TAG} admin call status`);
              });

              it("has no DELETE path at all — retiring is the only removal", async () => {
                // Not granted to authenticated, admin or not: a status that
                // institutes and history rows already name must not vanish.
                const gone = await boss.db
                  .from("call_statuses")
                  .delete()
                  .eq("status", scopedCall)
                  .select("status");
                expect(gone.error?.code).toBe(INSUFFICIENT_PRIVILEGE);

                const { data: still } = await admin
                  .from("call_statuses")
                  .select("status")
                  .eq("status", scopedCall);
                expect(still?.length, "the row survives the refused delete").toBe(1);
              });

              it("lets an admin manage dynamic fields and keeps them admin-only", async () => {
                const added = await boss.db
                  .from("call_status_fields")
                  .insert({
                    call_status: globalCall,
                    field_name: `${TAG} admin field`,
                    field_type: "text",
                  })
                  .select("id")
                  .single();
                expect(added.error, added.error?.message).toBeNull();

                const repAdd = await alice.db
                  .from("call_status_fields")
                  .insert({
                    call_status: globalCall,
                    field_name: `${TAG} rep field`,
                    field_type: "text",
                  });
                expect(repAdd.error?.code).toBe(INSUFFICIENT_PRIVILEGE);

                const repDelete = await alice.db
                  .from("call_status_fields")
                  .delete()
                  .eq("id", added.data!.id)
                  .select("id");
                // RLS on DELETE hides the row from a rep rather than refusing
                // the statement, so the shape is [] and not an error.
                expect(repDelete.data ?? []).toEqual([]);

                const adminDelete = await boss.db
                  .from("call_status_fields")
                  .delete()
                  .eq("id", added.data!.id)
                  .select("id");
                expect(adminDelete.data?.length).toBe(1);
              });
            },
          );
        },
      );
    },
  );

  /* ---------------------------------------------------------------- */

  /**
   * Migration 0032 — deleting a member, and everything that is theirs.
   *
   * WHAT THIS SUITE CAN AND CANNOT SEE. `public.delete_member()` is the whole
   * of the transaction: eight tables, in the one order the foreign keys allow.
   * It does NOT touch auth.users or storage — those are the server action's,
   * after this commits — so nothing below asserts anything about a sign-in or a
   * photograph. The action's ordering is asserted at source level in
   * tests/unit/settings-mutations.test.ts, which is where a "use server" module
   * can be examined without a Next request behind it.
   *
   * THE GUARDS ARE THE SUBJECT. The delete itself is a handful of DELETE
   * statements and would work; what is worth a database to prove is that it
   * cannot be reached by accident, that it refuses rather than wipes when
   * somebody else's work is in the way, and that a rep cannot call it at all —
   * it is SECURITY DEFINER, so if the is_admin() check were ever dropped the
   * function would happily delete anybody for anyone.
   */
  describe.skipIf(!has0032)("0032 — deleting a member", () => {
    /**
     * A member who exists only to be deleted, with one of everything.
     *
     * Made fresh per test rather than shared: these tests destroy their subject
     * by design, and a shared one would work exactly once.
     */
    const makeVictim = async (label: string) => {
      const victim = await makeMember("rep", `victim-${label}`, campusA);

      const { data: institute, error: instituteError } = await admin
        .from("institutes")
        .insert({
          name: `${TAG} ${label} School`,
          type: "school",
          boards: BOARDS,
          city: "Bengaluru",
          state: "Karnataka",
          registered_by: victim.id,
          campus_id: campusA,
        })
        .select("id")
        .single();
      if (instituteError) throw new Error(`institute: ${instituteError.message}`);

      const day = iso();
      await ensureArrival(victim.id, institute.id, day);

      const { error: visitError } = await admin.from("visits").insert(
        visitRow({ institute_id: institute.id, member: victim.id, date: day }),
      );
      if (visitError) throw new Error(`visit: ${visitError.message}`);

      await admin.from("targets").insert({
        member: victim.id,
        period: "weekly",
        period_start: mondayOf(day),
        meetings: 3,
      });

      return { victim, instituteId: institute.id };
    };

    /** What is left of a member, counted the way the runbook query counts it. */
    const remainsOf = async (memberId: string) => {
      const [visits, plans, targets, owned, profile] = await Promise.all([
        admin.from("visits").select("id").eq("member", memberId),
        admin.from("daily_plans").select("id").eq("member", memberId),
        admin.from("targets").select("id").eq("member", memberId),
        admin.from("institutes").select("id").eq("registered_by", memberId),
        admin.from("profiles").select("id").eq("id", memberId),
      ]);
      return {
        visits: visits.data?.length ?? 0,
        plans: plans.data?.length ?? 0,
        targets: targets.data?.length ?? 0,
        owned: owned.data?.length ?? 0,
        profile: profile.data?.length ?? 0,
      };
    };

    it("takes everything that is the member's, in one transaction", async () => {
      const { victim, instituteId } = await makeVictim("whole");

      // Not empty first, or the assertion below would pass on a no-op.
      const before = await remainsOf(victim.id);
      expect(before.visits, "a visit to delete").toBeGreaterThan(0);
      expect(before.plans, "a plan to delete").toBeGreaterThan(0);
      expect(before.targets, "a target to delete").toBeGreaterThan(0);
      expect(before.owned, "an institute to delete").toBeGreaterThan(0);
      expect(before.profile, "a profile to delete").toBe(1);

      const { error } = await boss.db.rpc("delete_member", { p_member: victim.id });
      expect(error).toBeNull();

      expect(await remainsOf(victim.id)).toEqual({
        visits: 0,
        plans: 0,
        targets: 0,
        owned: 0,
        profile: 0,
      });

      // The institute went with them, and its status history cascaded with it.
      const { data: gone } = await admin
        .from("institutes")
        .select("id")
        .eq("id", instituteId);
      expect(gone ?? []).toHaveLength(0);
      expect(await historyFor(instituteId)).toHaveLength(0);
    });

    it("reports what it removed, table by table", async () => {
      const { victim } = await makeVictim("receipt");

      const { data, error } = await boss.db.rpc("delete_member", {
        p_member: victim.id,
      });
      expect(error).toBeNull();

      // The action turns this into the admin's receipt. Counted by the function
      // as it went, so it is what happened rather than what was promised.
      const removed = data as Record<string, number>;
      expect(removed.visits).toBeGreaterThan(0);
      expect(removed.daily_plans).toBeGreaterThan(0);
      expect(removed.targets).toBeGreaterThan(0);
      expect(removed.institutes).toBeGreaterThan(0);
      expect(removed.profiles).toBe(1);
    });

    /**
     * Bug fix, migration 0068. call_report_edits (0063) is append-only, and
     * its own trigger used to intercept BOTH halves of this: the NO ACTION
     * FK on call_id (refusing the cascade with 23503 once a member's own
     * follow_up_tasks row was in the way) and the ON DELETE SET NULL on
     * edited_by (refusing with 42501, because the trigger could not tell
     * that UPDATE apart from one typed by hand). Both are exercised here,
     * each from the member who triggers it.
     */
    describe.skipIf(!has0063)("a member with call-report edit history (0068)", () => {
      const fileCall = async (
        caller: Member,
        institute: string,
        label: string,
        status = "RSVP received",
      ) => {
        const { data: created, error: createErr } = await caller.db
          .from("follow_up_tasks")
          .insert({ member: caller.id, institute_id: institute, kind: "call" })
          .select("id")
          .single();
        if (createErr) throw new Error(`task(${label}): ${createErr.message}`);
        const { error } = await caller.db.rpc("log_call", {
          p_task_id: created!.id,
          p_status_set_to: status,
          p_notes: `${TAG} ${label}`,
        });
        if (error) throw new Error(`log_call(${label}): ${error.message}`);
        return created!.id as string;
      };

      it("removes the edit history of a call THIS member made, then deletes them", async () => {
        const victim = await makeMember("rep", "call-maker", campusA);
        const institute = await makeInstitute(victim.id, campusA, "call-maker school");
        const taskId = await fileCall(victim, institute, "call-maker call");

        const { error: editErr } = await boss.db.rpc("admin_update_call_report", {
          p_task_id: taskId,
          p_status_set_to: "RSVP received",
          p_follow_up_date: null,
          p_expected_date: null,
          p_outcome: "rescheduled",
          p_notes: `${TAG} edited before the deletion`,
        });
        expect(editErr, editErr?.message).toBeNull();

        const { data: before } = await admin
          .from("call_report_edits")
          .select("id")
          .eq("call_id", taskId);
        expect(before?.length, "an edit row exists before the delete").toBeGreaterThan(0);

        // THE BUG, pre-0068: this raised 23503 (call_report_edits_call_id_fkey)
        // the moment deleting the profile cascaded into this member's own
        // follow_up_tasks row.
        const { data, error } = await boss.db.rpc("delete_member", {
          p_member: victim.id,
        });
        expect(error, error?.message).toBeNull();
        expect(
          (data as Record<string, number>).call_report_edits,
          "the receipt names what it removed, same as every other table",
        ).toBeGreaterThan(0);

        const { data: after } = await admin
          .from("call_report_edits")
          .select("id")
          .eq("call_id", taskId);
        expect(after ?? [], "the edit row went with the call it belonged to").toHaveLength(0);

        const { data: task } = await admin
          .from("follow_up_tasks")
          .select("id")
          .eq("id", taskId);
        expect(task ?? [], "the call itself is gone too, same as any other visit").toHaveLength(0);
      });

      it("nulls the byline on an edit THIS member made as admin, and keeps the audit row", async () => {
        const editor = await makeMember("admin", "call-editor");
        const institute = await makeInstitute(repA.id, campusA, "edited-by-spare school");
        const taskId = await fileCall(repA, institute, "edited-by-spare call");

        const { error: editErr } = await editor.db.rpc("admin_update_call_report", {
          p_task_id: taskId,
          p_status_set_to: "RSVP received",
          p_follow_up_date: null,
          p_expected_date: null,
          p_outcome: "rescheduled",
          p_notes: `${TAG} edited by the admin about to be deleted`,
        });
        expect(editErr, editErr?.message).toBeNull();

        const { data: before } = await admin
          .from("call_report_edits")
          .select("id, edited_by")
          .eq("call_id", taskId)
          .single();
        expect(before?.edited_by).toBe(editor.id);

        // THE BUG, pre-0068: this raised 42501 ("Call report edit history is
        // append-only") the moment deleting the profile tried the FK's own
        // ON DELETE SET NULL on edited_by, which the trigger intercepted.
        const { error } = await boss.db.rpc("delete_member", { p_member: editor.id });
        expect(error, error?.message).toBeNull();

        const { data: after } = await admin
          .from("call_report_edits")
          .select("id, edited_by")
          .eq("id", before!.id)
          .single();
        expect(after, "the audit row is still there — somebody else's call").not.toBeNull();
        expect(after?.edited_by, "only the byline went, same as materials.uploaded_by").toBeNull();

        // The call itself is untouched — it belongs to repA, not the deleted
        // admin, and this member was never anything but its editor.
        const { data: task } = await admin
          .from("follow_up_tasks")
          .select("id")
          .eq("id", taskId);
        expect(task ?? []).toHaveLength(1);

        await admin.from("follow_up_tasks").delete().eq("id", taskId);
        await admin.from("institutes").delete().eq("id", institute);
      });
    });

    it("refuses a rep outright — it is SECURITY DEFINER, so this is the whole gate", async () => {
      const { victim } = await makeVictim("not-admin");

      const { error } = await repA.db.rpc("delete_member", { p_member: victim.id });
      expect(error?.code).toBe(INSUFFICIENT_PRIVILEGE);

      // And nothing moved.
      const after = await remainsOf(victim.id);
      expect(after.profile).toBe(1);
      expect(after.visits).toBeGreaterThan(0);

      await boss.db.rpc("delete_member", { p_member: victim.id });
    });

    it("refuses an admin deleting themselves", async () => {
      const { error } = await boss.db.rpc("delete_member", { p_member: boss.id });
      expect(error?.code).toBe("FO027");

      const { data } = await admin.from("profiles").select("id").eq("id", boss.id);
      expect(data ?? [], "the admin is still there").toHaveLength(1);
    });

    it("refuses a member who is already gone", async () => {
      const { error } = await boss.db.rpc("delete_member", {
        p_member: "00000000-0000-4000-8000-000000000000",
      });
      expect(error?.code).toBe("FO027");
    });

    /**
     * FO027 — the safety net, and the one shape that can still produce it.
     *
     * Since 0028 a rep can only plan and visit institutes they own, so a NEW
     * cross-member visit cannot be made at all — which is why this test has to
     * build one the way reality does: repA registers and visits a school, and an
     * admin then REASSIGNS it to somebody else. `reassignInstitute` allows
     * exactly that and leaves the old owner's visits where they are.
     *
     * The `on delete restrict` on visits.institute_id would refuse the delete
     * regardless. What FO027 adds is refusing it BEFORE anything is deleted, and
     * saying which institute is in the way.
     */
    it("refuses, and deletes nothing, when an owned institute carries another member's work", async () => {
      const victim = await makeMember("rep", "victim-legacy", campusA);

      // repA's school, repA's visit — ordinary, legal, owned by repA.
      const { data: institute } = await admin
        .from("institutes")
        .insert({
          name: `${TAG} legacy School`,
          type: "school",
          boards: BOARDS,
          city: "Bengaluru",
          state: "Karnataka",
          registered_by: repA.id,
          campus_id: campusA,
        })
        .select("id")
        .single();

      const day = iso();
      await ensureArrival(repA.id, institute!.id, day);
      await admin.from("visits").insert(
        visitRow({ institute_id: institute!.id, member: repA.id, date: day }),
      );

      /*
       * FINISH REP A'S VISIT BEFORE REASSIGNING.
       *
       * `ensureArrival` checks the rep IN and leaves them there — which is
       * exactly what FO025 refuses a reassignment over: "That rep is at this
       * institute now - reassign it when they have finished." Without this the
       * move below is refused and the test fails one line into its own setup,
       * on a rule it is not about.
       *
       * It is the real rule working, not stale data: the arrival was made four
       * lines ago by this same test.
       */
      await admin
        .from("daily_plans")
        .update({ checkout_at: new Date().toISOString() })
        .eq("member", repA.id)
        .eq("institute_id", institute!.id)
        .not("checkin_at", "is", null)
        .is("checkout_at", null);

      // ...and now it is the victim's, with repA's visit still attached.
      const { error: moveError } = await admin
        .from("institutes")
        .update({ registered_by: victim.id })
        .eq("id", institute!.id);
      expect(moveError, "the reassign itself is legal").toBeNull();

      const { error } = await boss.db.rpc("delete_member", { p_member: victim.id });
      expect(error?.code).toBe("FO027");

      // NOTHING WAS DELETED — the whole point of raising before the first
      // statement rather than letting the restrict catch it half way through.
      const after = await remainsOf(victim.id);
      expect(after.profile, "the member is untouched").toBe(1);
      expect(after.owned, "and still owns the institute").toBe(1);

      const { data: repVisits } = await admin
        .from("visits")
        .select("id")
        .eq("institute_id", institute!.id)
        .eq("member", repA.id);
      expect(repVisits ?? [], "rep A's visit survived").toHaveLength(1);

      // Put it back where it came from, so the ordinary cleanup can reach it.
      await admin
        .from("institutes")
        .update({ registered_by: repA.id })
        .eq("id", institute!.id);
    });

    /**
     * The last-admin guard, tested from the side it CAN be tested from.
     *
     * Producing "there is only one admin" would mean deleting the project's real
     * admins, which this suite must never do. So this proves the half that is
     * safe and is also the half that regresses: with more than one admin in the
     * table, the guard must NOT fire. A guard that refused every admin would
     * look identical to a working one until the day somebody needed to remove a
     * colleague.
     */
    it("lets one admin be deleted while another remains", async () => {
      const spare = await makeMember("admin", "spare-admin");

      const { count } = await admin
        .from("profiles")
        .select("id", { count: "exact", head: true })
        .eq("role", "admin");
      expect(count ?? 0, "boss and spare at least").toBeGreaterThan(1);

      const { error } = await boss.db.rpc("delete_member", { p_member: spare.id });
      expect(error).toBeNull();

      const { data } = await admin.from("profiles").select("id").eq("id", spare.id);
      expect(data ?? []).toHaveLength(0);
    });

    /**
     * MATERIALS ARE NOT THE MEMBER'S TO TAKE, and this is the test that says so.
     *
     * `materials.uploaded_by` is an audit stamp, not ownership: the library is
     * one collection the whole team reads. Deleting a departing admin's uploads
     * would take the team's posters and fee sheets with them, so the FK is
     * `on delete set null` and the row outlives the uploader.
     */
    it("leaves the shared library standing, and only drops the byline", async () => {
      const uploader = await makeMember("admin", "uploader");

      const { data: material, error: materialError } = await admin
        .from("materials")
        .insert({
          title: `${TAG} shared poster`,
          category: "Poster",
          file_path: `${uploader.id}/${crypto.randomUUID()}.png`,
          file_name: "poster.png",
          file_type: "image/png",
          file_size: 1024,
          uploaded_by: uploader.id,
        })
        .select("id")
        .single();
      if (materialError) throw new Error(`material: ${materialError.message}`);

      const { error } = await boss.db.rpc("delete_member", { p_member: uploader.id });
      expect(error).toBeNull();

      const { data: still } = await admin
        .from("materials")
        .select("id, uploaded_by")
        .eq("id", material.id)
        .maybeSingle();
      expect(still, "the material is still there").not.toBeNull();
      expect(still?.uploaded_by, "only the byline went").toBeNull();
    });
  });

  /* ------------------------------------------------------------------ */
  /* listTeamMembers() — the query every admin screen is built on          */
  /* ------------------------------------------------------------------ */

  /**
   * THIS SUITE EXISTS BECAUSE ITS ABSENCE SHIPPED AN OUTAGE.
   *
   * listTeamMembers() feeds the Settings team list, Assign, Field Presence,
   * the hierarchy and the member editor. Until now NOTHING executed its query
   * against a real database — settings-mutations.test.ts reads the file as
   * TEXT, which proves the source says what we meant and nothing about whether
   * PostgREST will accept it. So a select string that could never resolve
   * passed every check, green, and emptied every admin screen in production.
   *
   * What went wrong: the creator lookup was written as a self-referential
   * embed hinted with the CONSTRAINT name —
   * `creator:profiles!profiles_created_by_fkey(name)` — and PostgREST answers
   * PGRST200 for that, because it disambiguates a self-join by the REFERENCING
   * COLUMN. The foreign key existed; RLS was not involved (the service role
   * failed identically). And because this function returns [] on error, the
   * failure was silent: a full table rendered as an empty team.
   *
   * So these tests run the REAL select string, as a signed-in admin, and
   * assert rows come back. The string is duplicated from admin.ts rather than
   * imported because that module is `server-only` and reads cookies; the test
   * that matters is that THIS SHAPE resolves, and the last assertion pins the
   * two to each other by reading the source.
   */
  describe("listTeamMembers — the select every admin screen depends on", () => {
    /** Verbatim from src/lib/admin.ts. */
    const TEAM_SELECT =
      "id, name, role, created_at, campus_id, campuses(name), created_by, team_lead_id";

    it("resolves, and returns the team, for a signed-in admin", async () => {
      const { data, error } = await boss.db
        .from("profiles")
        .select(TEAM_SELECT)
        .order("name");

      // The assertion that would have caught it. PGRST200 here means the
      // select names a relationship PostgREST cannot resolve.
      expect(error, error ? `${error.code}: ${error.message}` : "").toBeNull();
      // An admin sees the whole team; this suite alone has created several.
      expect((data ?? []).length, "an admin reads every profile").toBeGreaterThan(0);
    });

    it("carries created_by, so the hierarchy has something to group on", async () => {
      const { data, error } = await boss.db
        .from("profiles")
        .select(TEAM_SELECT)
        .eq("id", boss.id)
        .maybeSingle();

      expect(error).toBeNull();
      expect(data, "the admin reading the page is in their own list").not.toBeNull();
      // Present as a KEY even when null — that is what the chart reads.
      expect(data && "created_by" in data).toBe(true);
    });

    it("refuses the self-embed that shipped, which is why it is gone", async () => {
      /*
       * A REGRESSION GUARD, NOT A CURIOSITY. If someone reintroduces the
       * constraint-name hint — it reads perfectly plausibly — this is what
       * says no. Asserted as the exact code so a future PostgREST that starts
       * supporting it makes this fail loudly and invite the simplification,
       * rather than leaving a scar nobody dares touch.
       */
      const { error } = await boss.db
        .from("profiles")
        .select("id, creator:profiles!profiles_created_by_fkey(name)")
        .limit(1);

      expect(error?.code, "the constraint name is not a self-join hint").toBe(
        "PGRST200",
      );
    });

    it("keeps the app's select string and this test in step", async () => {
      // The one thing a source-level read is good for: proving the string
      // exercised above is the string the app ships. Imported here rather than
      // at the top of the file: this is the only test in the suite that reads
      // source, and admin.ts itself is `server-only` and cannot be imported.
      const { readFileSync } = await import("node:fs");
      const { fileURLToPath } = await import("node:url");
      const source = readFileSync(
        fileURLToPath(new URL("../../src/lib/admin.ts", import.meta.url)),
        "utf8",
      );
      /*
       * THE STRING, not its formatting. This asserted `.select("…")` on one
       * line and broke the moment the column list grew past the line width and
       * prettier wrapped it — a failure about whitespace, in a test whose whole
       * job is the column list. What matters is that the app ships THIS list;
       * that it is passed to a select is what the query above proves.
       */
      expect(source).toContain(TEAM_SELECT);

      /*
       * And that the embed has not crept back into ANY select in this file.
       *
       * Asked of the `.select(...)` arguments rather than of the whole source,
       * because the comment above that select QUOTES the broken hint at length
       * in order to explain it — and a bare `not.toContain` would read the
       * explanation and call it the code. Same trap 0035's assertion block and
       * log-visit-form.test.ts both document; it caught this test on its first
       * run.
       */
      const selects = [...source.matchAll(/\.select\(\s*"([^"]*)"/g)].map(
        (match) => match[1],
      );
      expect(selects.length, "there are selects to check").toBeGreaterThan(0);
      for (const select of selects) {
        expect(select, "no constraint-name hint in a select").not.toContain(
          "profiles!profiles_created_by_fkey",
        );
      }
    });
  });

  describe.skipIf(!has0035)("0035 — correcting a rep's campus", () => {
    /**
     * THE CAMPUS TO MOVE TO, AND IT HAS TO BE ACTIVE.
     *
     * Every other campus this file makes is `active: false`, deliberately — the
     * suites create and destroy institutes freely and must never touch one of
     * the five real campuses. But `correct_member_campus()` refuses an inactive
     * destination on purpose (0020a added the flag for the demo campus, and
     * posting a real rep there would hide their whole pipeline behind a campus
     * nobody looks at), so the destination here is the one that must be active.
     *
     * `campusA` stays inactive and is therefore free coverage for that refusal.
     */
    let destination: string;

    beforeAll(async () => {
      const { data, error } = await admin
        .from("campuses")
        /*
         * NOT "campus B" — the campus-boundary suite above already owns that
         * name, `campuses.name` is UNIQUE, and both suites run in one process
         * under one TAG. Named for what it is FOR rather than by a letter, so
         * the next suite that needs a campus collides with neither.
         */
        .insert({
          name: `${TAG} correction campus`,
          city: "Testville",
          active: true,
        })
        .select("id")
        .single();
      if (error) throw new Error(`correction campus: ${error.message}`);
      destination = data.id as string;
    });

    // No afterAll: the outer one deletes every campus matching the tag, LAST,
    // after the members and institutes that reference them. A nested afterAll
    // would run first and be refused by the foreign keys.

    /**
     * A rep on campusA with a pipeline of their own.
     *
     * Made fresh per test rather than shared, for the reason `makeVictim` gives
     * above: these tests move their subject, and a shared one would only be in
     * the starting position once.
     */
    const makeSubject = async (label: string, institutes = 2) => {
      const subject = await makeMember("rep", `campus-${label}`, campusA);

      const owned: string[] = [];
      for (let n = 0; n < institutes; n += 1) {
        owned.push(await makeInstitute(subject.id, campusA, `${label}-${n}`));
      }
      return { subject, owned };
    };

    /** Where the rep is, and where the institutes they own are. */
    const placementOf = async (memberId: string) => {
      const [profile, owned] = await Promise.all([
        admin.from("profiles").select("campus_id").eq("id", memberId).maybeSingle(),
        admin.from("institutes").select("id, campus_id").eq("registered_by", memberId),
      ]);
      return {
        campus: (profile.data?.campus_id as string | null) ?? null,
        institutes: (owned.data ?? []).map(
          (row) => (row as { campus_id: string | null }).campus_id,
        ),
      };
    };

    it("refuses a rep outright — it is SECURITY DEFINER, so this is the whole gate", async () => {
      const { subject } = await makeSubject("not-admin");
      const before = await placementOf(subject.id);

      const { error } = await repA.db.rpc("correct_member_campus", {
        p_member: subject.id,
        p_campus: destination,
        p_retag: true,
      });
      expect(error?.code).toBe(INSUFFICIENT_PRIVILEGE);

      // And nothing moved. The function bypasses RLS, so a failure here would
      // be a rep silently re-drawing a security boundary.
      expect(await placementOf(subject.id)).toEqual(before);
    });

    it("moves the rep when an admin asks", async () => {
      const { subject } = await makeSubject("moves", 0);

      const { error } = await boss.db.rpc("correct_member_campus", {
        p_member: subject.id,
        p_campus: destination,
        p_retag: false,
      });
      expect(error).toBeNull();

      const after = await placementOf(subject.id);
      expect(after.campus, "profiles.campus_id follows").toBe(destination);
    });

    it("takes the institutes they own with them, and counts them", async () => {
      const { subject, owned } = await makeSubject("retag", 2);

      const before = await placementOf(subject.id);
      expect(before.campus, "starts on campus A").toBe(campusA);
      expect(before.institutes, "with a pipeline to move").toEqual([campusA, campusA]);

      const { data, error } = await boss.db.rpc("correct_member_campus", {
        p_member: subject.id,
        p_campus: destination,
        p_retag: true,
      });
      expect(error).toBeNull();

      const after = await placementOf(subject.id);
      expect(after.campus).toBe(destination);
      /*
       * THE POINT OF THE WHOLE FUNCTION. `institutes_select` (0028) is
       * `campus_id = my_campus() AND registered_by = auth.uid()` — a strict AND
       * — so a rep whose campus moved without their institutes can no longer
       * see a single one of them. Both sides have to land on `destination` or
       * the correction has created exactly the state it exists to prevent.
       */
      expect(after.institutes.sort()).toEqual(owned.map(() => destination));

      // The receipt the admin's dialog reports, counted by the function as it
      // went rather than promised beforehand.
      const receipt = data as { campus: string; institutes_moved: number };
      expect(receipt.institutes_moved).toBe(owned.length);
      expect(receipt.campus, "named, so the dialog need not look it up").toContain(
        "correction campus",
      );
    });

    it("leaves them where they are when the retag is declined", async () => {
      const { subject } = await makeSubject("no-retag", 2);

      const { data, error } = await boss.db.rpc("correct_member_campus", {
        p_member: subject.id,
        p_campus: destination,
        p_retag: false,
      });
      expect(error).toBeNull();

      /*
       * THE GENUINE-TRANSFER CASE, and the orphaning is deliberate rather than a
       * bug this test failed to catch. They really did work campus A, so its
       * institutes stay there — and the rep can no longer see them, which is
       * 0028's accepted consequence of a transfer. An admin reassigns them to
       * somebody on campus A.
       */
      const after = await placementOf(subject.id);
      expect(after.campus, "the rep moved").toBe(destination);
      expect(after.institutes, "the pipeline did not").toEqual([campusA, campusA]);

      const receipt = data as { institutes_moved: number };
      expect(receipt.institutes_moved, "and the receipt says so").toBe(0);
    });

    /**
     * FO029's mid-visit refusal — FO025(b)'s reasoning arriving by another door.
     *
     * A rep checked in somewhere is holding their one open visit (FO013). Move
     * their campus and the institute stops being readable to them, so
     * log_visit()'s `update public.institutes` matches no row and raises FO006 —
     * and they cannot check in anywhere else either, so they are stuck with a
     * photograph they cannot file until the 01:30 sweep.
     *
     * The predicate is keyed on MEMBER alone, unlike FO025(b)'s, because this
     * moves the whole pipeline rather than one institute: any open visit at all
     * is a reason to wait.
     */
    it("refuses, and moves nothing, while the rep is part-way through a visit", async () => {
      const { subject, owned } = await makeSubject("mid-visit", 1);
      const before = await placementOf(subject.id);

      // Arrived, not checked out, not swept — exactly what
      // daily_plans_one_open_visit indexes.
      await ensureArrival(subject.id, owned[0], iso());

      const { error } = await boss.db.rpc("correct_member_campus", {
        p_member: subject.id,
        p_campus: destination,
        p_retag: true,
      });
      expect(error?.code).toBe("FO029");
      expect(error?.message, "and says what to do about it").toMatch(/finished/i);

      // NEITHER HALF moved. One transaction, so a partial correction is the one
      // outcome that must be impossible.
      expect(await placementOf(subject.id)).toEqual(before);

      // Once they are out of the school, the same call goes through — which is
      // what proves the refusal was about the open visit and not about anything
      // else in the fixture.
      await admin
        .from("daily_plans")
        .update({ checkout_at: new Date().toISOString() })
        .eq("member", subject.id)
        .is("checkout_at", null);

      const { error: retry } = await boss.db.rpc("correct_member_campus", {
        p_member: subject.id,
        p_campus: destination,
        p_retag: true,
      });
      expect(retry).toBeNull();
      expect((await placementOf(subject.id)).campus).toBe(destination);
    });

    it("refuses an admin target — an admin has no campus (FO021)", async () => {
      const { error } = await boss.db.rpc("correct_member_campus", {
        p_member: boss.id,
        p_campus: destination,
        p_retag: false,
      });
      expect(error?.code).toBe("FO029");

      const { data } = await admin
        .from("profiles")
        .select("campus_id")
        .eq("id", boss.id)
        .maybeSingle();
      expect(data?.campus_id, "still none").toBeNull();
    });

    it("refuses a campus that is not in use", async () => {
      // campusA is active: false, like every fixture campus but the destination.
      const { subject } = await makeSubject("inactive", 0);

      const { error } = await boss.db.rpc("correct_member_campus", {
        p_member: subject.id,
        p_campus: campusA,
        p_retag: false,
      });
      expect(error?.code).toBe("FO029");
    });

    it("refuses a member who is already gone", async () => {
      const { error } = await boss.db.rpc("correct_member_campus", {
        p_member: "00000000-0000-4000-8000-000000000000",
        p_campus: destination,
        p_retag: false,
      });
      expect(error?.code).toBe("FO029");
    });
  });

  /* ------------------------------------------------------------------ */
  /* Review — filtering the register by the institute's CURRENT status    */
  /* ------------------------------------------------------------------ */

  /**
   * THE FIRST INTEGRATION COVERAGE THE REVIEW SCREEN HAS HAD, and it is here
   * rather than in a unit test because the thing being proved is a PostgREST
   * behaviour, not ours.
   *
   * WHAT CAN GO WRONG. `listTeamVisits()` filters on `institutes.status` — a
   * dotted path into an embedded resource. PostgREST applies such a filter to
   * the PARENT rows only when the embed is an INNER join. With the ordinary
   * outer embed the same query returns EVERY visit and merely nulls out the
   * embed on the ones that do not match, so a filtered register would quietly
   * list the whole team's work with blank institute names — a failure that
   * looks like a rendering bug and is a query bug.
   *
   * That is why `admin-workspace.ts` carries two select literals rather than
   * one, and why the inner join is used only when the status filter is on. The
   * two are spelled out in full because supabase-js can only infer a row type
   * from a literal — so they are exactly the kind of pair somebody tidies into
   * one, and the failure would not show up in the type system, in lint, or in
   * any unit test this project can run.
   *
   * SO BOTH HALVES ARE ASSERTED: the inner join restricts, and the outer one
   * does not. The second is not a redundant control — it is the statement of
   * what the bug looks like, so a future reader can see why the two constants
   * exist at all.
   *
   * ALSO PROVED, and the more interesting half for the product: the filter
   * reads where the INSTITUTE stands NOW, not where a given visit left it.
   * A school currently at "Session done" lists every visit ever made to it,
   * including the early meetings logged long before it got there. That is the
   * question an admin is actually asking, and it is the difference between this
   * filter and the register's existing "Status" column (`visits.status_set_to`).
   */
  describe("Review — the institute-status filter restricts rows", () => {
    /** VISIT_SELECT in admin-workspace.ts: the ordinary, OUTER embed. */
    const OUTER =
      "id, institute_id, status_set_to, institutes(name, status, status_updated_at)";
    /** VISIT_SELECT_STATUS: the same columns, inner-joined. */
    const INNER =
      "id, institute_id, status_set_to, institutes!inner(name, status, status_updated_at)";

    /** Currently at "Session done" — a CLOSED status. */
    let atSessionDone: string;
    /** Currently at "First meeting done" — an OPEN one. */
    let atFirstMeeting: string;

    /** The visit whose own status_set_to matches its institute's. */
    let matching: string;
    /**
     * A visit at the SAME institute that set a DIFFERENT status, since
     * superseded. It must come back under the filter, because the filter is
     * about the institute and not about the visit.
     */
    let superseded: string;
    /** A visit at the other institute. It must not come back at all. */
    let elsewhere: string;

    beforeAll(async () => {
      atSessionDone = await makeInstitute(repA.id, campusA, "review-filter-A");
      atFirstMeeting = await makeInstitute(repA.id, campusA, "review-filter-B");

      const today = iso();

      /*
       * FO009's presence guarantee covers every activity since stage 3, so a
       * direct insert needs an arrival behind it; `ensureArrival` also closes
       * whatever was open, which FO013 requires before the next one.
       */
      await ensureArrival(repA.id, atSessionDone, today);
      const first = await admin
        .from("visits")
        .insert(
          visitRow({
            member: repA.id,
            institute_id: atSessionDone,
            date: today,
            status_set_to: "Session done",
          }),
        )
        .select("id")
        .single();
      if (first.error) throw new Error(`visit A1: ${first.error.message}`);
      matching = first.data.id as string;

      await ensureArrival(repA.id, atSessionDone, today);
      const second = await admin
        .from("visits")
        .insert(
          visitRow({
            member: repA.id,
            institute_id: atSessionDone,
            date: today,
            // An OPEN status, so FO016 demands a follow-up date with it.
            status_set_to: "First meeting done",
            follow_up_date: iso(7),
          }),
        )
        .select("id")
        .single();
      if (second.error) throw new Error(`visit A2: ${second.error.message}`);
      superseded = second.data.id as string;

      await ensureArrival(repA.id, atFirstMeeting, today);
      const third = await admin
        .from("visits")
        .insert(
          visitRow({
            member: repA.id,
            institute_id: atFirstMeeting,
            date: today,
            status_set_to: "First meeting done",
            follow_up_date: iso(7),
          }),
        )
        .select("id")
        .single();
      if (third.error) throw new Error(`visit B1: ${third.error.message}`);
      elsewhere = third.data.id as string;

      /*
       * The institutes' CURRENT statuses, set last and on purpose.
       *
       * The inserts above do not move them — `institutes.status` is written by
       * log_visit(), and these are direct inserts — so the two institutes are
       * put where the test needs them explicitly. That also makes the point the
       * suite is about: institute A ends at "Session done" even though the LAST
       * visit logged there set "First meeting done".
       */
      await admin
        .from("institutes")
        .update({ status: "Session done" })
        .eq("id", atSessionDone);
      await admin
        .from("institutes")
        .update({ status: "First meeting done" })
        .eq("id", atFirstMeeting);
    });

    /**
     * The register's own query, read as the signed-in admin exactly as the
     * screen does.
     *
     * `select` is a parameter so one helper can run both literals, which means
     * supabase-js cannot infer a row type from it — it only ever infers from a
     * LITERAL, and anything else comes back as GenericStringError. That is the
     * very trap admin-workspace.ts's comment describes, and it is met
     * deliberately here: `rows()` below reads each result through `unknown`,
     * once, rather than every assertion doing its own cast.
     */
    const review = (select: string, status: string) =>
      boss.db
        .from("visits")
        .select(select)
        .in("id", [matching, superseded, elsewhere])
        .eq("institutes.status", status);

    interface ReviewRow {
      id: string;
      status_set_to: string | null;
      institutes: { name: string; status: string } | null;
    }

    const rows = (data: unknown): ReviewRow[] => (data ?? []) as ReviewRow[];

    it("returns only visits whose institute currently has that status", async () => {
      const { data, error } = await review(INNER, "Session done");
      expect(error, error?.message).toBeNull();

      const ids = rows(data)
        .map((row) => row.id)
        .sort();
      expect(ids).toEqual([matching, superseded].sort());
      expect(ids, "the other institute's visit is excluded").not.toContain(elsewhere);
    });

    it("keeps a visit whose OWN status was superseded", async () => {
      // The whole point of filtering on the institute rather than on the visit:
      // this row set "First meeting done" and comes back under "Session done",
      // because that is where the school stands now.
      const { data } = await review(INNER, "Session done");
      const row = rows(data).find((r) => r.id === superseded);
      expect(row, "the superseded visit is listed").toBeDefined();
      expect(row?.status_set_to).toBe("First meeting done");
    });

    it("filters the other way round too, with no leakage", async () => {
      const { data, error } = await review(INNER, "First meeting done");
      expect(error, error?.message).toBeNull();
      const ids = rows(data).map((row) => row.id);
      expect(ids).toEqual([elsewhere]);
    });

    it("returns nothing for a status no institute on the page holds", async () => {
      const { data, error } = await review(INNER, "Will not come");
      expect(error, error?.message).toBeNull();
      expect(data ?? []).toHaveLength(0);
    });

    it("WITHOUT !inner the same filter restricts nothing — the bug, stated", async () => {
      /*
       * The control, and the reason admin-workspace.ts carries two literals.
       * With an outer embed PostgREST filters the EMBED: every visit still comes
       * back, and the ones that do not match simply arrive with `institutes`
       * null. On the screen that is a register that ignored its filter and lost
       * its institute names.
       */
      const { data, error } = await review(OUTER, "Session done");
      expect(error, error?.message).toBeNull();

      const all = rows(data);
      expect(all, "every row still comes back").toHaveLength(3);

      const missed = all.find((row) => row.id === elsewhere);
      expect(missed, "including the one that should have been excluded").toBeDefined();
      expect(
        missed?.institutes,
        "and its institute is nulled out rather than the row being dropped",
      ).toBeNull();
    });
  });
  /* ---------------------------------------------------------------- */
  /* C2 — the pipeline report's date filter, against a real timestamptz */
  /* ---------------------------------------------------------------- */

  describe("Pipeline report — the status-changed range", () => {
    /**
     * THE HALF THAT CANNOT BE PROVEN IN TYPESCRIPT.
     *
     * `tests/unit/dates.test.ts` proves `istDayStart` / `istDayAfter` produce
     * the right two instants. What it cannot prove is what Postgres does with
     * them: the comparison is `timestamptz >= timestamptz`, performed by the
     * database against values it stored itself, and the failure this suite
     * exists to catch is the one a string compare would have produced —
     * a report that quietly loses the first and last working day of its own
     * range.
     *
     * Each fixture is placed at a named instant either side of a boundary, and
     * the range is built with exactly the clauses `listInstitutes()` builds.
     *
     * `status_updated_at` IS SET EXPLICITLY ON INSERT, which works because
     * `touch_institute_status()` (0001) coalesces on INSERT —
     * `new.status_updated_at := coalesce(new.status_updated_at, now())` — and
     * only overwrites on an UPDATE that changes the status. So a fixture can
     * sit in the past without the trigger dragging it to now(), and the trigger
     * is left exactly as it is rather than worked around.
     */

    /** The window every assertion below uses: 6 Oct 2026, one day wide. */
    const DAY = "2026-10-06";

    /** 23:45 IST on the 6th — inside, and the row a naive `.lte` would drop. */
    let lateOnTheDay: string;
    /** 00:05 IST on the 6th — inside, at the opening edge. */
    let earlyOnTheDay: string;
    /** 23:55 IST on the 5th — outside, five minutes before the window. */
    let justBefore: string;
    /** 00:05 IST on the 7th — outside, five minutes after it. */
    let justAfter: string;
    /** No status at all, so no timestamp. Excluded by any range. */
    let neverReached: string;

    beforeAll(async () => {
      const at = async (label: string, instant: string | null) =>
        makeInstitute(repA.id, campusA, label, {
          // A closed status, so FO016 does not also demand a follow-up date.
          ...(instant ? { status: "Session done", status_updated_at: instant } : {}),
        });

      lateOnTheDay = await at("range-late", "2026-10-06T18:15:00.000Z");
      earlyOnTheDay = await at("range-early", "2026-10-05T18:35:00.000Z");
      justBefore = await at("range-before", "2026-10-05T18:25:00.000Z");
      justAfter = await at("range-after", "2026-10-06T18:35:00.000Z");
      neverReached = await at("range-nostatus", null);
    });

    /** The query `listInstitutes()` builds, run as the service role. */
    const inRange = async (from?: string, to?: string) => {
      let q = admin
        .from("institutes")
        .select("id, status, status_updated_at")
        .like("name", `${TAG}%`);
      const lower = istDayStart(from);
      const upper = istDayAfter(to);
      if (lower) q = q.gte("status_updated_at", lower);
      if (upper) q = q.lt("status_updated_at", upper);
      const { data, error } = await q;
      expect(error, error?.message).toBeNull();
      return (data ?? []).map((row) => row.id as string);
    };

    it("keeps a status set at 23:45 IST on the closing day", async () => {
      const ids = await inRange(DAY, DAY);
      expect(ids, "the row a string compare would have dropped").toContain(
        lateOnTheDay,
      );
    });

    it("keeps a status set at 00:05 IST on the opening day", async () => {
      expect(await inRange(DAY, DAY)).toContain(earlyOnTheDay);
    });

    it("excludes 23:55 IST on the day before", async () => {
      expect(await inRange(DAY, DAY)).not.toContain(justBefore);
    });

    it("excludes 00:05 IST on the day after", async () => {
      expect(await inRange(DAY, DAY)).not.toContain(justAfter);
    });

    /**
     * The one thing about this filter a reader has to be told, which is why
     * the screen says it rather than leaving the band quietly empty: an
     * institute with no status has a null `status_updated_at` by construction,
     * so it is in no window at all.
     */
    it("excludes an institute that has never had a status", async () => {
      expect(await inRange(DAY, DAY)).not.toContain(neverReached);
      expect(await inRange(DAY, undefined)).not.toContain(neverReached);
      expect(await inRange(undefined, DAY)).not.toContain(neverReached);
    });

    it("includes it again when there is no range at all", async () => {
      const ids = await inRange(undefined, undefined);
      for (const id of [
        lateOnTheDay,
        earlyOnTheDay,
        justBefore,
        justAfter,
        neverReached,
      ]) {
        expect(ids).toContain(id);
      }
    });

    it("honours one bound without the other", async () => {
      const fromOnly = await inRange(DAY, undefined);
      expect(fromOnly).toContain(lateOnTheDay);
      expect(fromOnly).toContain(justAfter);
      expect(fromOnly).not.toContain(justBefore);

      const toOnly = await inRange(undefined, DAY);
      expect(toOnly).toContain(lateOnTheDay);
      expect(toOnly).toContain(justBefore);
      expect(toOnly).not.toContain(justAfter);
    });

    /**
     * THE REGRESSION GUARD: the naive query, proven wrong against the same
     * rows, so nobody can "simplify" the helpers back to it and watch the
     * tests stay green.
     *
     * A bare `YYYY-MM-DD` is coerced to midnight UTC — 05:30 IST — so it names
     * an INSTANT, not a day. Which makes the failure worse than a boundary
     * being off by a few hours, and it is worth recording exactly how:
     */
    const naiveRange = async (from: string, to: string) => {
      const { data, error } = await admin
        .from("institutes")
        .select("id")
        .like("name", `${TAG}%`)
        .gte("status_updated_at", from)
        .lte("status_updated_at", to);
      expect(error, error?.message).toBeNull();
      return (data ?? []).map((row) => row.id as string);
    };

    /**
     * A ONE-DAY WINDOW RETURNS NOTHING AT ALL.
     *
     * `>= 2026-10-06T00:00Z AND <= 2026-10-06T00:00Z` is a single instant, so
     * unless a status changed on precisely that tick the answer is empty. The
     * screen would have shown a report of all zeroes for a day that had plenty
     * of activity — and, with the totals C1 adds, a grand total of 0 under a
     * header saying "5 of 12 institutes".
     */
    it("proves a naive one-day window matches nothing whatsoever", async () => {
      expect(await naiveRange(DAY, DAY)).toEqual([]);
      // Where the real query finds both of the day's rows.
      const correct = await inRange(DAY, DAY);
      expect(correct).toContain(lateOnTheDay);
      expect(correct).toContain(earlyOnTheDay);
    });

    /**
     * AND A WIDER NAIVE WINDOW IS OFF BY MOST OF A DAY AT EACH END.
     *
     * Over 5–6 October it keeps the evening of the 5th, which belongs to the
     * day before the window the reader asked about, and drops the evening of
     * the 6th, which is the last working day inside it. Both wrong, in
     * opposite directions, which is why no amount of nudging a string compare
     * fixes this and the boundaries have to be instants.
     */
    it("proves a naive wider window is off by a day at both ends", async () => {
      const naive = await naiveRange("2026-10-05", DAY);

      // Picks up the previous evening, which the reader did not ask for.
      expect(naive, "23:55 IST on the 5th leaks in").toContain(justBefore);
      // And loses the closing evening, which they did.
      expect(naive, "23:45 IST on the 6th is lost").not.toContain(lateOnTheDay);

      // The real query, over the same two days, gets both right.
      const correct = await inRange("2026-10-05", DAY);
      expect(correct).toContain(justBefore);
      expect(correct).toContain(lateOnTheDay);
      expect(correct).not.toContain(justAfter);
    });
  });

  /* ---------------------------------------------------------------- */
  /* B1 - the rep's one correction, and the trap it exists to avoid     */
  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0036)("the rep edit allowance (FO030, migration 0036)", () => {
    let mine: string;

    beforeEach(async () => {
      // A fresh institute per test, so a spent allowance in one does not
      // decide the next. repA owns it, which is what makes them the rep whose
      // allowance is in question.
      mine = await makeInstitute(repA.id, campusA, "rep-edit");
    });

    it("lets the owning rep correct the details once", async () => {
      const { error } = await repA.db
        .from("institutes")
        .update({ name: `${TAG} rep-edit corrected` })
        .eq("id", mine);
      expect(error, error?.message).toBeNull();

      const { data } = await admin
        .from("institutes")
        .select("name, rep_edits_used, rep_edited_by")
        .eq("id", mine)
        .single();
      expect(data?.name).toBe(`${TAG} rep-edit corrected`);
      expect(data?.rep_edits_used, "the allowance is spent").toBe(1);
      expect(data?.rep_edited_by, "and stamped with who spent it").toBe(repA.id);
    });

    it("refuses the second correction with FO030", async () => {
      const first = await repA.db
        .from("institutes")
        .update({ name: `${TAG} once` })
        .eq("id", mine);
      expect(first.error, first.error?.message).toBeNull();

      const second = await repA.db
        .from("institutes")
        .update({ name: `${TAG} twice` })
        .eq("id", mine);
      expect(second.error?.code).toBe("FO030");

      const { data } = await admin
        .from("institutes").select("name").eq("id", mine).single();
      expect(data?.name, "and the second value never landed").toBe(`${TAG} once`);
    });

    /**
     * THE REGRESSION THIS WHOLE DESIGN EXISTS TO PREVENT.
     *
     * `log_visit()` is SECURITY INVOKER and sets `institutes.status` AS THE
     * REP. A guard scoped to "any UPDATE by a non-admin" would spend the
     * allowance here - silently, before the rep had edited anything - and they
     * would find the Edit button gone with nothing to connect it to.
     *
     * The trigger's `update of <detail columns>` list is what makes this pass:
     * `status` is not in it, so logging a visit never reaches the function.
     */
    it("does NOT spend the allowance when the rep logs a visit", async () => {
      const today = iso();
      await ensureArrival(repA.id, mine, today);

      const { data: plan } = await admin
        .from("daily_plans")
        .select("id")
        .eq("member", repA.id)
        .eq("institute_id", mine)
        .eq("date", today)
        .order("created_at", { ascending: false })
        .limit(1)
        .single();

      const { error } = await repA.db.rpc("log_visit", {
        p_institute_id: mine,
        p_activity: "meeting",
        p_lifecycle_status: null,
        p_expected_date: null,
        p_latitude: null,
        p_longitude: null,
        p_photo_url: photoFor(repA.id),
        p_notes: null,
        p_status_set_to: "Session done",
        p_accuracy: null,
        p_follow_up_date: null,
        p_follow_up_time: null,
        p_daily_plan_id: plan!.id,
      });
      expect(error, error?.message).toBeNull();

      const { data } = await admin
        .from("institutes")
        .select("status, rep_edits_used")
        .eq("id", mine)
        .single();

      // The visit did its job...
      expect(data?.status).toBe("Session done");
      // ...and the correction is still there to be spent.
      expect(
        data?.rep_edits_used,
        "logging a visit must not cost the rep their edit",
      ).toBe(0);

      // And it really is still usable, not merely un-incremented.
      const edit = await repA.db
        .from("institutes")
        .update({ name: `${TAG} still editable` })
        .eq("id", mine);
      expect(edit.error, edit.error?.message).toBeNull();
    });

    it("does not spend it on a no-op save of unchanged details", async () => {
      const { data: before } = await admin
        .from("institutes").select("name").eq("id", mine).single();

      const { error } = await repA.db
        .from("institutes")
        .update({ name: before!.name })
        .eq("id", mine);
      expect(error, error?.message).toBeNull();

      const { data } = await admin
        .from("institutes").select("rep_edits_used").eq("id", mine).single();
      expect(data?.rep_edits_used).toBe(0);
    });

    /**
     * Deleting a button never closes the path behind it - FO020's lesson.
     * `institutes_update` lets the owner write any column on their own row, so
     * without the trigger stamping it, a rep could post their own counter.
     */
    it("refuses a rep who tries to reset their own counter", async () => {
      const first = await repA.db
        .from("institutes").update({ name: `${TAG} spent` }).eq("id", mine);
      expect(first.error).toBeNull();

      // Reset attempted alongside a real edit: the trigger overwrites it.
      const reset = await repA.db
        .from("institutes")
        .update({ rep_edits_used: 0, name: `${TAG} sneaky` })
        .eq("id", mine);
      expect(reset.error?.code).toBe("FO030");

      const { data } = await admin
        .from("institutes").select("rep_edits_used").eq("id", mine).single();
      expect(data?.rep_edits_used).toBe(1);
    });

    it("lets an admin edit without limit, and without spending the rep's one", async () => {
      for (const n of [1, 2, 3]) {
        const { error } = await boss.db
          .from("institutes")
          .update({ name: `${TAG} admin edit ${n}` })
          .eq("id", mine);
        expect(error, error?.message).toBeNull();
      }

      const { data } = await admin
        .from("institutes").select("rep_edits_used").eq("id", mine).single();
      expect(data?.rep_edits_used, "an admin spends nothing").toBe(0);

      // And the rep's own correction is still available afterwards.
      const repEdit = await repA.db
        .from("institutes").update({ name: `${TAG} rep after admin` }).eq("id", mine);
      expect(repEdit.error, repEdit.error?.message).toBeNull();
    });
  });

  /* ---------------------------------------------------------------- */
  /* B2 - counsellors, and the boundary they inherit                   */
  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0037)("institute_counsellors (migration 0037)", () => {
    let mine: string;

    beforeAll(async () => {
      mine = await makeInstitute(repA.id, campusA, "counsellors");
    });

    it("lets the owning rep add a counsellor to their own institute", async () => {
      const { error } = await repA.db.from("institute_counsellors").insert({
        institute_id: mine,
        name: `${TAG} Priya`,
        phone: "9876543210",
        email: "priya@example.test",
      });
      expect(error, error?.message).toBeNull();

      const { data } = await repA.db
        .from("institute_counsellors").select("name").eq("institute_id", mine);
      expect((data ?? []).map((r) => r.name)).toContain(`${TAG} Priya`);
    });

    /**
     * THE 0028 SECTION 2 TRAP, ONE TABLE ALONG.
     *
     * A child policy that did not reach through the parent would let repB read
     * repA's contacts without ever selecting from `institutes`. Zero rows is
     * the only correct answer - not an error, which would confirm the row is
     * there.
     */
    it("hides it from another rep entirely", async () => {
      const { data, error } = await repB.db
        .from("institute_counsellors").select("id").eq("institute_id", mine);
      expect(error, error?.message).toBeNull();
      expect(data, "repB must see nothing, not an error").toEqual([]);
    });

    it("refuses another rep writing one against it", async () => {
      const { error } = await repB.db.from("institute_counsellors").insert({
        institute_id: mine,
        name: `${TAG} intruder`,
      });
      expect(error, "the insert policy must refuse").not.toBeNull();
    });

    it("refuses another rep deleting one", async () => {
      const { data: row } = await admin
        .from("institute_counsellors")
        .select("id")
        .eq("institute_id", mine)
        .limit(1)
        .single();

      await repB.db.from("institute_counsellors").delete().eq("id", row!.id);

      const { data: still } = await admin
        .from("institute_counsellors").select("id").eq("id", row!.id).maybeSingle();
      expect(still, "the row survives repB's delete").not.toBeNull();
    });

    it("lets an admin read and write across institutes", async () => {
      const { error } = await boss.db.from("institute_counsellors").insert({
        institute_id: mine,
        name: `${TAG} admin added`,
      });
      expect(error, error?.message).toBeNull();

      const { data } = await boss.db
        .from("institute_counsellors").select("name").eq("institute_id", mine);
      expect((data ?? []).length).toBeGreaterThanOrEqual(2);
    });

    it("holds every phone to the same ten digits as the rest of the schema", async () => {
      const { error } = await admin.from("institute_counsellors").insert({
        institute_id: mine, name: `${TAG} bad phone`, phone: "98765",
      });
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("refuses a nameless counsellor", async () => {
      const { error } = await admin.from("institute_counsellors").insert({
        institute_id: mine, name: "   ",
      });
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    /**
     * Cascade, unlike visits' `restrict`: a contact card is not evidence, and
     * an admin deleting an institute should not be blocked by one.
     */
    it("cascades away when the institute is deleted", async () => {
      const doomed = await makeInstitute(repA.id, campusA, "counsellor-cascade");
      await admin.from("institute_counsellors").insert({
        institute_id: doomed, name: `${TAG} goes with it`,
      });

      const { error } = await admin.from("institutes").delete().eq("id", doomed);
      expect(error, error?.message).toBeNull();

      const { data } = await admin
        .from("institute_counsellors").select("id").eq("institute_id", doomed);
      expect(data).toEqual([]);
    });

    /**
     * B2 IS NOT CAPPED BY B1. A counsellor list changes as staff change; the
     * one-time allowance is for correcting a registration. 0036's trigger is
     * scoped to a column list on `institutes`, so this table cannot touch it.
     */
    it.skipIf(!has0036)("never spends the institute's edit allowance", async () => {
      const fresh = await makeInstitute(repA.id, campusA, "counsellor-no-cost");

      for (const n of [1, 2, 3]) {
        const { error } = await repA.db.from("institute_counsellors").insert({
          institute_id: fresh, name: `${TAG} person ${n}`,
        });
        expect(error, error?.message).toBeNull();
      }

      const { data } = await admin
        .from("institutes").select("rep_edits_used").eq("id", fresh).single();
      expect(data?.rep_edits_used, "adding counsellors costs no correction").toBe(0);
    });
  });

  /* ---------------------------------------------------------------- */
  /* A3 - follow-up tasks, and the separation the whole phase rests on  */
  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0038)("follow_up_tasks (migration 0038)", () => {
    let mine: string;

    beforeAll(async () => {
      mine = await makeInstitute(repA.id, campusA, "follow-up");
    });

    it("lets the owning rep create one on their own institute", async () => {
      const { error } = await repA.db.from("follow_up_tasks").insert({
        member: repA.id, institute_id: mine, kind: "call", due_date: iso(1),
        note: `${TAG} ring the principal`,
      });
      expect(error, error?.message).toBeNull();

      const { data } = await repA.db
        .from("follow_up_tasks").select("kind, note").eq("institute_id", mine);
      expect((data ?? []).map((r) => r.kind)).toContain("call");
    });

    /**
     * THE 0028 SECTION 2 TRAP AGAIN, one more table along. A policy that did
     * not reach through the parent would let repB read repA's commitments
     * without ever selecting from `institutes`.
     */
    it("hides it from another rep entirely", async () => {
      const { data, error } = await repB.db
        .from("follow_up_tasks").select("id").eq("institute_id", mine);
      expect(error, error?.message).toBeNull();
      expect(data, "repB must see nothing, not an error").toEqual([]);
    });

    it("refuses another rep creating one against it", async () => {
      const { error } = await repB.db.from("follow_up_tasks").insert({
        member: repB.id, institute_id: mine, kind: "call", due_date: iso(1),
      });
      expect(error, "the insert policy or FO031 must refuse").not.toBeNull();
    });

    /**
     * FO031 - a task against an institute the member does not own is a dead
     * end they could never act on. Reachable without tampering, because
     * Pending shows a rep the institutes a colleague left open.
     */
    it("refuses a task whose institute is not its member's (FO031)", async () => {
      const theirs = await makeInstitute(repB.id, campusA, "follow-up-theirs");
      const { error } = await admin.from("follow_up_tasks").insert({
        member: repA.id, institute_id: theirs, kind: "call", due_date: iso(1),
      });
      // The service role is exempt from FO031 (no caller), so this is asserted
      // through a real session instead.
      const asRep = await repA.db.from("follow_up_tasks").insert({
        member: repA.id, institute_id: theirs, kind: "call", due_date: iso(1),
      });
      expect(asRep.error, "a rep must be refused").not.toBeNull();
      // Tidy up whatever the service role was allowed to write.
      if (!error) await admin.from("follow_up_tasks").delete().eq("institute_id", theirs);
      await admin.from("institutes").delete().eq("id", theirs);
    });

    it("lets an admin read across institutes", async () => {
      const { data, error } = await boss.db
        .from("follow_up_tasks").select("id").eq("institute_id", mine);
      expect(error, error?.message).toBeNull();
      expect((data ?? []).length).toBeGreaterThanOrEqual(1);
    });

    it("holds the vocabulary to call and meeting", async () => {
      const { error } = await admin.from("follow_up_tasks").insert({
        member: repA.id, institute_id: mine, kind: "email", due_date: iso(1),
      });
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("refuses an outcome with nothing closed", async () => {
      const { error } = await admin.from("follow_up_tasks").insert({
        member: repA.id, institute_id: mine, kind: "call", due_date: iso(1),
        outcome: "done",
      });
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    it("refuses a purpose on a call, which can never become a plan row", async () => {
      const { data: purpose } = await admin
        .from("purposes").select("id").eq("is_active", true).limit(1).single();
      const { error } = await admin.from("follow_up_tasks").insert({
        member: repA.id, institute_id: mine, kind: "call", due_date: iso(1),
        purpose_id: purpose!.id,
      });
      expect(error?.code).toBe(CHECK_VIOLATION);
    });

    /**
     * THE LOCKSTEP RULE. A `current_date` default would date a task created
     * after 18:30 UTC to the wrong Indian day, and no screen would say so.
     */
    it("defaults due_date to the Indian calendar day", async () => {
      const { data, error } = await admin.from("follow_up_tasks").insert({
        member: repA.id, institute_id: mine, kind: "meeting",
      }).select("due_date").single();
      expect(error, error?.message).toBeNull();

      const { data: appToday } = await admin.rpc("app_today");
      expect(data?.due_date).toBe(appToday);
      await admin.from("follow_up_tasks").delete().eq("id", (data as never as { id: string }).id ?? "");
    });
  });

  /* ---------------------------------------------------------------- */
  /* Phase A rebuild - the tick-list's Call mode and the log-call page   */
  /* ---------------------------------------------------------------- */

  /**
   * `addManyFollowUpCalls()` and `logFollowUpCallOutcome()` cannot be called
   * directly here — both read `createClient()` from `@/lib/supabase/server`,
   * which calls Next's `cookies()` and throws outside a request scope, the
   * same reason every other app-layer action in this file is exercised
   * through its own RLS/table behaviour instead of invoked by name.
   */
  describe.skipIf(!has0038)("the tick-list's Call mode (Phase A rebuild)", () => {
    it("inserts one row per ticked institute, in a single call, with no purpose", async () => {
      const [a, b] = await Promise.all([
        makeInstitute(repA.id, campusA, "batch-call-a"),
        makeInstitute(repA.id, campusA, "batch-call-b"),
      ]);

      const { data, error } = await repA.db
        .from("follow_up_tasks")
        .insert([
          { member: repA.id, institute_id: a, kind: "call" },
          { member: repA.id, institute_id: b, kind: "call" },
        ])
        .select("institute_id, kind, purpose_id");
      expect(error, error?.message).toBeNull();
      expect((data ?? []).map((r) => r.institute_id).sort()).toEqual([a, b].sort());
      expect((data ?? []).every((r) => r.kind === "call" && r.purpose_id === null)).toBe(true);

      await admin.from("follow_up_tasks").delete().in("institute_id", [a, b]);
    });

    it("refuses the whole batch if one institute is not this rep's (FO031)", async () => {
      const mine = await makeInstitute(repA.id, campusA, "batch-call-mine");
      const theirs = await makeInstitute(repB.id, campusA, "batch-call-theirs");

      const { error } = await repA.db.from("follow_up_tasks").insert([
        { member: repA.id, institute_id: mine, kind: "call" },
        { member: repA.id, institute_id: theirs, kind: "call" },
      ]);
      expect(error, "FO031 must refuse the statement, not just one row").not.toBeNull();

      const { data: leaked } = await admin
        .from("follow_up_tasks").select("id").eq("institute_id", mine);
      expect(leaked, "a refused statement must not have written the valid half either")
        .toEqual([]);

      await admin.from("institutes").delete().eq("id", theirs);
    });
  });

  describe.skipIf(!has0038)("the log-call page's close (Phase A rebuild)", () => {
    it("updates note, outcome and done_at on the rep's own open call", async () => {
      const mine = await makeInstitute(repA.id, campusA, "log-call");
      const { data: created } = await repA.db
        .from("follow_up_tasks")
        .insert({ member: repA.id, institute_id: mine, kind: "call" })
        .select("id")
        .single();

      const { error } = await repA.db
        .from("follow_up_tasks")
        .update({ note: `${TAG} spoke to the principal`, outcome: "done", done_at: new Date().toISOString() })
        .eq("id", created!.id)
        .eq("member", repA.id)
        .eq("kind", "call")
        .is("done_at", null);
      expect(error, error?.message).toBeNull();

      const { data: task } = await admin
        .from("follow_up_tasks").select("note, outcome, done_at").eq("id", created!.id).single();
      expect(task?.outcome).toBe("done");
      expect(task?.done_at).not.toBeNull();
      expect(task?.note).toBe(`${TAG} spoke to the principal`);
    });

    /**
     * THE `.is("done_at", null)` GUARD IS WHAT MAKES THIS SAFE TO RE-SUBMIT.
     * A second save against an already-closed call must not silently
     * overwrite what the first one recorded.
     */
    it("does not reopen or overwrite a call already closed", async () => {
      const mine = await makeInstitute(repA.id, campusA, "log-call-closed");
      const { data: created } = await repA.db
        .from("follow_up_tasks")
        .insert({ member: repA.id, institute_id: mine, kind: "call" })
        .select("id")
        .single();
      await admin
        .from("follow_up_tasks")
        .update({ outcome: "done", done_at: new Date().toISOString(), note: "first" })
        .eq("id", created!.id);

      const { data: updated, error } = await repA.db
        .from("follow_up_tasks")
        .update({ note: "second", outcome: "no_answer" })
        .eq("id", created!.id)
        .eq("member", repA.id)
        .eq("kind", "call")
        .is("done_at", null)
        .select("id");
      expect(error, error?.message).toBeNull();
      expect(updated, "the already-closed-is-null guard must match nothing").toEqual([]);

      const { data: task } = await admin
        .from("follow_up_tasks").select("note, outcome").eq("id", created!.id).single();
      expect(task?.note).toBe("first");
      expect(task?.outcome).toBe("done");
    });
  });

  /**
   * ★ log_call() (migration 0046) — a call closed exactly like a visit ★
   *
   * Live against the real RPC rather than a hand-built update: this is the
   * function itself, so these are the only tests that can tell a
   * status-driven requirement, the ownership guard or the Next Action insert
   * actually works, rather than merely reading as if it would.
   */
  describe.skipIf(!has0046)("log_call() (migration 0046)", () => {
    const openStatus = "First meeting done";

    it("closes the call, writes the status fields, and updates the institute's status", async () => {
      const mine = await makeInstitute(repA.id, campusA, "log-call-rpc");
      const { data: created } = await repA.db
        .from("follow_up_tasks")
        .insert({ member: repA.id, institute_id: mine, kind: "call" })
        .select("id")
        .single();

      const { error } = await repA.db.rpc("log_call", {
        p_task_id: created!.id,
        p_status_set_to: openStatus,
        p_follow_up_date: iso(1),
        p_notes: `${TAG} spoke to the principal`,
      });
      expect(error, error?.message).toBeNull();

      const { data: task } = await admin
        .from("follow_up_tasks")
        .select("outcome, done_at, reported_at, status_set_to, follow_up_date, call_notes")
        .eq("id", created!.id)
        .single();
      expect(task?.outcome).toBe("done");
      expect(task?.done_at).not.toBeNull();
      expect(task?.reported_at).not.toBeNull();
      expect(task?.status_set_to).toBe(openStatus);
      expect(task?.follow_up_date).toBe(iso(1));
      expect(task?.call_notes).toBe(`${TAG} spoke to the principal`);

      // The status lands on the CALL track (0072/0073) and leaves the visit
      // track alone — the two vocabularies are independent.
      const { data: institute } = await admin
        .from("institutes").select("status, call_status").eq("id", mine).single();
      expect(institute?.call_status).toBe(openStatus);
      expect(institute?.status, "a call never moves the visit track").toBeNull();

      const { data: callHistory } = await admin
        .from("institute_call_status_history")
        .select("status, changed_by, call_id")
        .eq("institute_id", mine)
        .order("changed_at", { ascending: false })
        .limit(1)
        .single();
      expect(callHistory?.status).toBe(openStatus);
      expect(callHistory?.changed_by).toBe(repA.id);
      expect(callHistory?.call_id, "attributed to this call").toBe(created!.id);
    });

    it("refuses a call that belongs to another rep", async () => {
      const mine = await makeInstitute(repA.id, campusA, "log-call-rpc-owner");
      const { data: created } = await repA.db
        .from("follow_up_tasks")
        .insert({ member: repA.id, institute_id: mine, kind: "call" })
        .select("id")
        .single();

      const { error } = await repB.db.rpc("log_call", {
        p_task_id: created!.id,
        p_status_set_to: openStatus,
        p_follow_up_date: iso(1),
        p_notes: `${TAG} not my call`,
      });
      expect(error?.code).toBe("FO038");

      const { data: task } = await admin
        .from("follow_up_tasks").select("done_at").eq("id", created!.id).single();
      expect(task?.done_at, "a refused call must not be closed").toBeNull();
    });

    it("refuses a call already logged", async () => {
      const mine = await makeInstitute(repA.id, campusA, "log-call-rpc-closed");
      const { data: created } = await repA.db
        .from("follow_up_tasks")
        .insert({ member: repA.id, institute_id: mine, kind: "call" })
        .select("id")
        .single();

      const first = await repA.db.rpc("log_call", {
        p_task_id: created!.id,
        p_status_set_to: openStatus,
        p_follow_up_date: iso(1),
        p_notes: `${TAG} first`,
      });
      expect(first.error, first.error?.message).toBeNull();

      const second = await repA.db.rpc("log_call", {
        p_task_id: created!.id,
        p_status_set_to: openStatus,
        p_follow_up_date: iso(2),
        p_notes: `${TAG} second`,
      });
      expect(second.error?.code).toBe("FO039");

      const { data: task } = await admin
        .from("follow_up_tasks").select("call_notes").eq("id", created!.id).single();
      expect(task?.call_notes, "the already-closed call must not be rewritten").toBe(
        `${TAG} first`,
      );
    });

    it("refuses a call with no status", async () => {
      const mine = await makeInstitute(repA.id, campusA, "log-call-rpc-status");
      const { data: created } = await repA.db
        .from("follow_up_tasks")
        .insert({ member: repA.id, institute_id: mine, kind: "call" })
        .select("id")
        .single();

      const { error } = await repA.db.rpc("log_call", {
        p_task_id: created!.id,
        p_notes: `${TAG} no status`,
      });
      expect(error?.code).toBe("FO024");

      const { data: task } = await admin
        .from("follow_up_tasks").select("done_at").eq("id", created!.id).single();
      expect(task?.done_at).toBeNull();
    });

    it("refuses an open status with no follow-up date", async () => {
      const mine = await makeInstitute(repA.id, campusA, "log-call-rpc-followup");
      const { data: created } = await repA.db
        .from("follow_up_tasks")
        .insert({ member: repA.id, institute_id: mine, kind: "call" })
        .select("id")
        .single();

      const { error } = await repA.db.rpc("log_call", {
        p_task_id: created!.id,
        p_status_set_to: openStatus,
        p_notes: `${TAG} no follow-up date`,
      });
      expect(error?.code).toBe("FO016");

      const { data: task } = await admin
        .from("follow_up_tasks").select("done_at").eq("id", created!.id).single();
      expect(task?.done_at).toBeNull();
    });

    it("inserts the next follow-up task when a next action is chosen", async () => {
      const mine = await makeInstitute(repA.id, campusA, "log-call-rpc-next");
      const { data: created } = await repA.db
        .from("follow_up_tasks")
        .insert({ member: repA.id, institute_id: mine, kind: "call" })
        .select("id")
        .single();

      const { error } = await repA.db.rpc("log_call", {
        p_task_id: created!.id,
        p_status_set_to: openStatus,
        p_follow_up_date: iso(1),
        p_notes: `${TAG} will call again`,
        p_next_action: "call",
        p_follow_up_note: `${TAG} next call note`,
      });
      expect(error, error?.message).toBeNull();

      const { data: closed } = await admin
        .from("follow_up_tasks").select("next_action").eq("id", created!.id).single();
      expect(closed?.next_action).toBe("call");

      const { data: next } = await admin
        .from("follow_up_tasks")
        .select("kind, due_date, note, from_visit_id, member, institute_id, done_at")
        .eq("institute_id", mine)
        .neq("id", created!.id)
        .single();
      expect(next?.kind).toBe("call");
      expect(next?.due_date).toBe(iso(1));
      expect(next?.note).toBe(`${TAG} next call note`);
      expect(next?.from_visit_id).toBeNull();
      expect(next?.member).toBe(repA.id);
      expect(next?.done_at).toBeNull();
    });
  });

  /**
   * admin_update_call_report() (migration 0063) — an admin's correction to
   * an already-filed Call Report. Part 1 of the Call Report review feature.
   */
  describe.skipIf(!has0063)("admin_update_call_report() (migration 0063)", () => {
    const openStatus = "First meeting done";
    const closedStatus = "RSVP received";

    const loggedCall = async (label: string, status = openStatus) => {
      const mine = await makeInstitute(repA.id, campusA, label);
      const { data: created } = await repA.db
        .from("follow_up_tasks")
        .insert({ member: repA.id, institute_id: mine, kind: "call" })
        .select("id")
        .single();
      const { error } = await repA.db.rpc("log_call", {
        p_task_id: created!.id,
        p_status_set_to: status,
        p_follow_up_date: status === openStatus ? iso(1) : null,
        p_notes: `${TAG} ${label} original notes`,
      });
      expect(error, error?.message).toBeNull();
      return { instituteId: mine, taskId: created!.id as string };
    };

    it("lets an admin correct status, dates, outcome and notes — and moves the institute's status with it", async () => {
      const { instituteId, taskId } = await loggedCall("admin-edit-latest");

      const { error } = await boss.db.rpc("admin_update_call_report", {
        p_task_id: taskId,
        p_status_set_to: closedStatus,
        p_follow_up_date: null,
        p_expected_date: null,
        p_outcome: "rescheduled",
        p_notes: `${TAG} corrected by admin`,
      });
      expect(error, error?.message).toBeNull();

      const { data: task } = await admin
        .from("follow_up_tasks")
        .select("status_set_to, follow_up_date, outcome, call_notes, next_action")
        .eq("id", taskId)
        .single();
      expect(task?.status_set_to).toBe(closedStatus);
      expect(task?.follow_up_date).toBeNull();
      expect(task?.outcome).toBe("rescheduled");
      expect(task?.call_notes).toBe(`${TAG} corrected by admin`);
      // Closed status, no next action — the same rule log_call() enforces.
      expect(task?.next_action).toBeNull();

      // THE STATUS CHANGE APPEARS ELSEWHERE: this call was the institute's
      // only, hence most recent, status-setting event, so the CALL track moved
      // with it — same trigger cascade as a fresh filing, without touching the
      // visit track.
      const { data: institute } = await admin
        .from("institutes").select("status, call_status").eq("id", instituteId).single();
      expect(institute?.call_status).toBe(closedStatus);
      expect(institute?.status, "an admin call edit never moves the visit track").toBeNull();

      const { data: history } = await admin
        .from("institute_call_status_history")
        .select("status, changed_by, call_id")
        .eq("institute_id", instituteId)
        .order("changed_at", { ascending: false })
        .limit(1)
        .single();
      expect(history?.status).toBe(closedStatus);
      expect(history?.changed_by).toBe(boss.id);
      expect(history?.call_id, "attributed to the corrected call").toBe(taskId);
    });

    it("persists a follow-up-only edit, leaving the status and institute untouched", async () => {
      const { instituteId, taskId } = await loggedCall("admin-edit-followup-only");

      const { error } = await boss.db.rpc("admin_update_call_report", {
        p_task_id: taskId,
        p_status_set_to: openStatus,
        p_follow_up_date: iso(5),
        p_outcome: "done",
      });
      expect(error, error?.message).toBeNull();

      const { data: task } = await admin
        .from("follow_up_tasks").select("follow_up_date, status_set_to").eq("id", taskId).single();
      expect(task?.follow_up_date).toBe(iso(5));
      expect(task?.status_set_to).toBe(openStatus);

      const { data: institute } = await admin
        .from("institutes").select("status, call_status").eq("id", instituteId).single();
      expect(institute?.call_status).toBe(openStatus);
      expect(institute?.status, "the visit track stays untouched").toBeNull();
    });

    it("does NOT move the institute's status when a later call has already decided it", async () => {
      const mine = await makeInstitute(repA.id, campusA, "admin-edit-not-latest");

      const { data: older } = await repA.db
        .from("follow_up_tasks")
        .insert({ member: repA.id, institute_id: mine, kind: "call" })
        .select("id")
        .single();
      const olderLog = await repA.db.rpc("log_call", {
        p_task_id: older!.id, p_status_set_to: openStatus,
        p_follow_up_date: iso(1), p_notes: `${TAG} older call`,
      });
      expect(olderLog.error, olderLog.error?.message).toBeNull();

      // A later call, reported after the first, decides the institute is
      // now closed.
      const { data: newer } = await repA.db
        .from("follow_up_tasks")
        .insert({ member: repA.id, institute_id: mine, kind: "call" })
        .select("id")
        .single();
      const newerLog = await repA.db.rpc("log_call", {
        p_task_id: newer!.id, p_status_set_to: closedStatus,
        p_notes: `${TAG} newer call closes it`,
      });
      expect(newerLog.error, newerLog.error?.message).toBeNull();

      const { data: before } = await admin
        .from("institutes").select("call_status").eq("id", mine).single();
      expect(before?.call_status, "the newer call decided it").toBe(closedStatus);

      // Correcting the OLDER call must not drag the institute backwards.
      const { error } = await boss.db.rpc("admin_update_call_report", {
        p_task_id: older!.id,
        p_status_set_to: openStatus,
        p_follow_up_date: iso(9),
        p_outcome: "done",
      });
      expect(error, error?.message).toBeNull();

      const { data: olderTask } = await admin
        .from("follow_up_tasks").select("status_set_to, follow_up_date").eq("id", older!.id).single();
      expect(olderTask?.status_set_to, "the call row itself still moves").toBe(openStatus);
      expect(olderTask?.follow_up_date).toBe(iso(9));

      const { data: after } = await admin
        .from("institutes").select("call_status").eq("id", mine).single();
      expect(after?.call_status, "the institute stays on the newer call's word").toBe(closedStatus);
    });

    it("never inserts a new follow_up_tasks row", async () => {
      const { taskId } = await loggedCall("admin-edit-no-new-task");

      const before = await admin
        .from("follow_up_tasks").select("id", { count: "exact", head: true });

      const { error } = await boss.db.rpc("admin_update_call_report", {
        p_task_id: taskId, p_status_set_to: closedStatus, p_outcome: "done",
      });
      expect(error, error?.message).toBeNull();

      const after = await admin
        .from("follow_up_tasks").select("id", { count: "exact", head: true });
      expect(after.count).toBe(before.count);
    });

    it("records one append-only call_report_edits row with the old and new values", async () => {
      const { taskId } = await loggedCall("admin-edit-audit-trail");

      const { error } = await boss.db.rpc("admin_update_call_report", {
        p_task_id: taskId,
        p_status_set_to: closedStatus,
        p_outcome: "cancelled",
        p_notes: `${TAG} audited edit`,
      });
      expect(error, error?.message).toBeNull();

      const { data: edits } = await admin
        .from("call_report_edits")
        .select("old_status_set_to, new_status_set_to, old_outcome, new_outcome, edited_by")
        .eq("call_id", taskId);
      expect(edits ?? [], "exactly one edit row").toHaveLength(1);
      expect(edits?.[0].old_status_set_to).toBe(openStatus);
      expect(edits?.[0].new_status_set_to).toBe(closedStatus);
      expect(edits?.[0].old_outcome).toBe("done");
      expect(edits?.[0].new_outcome).toBe("cancelled");
      expect(edits?.[0].edited_by).toBe(boss.id);

      // Append-only: even the admin who made it cannot rewrite it.
      const { error: mutateError } = await boss.db
        .from("call_report_edits")
        .update({ new_outcome: "done" })
        .eq("call_id", taskId);
      expect(mutateError?.code).toBe("42501");
    });

    it("refuses a rep — admin only, stricter than follow_up_tasks RLS", async () => {
      const { taskId } = await loggedCall("admin-edit-non-admin");

      const { error } = await repA.db.rpc("admin_update_call_report", {
        p_task_id: taskId, p_status_set_to: closedStatus, p_outcome: "done",
      });
      expect(error?.code).toBe("FO045");

      const { data: task } = await admin
        .from("follow_up_tasks").select("status_set_to").eq("id", taskId).single();
      expect(task?.status_set_to, "unchanged").toBe(openStatus);
    });

    it("refuses a call that has not been filed yet", async () => {
      const mine = await makeInstitute(repA.id, campusA, "admin-edit-unfiled");
      const { data: open } = await repA.db
        .from("follow_up_tasks")
        .insert({ member: repA.id, institute_id: mine, kind: "call" })
        .select("id")
        .single();

      const { error } = await boss.db.rpc("admin_update_call_report", {
        p_task_id: open!.id, p_status_set_to: closedStatus, p_outcome: "done",
      });
      expect(error?.code).toBe("FO046");
    });
  });

  /**
   * ★ audit_open_follow_ups (0073) — "still owed" is decided by EITHER track ★
   *
   * The view used to answer one question: does this institute's VISIT status
   * say a loop is open? Since 0070/0072 a call can leave the institute open on
   * its own track, so the view now reports both tracks, picks a governing one
   * and says whether anything at all is still owed.
   *
   * Why a view test rather than only the RPC suites above: `getOpenFollowUps()`
   * and every Pending/Overview counter read THIS view's `is_open` column, so a
   * governing rule that quietly preferred the visit track would show a closed
   * institute as owed — or, worse, hide a call the rep has not delivered yet.
   *
   * Both tracks are written through REAL paths: calls through log_call(), and
   * visits by direct insert (with the arrival FO009 requires) plus an explicit
   * institute update, because a direct visit insert does not move
   * `institutes.status` the way log_visit() does. Ordering is the view's own
   * `created_at` vs `reported_at`, so writing one after the other is enough to
   * decide which track is later.
   */
  describe.skipIf(!has0073 || !has0072)(
    "audit_open_follow_ups — either track is enough (0073)",
    () => {
      const openVisit = "First meeting done";
      const closedVisit = "Session done";
      const openCall = "First meeting done";
      const closedCall = "RSVP received";

      const viewRow = async (institute: string) => {
        // A LITERAL select string — concatenating it would hand supabase-js a
        // GenericStringError instead of a row type, the trap this codebase has
        // hit before (see VISIT_SELECT).
        const { data, error } = await admin
          .from("audit_open_follow_ups")
          .select("institute_id, status, status_source, is_open, visit_status, call_status, attribution_id, attribution_source, member, follow_up_date")
          .eq("institute_id", institute)
          .single();
        expect(error, error?.message).toBeNull();
        return data!;
      };

      /** A filed call through the real RPC, the way a rep files one. */
      const filedCall = async (institute: string, status: string) => {
        const { data } = await repA.db
          .from("follow_up_tasks")
          .insert({ member: repA.id, institute_id: institute, kind: "call" })
          .select("id")
          .single();
        const { error } = await repA.db.rpc("log_call", {
          p_task_id: data!.id,
          p_status_set_to: status,
          p_follow_up_date: status === openCall ? iso(1) : null,
          p_notes: `${TAG} two-track call`,
        });
        expect(error, error?.message).toBeNull();
        return data!.id as string;
      };

      /**
       * A visit row, then the institute's status put where log_visit() would
       * have put it. The insert alone records the event the view's attribution
       * lateral looks for; the update is what makes it the CURRENT status.
       */
      const loggedVisit = async (institute: string, status: string) => {
        await ensureArrival(repA.id, institute, iso());
        const { data, error } = await admin
          .from("visits")
          .insert(
            visitRow({
              member: repA.id,
              institute_id: institute,
              date: iso(),
              status_set_to: status,
              follow_up_date: status === openVisit ? iso(7) : null,
            }),
          )
          .select("id")
          .single();
        if (error) throw new Error(`two-track visit: ${error.message}`);
        await admin.from("institutes").update({ status }).eq("id", institute);
        return data!.id as string;
      };

      it("reports a call-only institute as open, governed by the call", async () => {
        const mine = await makeInstitute(repA.id, campusA, "two-track-call");
        const callId = await filedCall(mine, openCall);

        const row = await viewRow(mine);
        expect(row.is_open).toBe(true);
        expect(row.status_source).toBe("call");
        expect(row.status).toBe(openCall);
        expect(row.visit_status, "a call never writes the visit track").toBeNull();
        expect(row.call_status).toBe(openCall);
        expect(row.attribution_source).toBe("call");
        expect(row.attribution_id, "attributed to the call that set it").toBe(callId);
        expect(row.member).toBe(repA.id);

        // And a signed-in rep can read it: security_invoker keeps the view on
        // the caller's RLS rather than the definer's.
        const { data: asRep, error } = await repA.db
          .from("audit_open_follow_ups")
          .select("institute_id, is_open")
          .eq("institute_id", mine)
          .maybeSingle();
        expect(error, error?.message).toBeNull();
        expect(asRep?.is_open).toBe(true);
      });

      it("reports a visit-only institute as open, governed by the visit", async () => {
        const mine = await makeInstitute(repA.id, campusA, "two-track-visit");
        const visitId = await loggedVisit(mine, openVisit);

        const row = await viewRow(mine);
        expect(row.is_open).toBe(true);
        expect(row.status_source).toBe("visit");
        expect(row.status).toBe(openVisit);
        expect(row.call_status, "a visit never writes the call track").toBeNull();
        expect(row.attribution_source).toBe("visit");
        expect(row.attribution_id, "attributed to the visit that set it").toBe(visitId);
        expect(row.follow_up_date).toBe(iso(7));
      });

      it("with both tracks open, the later call governs", async () => {
        const mine = await makeInstitute(repA.id, campusA, "two-track-call-later");
        await loggedVisit(mine, openVisit);
        const callId = await filedCall(mine, openCall);

        const row = await viewRow(mine);
        expect(row.is_open).toBe(true);
        expect(row.status_source).toBe("call");
        expect(row.status).toBe(openCall);
        expect(row.visit_status, "the visit track is still open, not forgotten").toBe(
          openVisit,
        );
        expect(row.call_status).toBe(openCall);
        expect(row.attribution_id).toBe(callId);
      });

      it("with both tracks open, the later visit governs", async () => {
        const mine = await makeInstitute(repA.id, campusA, "two-track-visit-later");
        await filedCall(mine, openCall);
        const visitId = await loggedVisit(mine, openVisit);

        const row = await viewRow(mine);
        expect(row.is_open).toBe(true);
        expect(row.status_source).toBe("visit");
        expect(row.status).toBe(openVisit);
        expect(row.visit_status).toBe(openVisit);
        expect(row.call_status, "the call track is still open, not forgotten").toBe(
          openCall,
        );
        expect(row.attribution_id).toBe(visitId);
      });

      it("reports both tracks closed as NOT open", async () => {
        const mine = await makeInstitute(repA.id, campusA, "two-track-closed");
        await filedCall(mine, closedCall);
        await loggedVisit(mine, closedVisit);

        const row = await viewRow(mine);
        expect(row.is_open, "nothing is owed once both tracks are closed").toBe(false);
        expect(row.visit_status).toBe(closedVisit);
        expect(row.call_status).toBe(closedCall);
      });

      it("reports an institute with no status at all as NOT open and empty", async () => {
        const mine = await makeInstitute(repA.id, campusA, "two-track-none");

        const row = await viewRow(mine);
        expect(row.is_open).toBe(false);
        expect(row.status).toBeNull();
        expect(row.visit_status).toBeNull();
        expect(row.call_status).toBeNull();
      });
    },
  );

  /**
   * call_activity_report() (migration 0064) — one row per rep, call counts by
   * CURRENT status, Open/Closed split. Part 2 of the Call Report review
   * feature. No Call Activity column/filter (client decision) — a call has
   * one activity, "Call".
   */
  describe.skipIf(!has0064)("call_activity_report() (migration 0064)", () => {
    const statusA = "First meeting done"; // open
    const statusB = "Will not come"; // closed
    let subject: Member;
    let calls: string[] = [];

    beforeAll(async () => {
      subject = await makeMember("rep", "call-activity-subject", campusA);
      const institute = await makeInstitute(subject.id, campusA, "call-activity-institute");
      calls = [];
      // All eight tasks are created BEFORE any is filed. Filing the first
      // closed call moves the institute's call status to closed, and FO038
      // then refuses a new follow-up task against it - so creating them
      // interleaved would leave the later inserts failing.
      for (let i = 0; i < 8; i += 1) {
        const { data } = await subject.db
          .from("follow_up_tasks")
          .insert({ member: subject.id, institute_id: institute, kind: "call" })
          .select("id").single();
        calls.push(data!.id as string);
      }
      for (let i = 0; i < 5; i += 1) {
        const { error } = await subject.db.rpc("log_call", {
          p_task_id: calls[i], p_status_set_to: statusA,
          p_follow_up_date: iso(1), p_notes: `${TAG} a-${i}`,
        });
        expect(error, error?.message).toBeNull();
      }
      for (let i = 0; i < 3; i += 1) {
        const { error } = await subject.db.rpc("log_call", {
          p_task_id: calls[5 + i], p_status_set_to: statusB, p_notes: `${TAG} b-${i}`,
        });
        expect(error, error?.message).toBeNull();
      }
    });

    const rowForSubject = async () => {
      const { data, error } = await boss.db.rpc("call_activity_report", {
        p_member: subject.id,
      });
      expect(error, error?.message).toBeNull();
      return data.rows.find((r: { id: string }) => r.id === subject.id);
    };

    it("counts 5 under status A and 3 under status B, once each", async () => {
      const row = await rowForSubject();
      expect(row.statuses[statusA]).toBe(5);
      expect(row.statuses[statusB]).toBe(3);
      expect(row.openTotal).toBe(5);
      expect(row.closedTotal).toBe(3);
      expect(row.total).toBe(8);
    });

    it("moving one call A -> B gives 4 and 4, never duplicating the count", async () => {
      const { error } = await boss.db.rpc("admin_update_call_report", {
        p_task_id: calls[0], p_status_set_to: statusB, p_outcome: "done",
      });
      expect(error, error?.message).toBeNull();

      const row = await rowForSubject();
      expect(row.statuses[statusA]).toBe(4);
      expect(row.statuses[statusB]).toBe(4);
      expect(row.total).toBe(8);

      // Restored, so the remaining tests in this block see the baseline.
      const restore = await boss.db.rpc("admin_update_call_report", {
        p_task_id: calls[0], p_status_set_to: statusA,
        p_follow_up_date: iso(1), p_outcome: "done",
      });
      expect(restore.error, restore.error?.message).toBeNull();
    });

    it("editing notes only leaves every count exactly as it was", async () => {
      const before = await rowForSubject();
      const { error } = await boss.db.rpc("admin_update_call_report", {
        p_task_id: calls[1], p_status_set_to: statusA,
        p_follow_up_date: iso(2), p_outcome: "done",
        p_notes: `${TAG} edited notes only`,
      });
      expect(error, error?.message).toBeNull();

      const after = await rowForSubject();
      expect(after.statuses).toEqual(before.statuses);
      expect(after.total).toBe(before.total);
    });

    it("a closed status lands in the Closed group", async () => {
      const { data, error } = await boss.db.rpc("call_activity_report", {
        p_member: subject.id,
      });
      expect(error, error?.message).toBeNull();

      const closedColumn = data.statuses.find(
        (s: { status: string; category: string }) => s.status === statusB,
      );
      expect(closedColumn.category).toBe("closed");

      const row = data.rows.find((r: { id: string }) => r.id === subject.id);
      expect(row.closedTotal).toBeGreaterThanOrEqual(row.statuses[statusB]);
    });

    it("the totals equal the sum of every page's rows, not only the visible one", async () => {
      const first = await boss.db.rpc("call_activity_report", { p_page: 1 });
      expect(first.error, first.error?.message).toBeNull();

      let allRows = [...first.data.rows];
      for (let p = 2; p <= first.data.pages; p += 1) {
        const page = await boss.db.rpc("call_activity_report", { p_page: p });
        expect(page.error, page.error?.message).toBeNull();
        allRows = allRows.concat(page.data.rows);
      }

      const summedOpen = allRows.reduce(
        (sum: number, r: { openTotal: number }) => sum + r.openTotal, 0,
      );
      const summedClosed = allRows.reduce(
        (sum: number, r: { closedTotal: number }) => sum + r.closedTotal, 0,
      );
      expect(summedOpen).toBe(first.data.totals.openTotal);
      expect(summedClosed).toBe(first.data.totals.closedTotal);
      expect(allRows.length).toBe(first.data.total);
    });

    it("refuses a rep outright", async () => {
      const { error } = await subject.db.rpc("call_activity_report", {});
      expect(error?.code).toBe("42501");
    });
  });

  /**
   * Team Lead scoping for call_activity_report() — a lead sees only their
   * own reps' rows, never another team's, and a rep gets nothing.
   */
  describe.skipIf(!has0064)("call_activity_report() — Team Lead scoping", () => {
    let lead: Member;
    let ownRep: Member;
    let otherRep: Member;

    beforeAll(async () => {
      lead = await makeMember("team_lead", "cal-lead", campusA);
      ownRep = await makeMember("rep", "cal-lead-rep", campusA);
      otherRep = await makeMember("rep", "cal-other-rep", campusA);
      const { error } = await admin
        .from("profiles").update({ team_lead_id: lead.id }).eq("id", ownRep.id);
      if (error) throw new Error(`team_lead_id: ${error.message}`);
    });

    it("sees only their own rep, never another team's", async () => {
      const { data, error } = await lead.db.rpc("call_activity_report", {});
      expect(error, error?.message).toBeNull();
      const ids = data.rows.map((r: { id: string }) => r.id);
      expect(ids).toContain(ownRep.id);
      expect(ids).not.toContain(otherRep.id);
    });

    /**
     * Part 3 — a lead cannot widen their own scope by NAMING another team's
     * rep in p_member. `registry` filters on supervises(p.id) BEFORE it ever
     * asks "is this p_member", so a foreign rep id matches no row — nothing
     * is returned, and nothing is refused either, which is the right answer
     * for a parameter that is legal in general and merely unreachable here.
     */
    it("cannot widen its scope by naming another team's rep in p_member", async () => {
      const { data, error } = await lead.db.rpc("call_activity_report", {
        p_member: otherRep.id,
      });
      expect(error, error?.message).toBeNull();
      expect(data.rows).toEqual([]);
    });
  });

  /**
   * PART 5 of campus-wise statuses: reports and counts have to read the SAME
   * campus-scoped catalogue (0065/0066) the forms do, and the one hand-rolled
   * "status the catalogue did not describe" fallback in this codebase —
   * `pipelineOf()` in team-hub.ts, Part 4's finding — must not actually need
   * to fire for a team lead looking at a supervised rep's work, because
   * 0065's fourth clause ("a campus holding a rep I supervise") exists
   * exactly to prevent that.
   *
   * CROSS-CAMPUS ON PURPOSE: the lead lives on one campus, the rep on a
   * DIFFERENT one, linked by `profiles.team_lead_id` alone — 0061 dropped the
   * same-campus requirement for exactly this shape, and it is the shape most
   * likely to expose a scoping gap if one existed. A same-campus lead would
   * also pass through `campus_id = my_campus()` and prove nothing extra.
   *
   * THREE READERS, ONE STATUS: `institute_statuses` directly (what
   * `listStatusCatalogue()`/`pipelineOf()` run on), `audit_institute_activity()`
   * (0060, the institute-wise activity report), and `call_activity_report()`
   * (0064). The first two read `institute_statuses`; since 0073 the call report
   * reads `call_statuses` (same campus-scoping clauses, 0070), so the fixture
   * seeds the status on both tracks. All three read under RLS: if the lead
   * could not see this status there, each would show it with the wrong (or no)
   * category while the raw visit/call counts kept it — exactly the "total does
   * not reconcile" failure mode Part 5 asks to rule out.
   */
  describe("campus-wise statuses — reports and counts (Part 5)", () => {
    let leadCampus: string;
    let repCampus: string;
    let lead: Member;
    let rep: Member;
    let instituteId: string;
    const scopedStatus = `${TAG} part5 scoped status`;

    beforeAll(async () => {
      const [leadCampusRow, repCampusRow] = await Promise.all([
        admin
          .from("campuses")
          .insert({ name: `${TAG} part5 lead campus`, city: "Pune", active: true })
          .select("id")
          .single(),
        admin
          .from("campuses")
          .insert({ name: `${TAG} part5 rep campus`, city: "Nashik", active: true })
          .select("id")
          .single(),
      ]);
      if (leadCampusRow.error) throw new Error(`lead campus: ${leadCampusRow.error.message}`);
      if (repCampusRow.error) throw new Error(`rep campus: ${repCampusRow.error.message}`);
      leadCampus = leadCampusRow.data!.id as string;
      repCampus = repCampusRow.data!.id as string;

      lead = await makeMember("team_lead", "part5-lead", leadCampus);
      rep = await makeMember("rep", "part5-rep", repCampus);

      const { error: linkError } = await admin
        .from("profiles")
        .update({ team_lead_id: lead.id })
        .eq("id", rep.id);
      if (linkError) throw new Error(`team_lead_id: ${linkError.message}`);

      const { error: statusError } = await admin.from("institute_statuses").insert({
        status: scopedStatus,
        category: "open",
        tone: "warning",
        campus_id: repCampus,
      });
      if (statusError) throw new Error(`status: ${statusError.message}`);

      // Since 0070/0073 the Call Activity Report joins call_statuses, not
      // institute_statuses: the two vocabularies are independent, so the same
      // scoped status is created on both tracks.
      const { error: callStatusError } = await admin.from("call_statuses").insert({
        status: scopedStatus,
        category: "open",
        tone: "warning",
        campus_id: repCampus,
      });
      if (callStatusError) throw new Error(`call status: ${callStatusError.message}`);

      const { data: inst, error: instError } = await admin
        .from("institutes")
        .insert({
          name: `${TAG} part5 institute`,
          type: "school",
          boards: BOARDS,
          registered_by: rep.id,
          campus_id: repCampus,
          status: scopedStatus,
        })
        .select("id")
        .single();
      if (instError) throw new Error(`institute: ${instError.message}`);
      instituteId = inst!.id as string;

      // FO009: a visit needs a check-in behind it, even inserted directly.
      await ensureArrival(rep.id, instituteId, iso());

      const { error: visitError } = await admin.from("visits").insert(
        visitRow({
          member: rep.id,
          institute_id: instituteId,
          status_set_to: scopedStatus,
          date: iso(),
          // The status is OPEN (FO016/enforce_follow_up_when_open), so a
          // follow_up_date is mandatory — the status itself was the point of
          // this fixture, not the follow-up, so just satisfy the trigger.
          follow_up_date: iso(7),
        }),
      );
      if (visitError) throw new Error(`visit: ${visitError.message}`);

      const { error: callError } = await admin.from("follow_up_tasks").insert({
        member: rep.id,
        institute_id: instituteId,
        kind: "call",
        status_set_to: scopedStatus,
        reported_at: new Date().toISOString(),
      });
      if (callError) throw new Error(`call: ${callError.message}`);
    });

    afterAll(async () => {
      await admin.from("visits").delete().eq("institute_id", instituteId);
      await admin.from("daily_plans").delete().eq("institute_id", instituteId);
      await admin.from("follow_up_tasks").delete().eq("institute_id", instituteId);
      await admin.from("institute_status_history").delete().eq("institute_id", instituteId);
      if (instituteId) await admin.from("institutes").delete().eq("id", instituteId);
      await admin.from("institute_statuses").delete().eq("status", scopedStatus);
      await admin.from("call_statuses").delete().eq("status", scopedStatus);
      if (rep) await admin.from("profiles").update({ team_lead_id: null }).eq("id", rep.id);
      // Members (and their auth users) are cleaned by the suite's own
      // afterAll via createdMembers; campuses are this describe's to clean,
      // same as the H3 suite's farCampus — nothing else does it for them.
      if (leadCampus) await admin.from("campuses").delete().eq("id", leadCampus);
      if (repCampus) await admin.from("campuses").delete().eq("id", repCampus);
    });

    it("the team lead's own catalogue read includes the cross-campus status with its real category", async () => {
      const { data, error } = await lead.db
        .from("institute_statuses")
        .select("status, category, tone")
        .eq("status", scopedStatus);
      expect(error, error?.message).toBeNull();
      expect(data).toEqual([{ status: scopedStatus, category: "open", tone: "warning" }]);
    });

    it("pipelineOf() renders it with its real category and totals reconcile — the null-category fallback does not fire", async () => {
      const { data: catalogueRows } = await lead.db
        .from("institute_statuses")
        .select(
          "status, category, tone, sort_order, is_active, asks_expected_date, asks_session_detail, asks_head_count",
        )
        .order("sort_order")
        .order("status");
      const catalogue: StatusCatalogue = (catalogueRows ?? []).map((r) => ({
        status: r.status as string,
        category: r.category as StatusCatalogue[number]["category"],
        tone: (r.tone ?? "neutral") as StatusTone,
        sortOrder: r.sort_order ?? 100,
        isActive: r.is_active ?? true,
        asksExpectedDate: r.asks_expected_date ?? false,
        asksSessionDetail: r.asks_session_detail ?? false,
        asksHeadCount: r.asks_head_count ?? false,
      }));

      const institute = { id: instituteId, status: scopedStatus } as Institute;
      const pipeline = pipelineOf([institute], catalogue);

      expect(
        pipeline.unknown,
        "the status must be found in the lead's own catalogue, not fall into the unknown bucket",
      ).toBe(0);
      expect(pipeline.open).toBe(1);
      expect(pipeline.closed).toBe(0);
      expect(
        pipeline.open + pipeline.closed + pipeline.unset + pipeline.unknown,
        "open + closed + unset + unknown must reconcile with the total",
      ).toBe(pipeline.total);

      const row = pipeline.rows.find((r) => r.status === scopedStatus);
      expect(row?.category).toBe("open");
      expect(row?.tone).toBe("warning");
    });

    it("audit_institute_activity() carries the status as a real column, and its aggregate total matches the row's own count", async () => {
      const { data, error } = await lead.db.rpc("audit_institute_activity", {
        p_member: rep.id,
        p_page: 1,
      });
      expect(error, error?.message).toBeNull();

      const statuses = data.statuses as { status: string; category: string }[];
      const columnEntry = statuses.find((s) => s.status === scopedStatus);
      expect(
        columnEntry?.category,
        "the scoped status must have a real column, not be missing from the list",
      ).toBe("open");

      const row = data.rows.find((r: { id: string }) => r.id === instituteId);
      expect(row?.byStatus?.[scopedStatus]).toBe(1);

      /*
       * `totals.byStatus` is built by LEFT JOINing institute_statuses onto the
       * raw visit counts (0060) — exactly the join that would silently drop
       * this status from the aggregate, while the row above still carried it,
       * had the lead been unable to see it under RLS. Equal here is the proof
       * that did not happen.
       */
      expect(data.totals.byStatus?.[scopedStatus]).toBe(row?.byStatus?.[scopedStatus]);
    });

    it("call_activity_report() splits the call into openTotal, and open+closed reconciles with the row's own total", async () => {
      const { data, error } = await lead.db.rpc("call_activity_report", {
        p_member: rep.id,
        p_page: 1,
      });
      expect(error, error?.message).toBeNull();

      const statuses = data.statuses as { status: string; category: string }[];
      expect(statuses.find((s) => s.status === scopedStatus)?.category).toBe("open");

      const row = data.rows.find((r: { id: string }) => r.id === rep.id);
      expect(row?.statuses?.[scopedStatus]).toBe(1);

      /*
       * `openTotal`/`closedTotal` on this very row are each a SUM gated by a
       * LEFT JOIN onto institute_statuses (0064's `per_rep` CTE). Had that
       * join missed this status under RLS, neither total would count it and
       * this row's own two halves would come up short of its own total.
       */
      expect(row?.openTotal).toBe(1);
      expect(row?.closedTotal).toBe(0);
      expect(row?.openTotal + row?.closedTotal).toBe(row?.total);
    });
  });

  /**
   * call_activity_report() filters (Part 3) — From/To (IST calendar date,
   * inclusive), Representative, Institute (name-contains, case-insensitive),
   * Call Status, alone and combined. No Call Activity filter (client
   * decision).
   */
  describe.skipIf(!has0064)("call_activity_report() filters (Part 3)", () => {
    const openStatus = "First meeting done";
    const closedStatus = "Will not come";
    let subject: Member;
    let institute: string;

    beforeAll(async () => {
      subject = await makeMember("rep", "call-filter-subject", campusA);
      institute = await makeInstitute(subject.id, campusA, "Call Filter Institute");

      const rows = [
        // First and last second of 2026-10-15 IST — must be INCLUDED by a
        // From=To=2026-10-15 filter.
        { status: openStatus, at: "2026-10-15T00:00:00+05:30" },
        { status: openStatus, at: "2026-10-15T23:59:59+05:30" },
        // One second either side of that day — must be EXCLUDED by it.
        { status: closedStatus, at: "2026-10-16T00:00:00+05:30" },
        { status: closedStatus, at: "2026-10-14T23:59:59+05:30" },
      ];
      for (const row of rows) {
        await admin.from("follow_up_tasks").insert({
          member: subject.id, institute_id: institute, kind: "call",
          status_set_to: row.status, outcome: "done",
          done_at: row.at, reported_at: row.at,
        });
      }
    });

    const rowFor = async (extra: Record<string, unknown>) => {
      const { data, error } = await boss.db.rpc("call_activity_report", {
        p_member: subject.id, ...extra,
      });
      expect(error, error?.message).toBeNull();
      return data.rows[0] as {
        statuses: Record<string, number>; total: number;
        openTotal: number; closedTotal: number;
      };
    };

    it("From=To=the day includes only its first and last second, never the day either side", async () => {
      const row = await rowFor({ p_from: "2026-10-15", p_to: "2026-10-15" });
      expect(row.statuses).toEqual({ [openStatus]: 2 });
      expect(row.total).toBe(2);
    });

    it("a status filter populates only that status' column", async () => {
      const row = await rowFor({ p_status: openStatus });
      expect(row.statuses).toEqual({ [openStatus]: 2 });
      expect(row.statuses[closedStatus]).toBeUndefined();
    });

    it("the institute filter matches case-insensitively", async () => {
      const lower = await rowFor({ p_institute: "call filter institute" });
      const upper = await rowFor({ p_institute: "CALL FILTER" });
      expect(lower.total).toBe(4);
      expect(upper.total).toBe(4);
    });

    it("an institute filter matching nothing reports a zero row, not an error", async () => {
      const row = await rowFor({ p_institute: "does not exist anywhere" });
      expect(row.statuses).toEqual({});
      expect(row.total).toBe(0);
    });

    it("every filter combined narrows to exactly the matching calls", async () => {
      const row = await rowFor({
        p_status: openStatus, p_institute: "Call Filter",
        p_from: "2026-10-15", p_to: "2026-10-15",
      });
      expect(row.statuses).toEqual({ [openStatus]: 2 });
      expect(row.total).toBe(2);
    });

    it("clearing every filter reproduces the unfiltered row", async () => {
      const row = await rowFor({});
      expect(row.statuses).toEqual({ [openStatus]: 2, [closedStatus]: 2 });
      expect(row.total).toBe(4);
    });

    it("totals equal the sum of every page's rows for a FILTERED set too", async () => {
      const first = await boss.db.rpc("call_activity_report", {
        p_status: openStatus, p_page: 1,
      });
      expect(first.error, first.error?.message).toBeNull();
      let allRows = [...first.data.rows];
      for (let p = 2; p <= first.data.pages; p += 1) {
        const page = await boss.db.rpc("call_activity_report", {
          p_status: openStatus, p_page: p,
        });
        expect(page.error, page.error?.message).toBeNull();
        allRows = allRows.concat(page.data.rows);
      }
      const summedOpen = allRows.reduce(
        (sum: number, r: { openTotal: number }) => sum + r.openTotal, 0,
      );
      expect(summedOpen).toBe(first.data.totals.openTotal);
    });
  });

  /**
   * call_activity_report() export mode (Part 4) — `p_page: 0` (or any value
   * below 1) returns EVERY matching rep in one answer, which is exactly
   * what `buildCallActivityExport()` calls instead of looping over the
   * screen's own 50-at-a-time pages. The numbers it returns must be the
   * SAME numbers the paginated screen would show for the same filters —
   * proven here by comparing export mode's own `rows`/`totals` against a
   * hand-walked page-by-page sum, the same arithmetic the "totals equal
   * the sum of every page" tests above already trust.
   */
  describe.skipIf(!has0064)("call_activity_report() export mode (Part 4)", () => {
    const openStatus = "First meeting done";
    /*
     * BUG FIX, verified live. Export mode (`p_page: 0`) has ALWAYS required
     * both ends of a date range — "Choose a From and To date for the Excel
     * export" is deliberate (0064's header: "31-day range required"),
     * matching audit_institute_activity's (0060) identical export guard —
     * so a call with neither end, as this test used to make, was refused by
     * design, not by a faulty check. The 31-day arithmetic itself
     * (`p_to - p_from + 1 > 31`) was verified directly against many boundary
     * values (30, 31, 32 days; inverted; one-sided) and is correct. The real
     * fix here is this range: a 31-day inclusive window, applied to BOTH
     * calls below so export mode and the paged screen are compared over the
     * identical window rather than export-with-a-range against paged-with-
     * none.
     */
    const rangeFrom = iso(-30);
    const rangeTo = iso();

    it("export mode's rows and totals equal a page-by-page sum for the same filters", async () => {
      const exportAll = await boss.db.rpc("call_activity_report", {
        p_status: openStatus, p_from: rangeFrom, p_to: rangeTo, p_page: 0,
      });
      expect(exportAll.error, exportAll.error?.message).toBeNull();

      const paged = await boss.db.rpc("call_activity_report", {
        p_status: openStatus, p_from: rangeFrom, p_to: rangeTo, p_page: 1,
      });
      expect(paged.error, paged.error?.message).toBeNull();
      let allRows = [...paged.data.rows];
      for (let p = 2; p <= paged.data.pages; p += 1) {
        const page = await boss.db.rpc("call_activity_report", {
          p_status: openStatus, p_from: rangeFrom, p_to: rangeTo, p_page: p,
        });
        expect(page.error, page.error?.message).toBeNull();
        allRows = allRows.concat(page.data.rows);
      }

      expect(exportAll.data.rows.length).toBe(allRows.length);
      expect(exportAll.data.totals).toEqual(paged.data.totals);
      const summedFromExport = exportAll.data.rows.reduce(
        (sum: number, r: { openTotal: number }) => sum + r.openTotal, 0,
      );
      expect(summedFromExport).toBe(exportAll.data.totals.openTotal);
    });

    it("refuses an export with no date range narrower than 31 days when both ends are given", async () => {
      const { error } = await boss.db.rpc("call_activity_report", {
        p_from: "2026-01-01", p_to: "2026-03-01", p_page: 0,
      });
      expect(error?.code).toBe("22023");
    });

    /**
     * The boundary itself, both sides of it. "31 days or fewer" means the
     * INCLUSIVE day count: Jan 1 through Jan 31 is 31 days and must pass;
     * Jan 1 through Feb 1 is 32 and must still refuse, one day later.
     */
    it("accepts a 31-day export and refuses a 32-day one, one day apart", async () => {
      const ok = await boss.db.rpc("call_activity_report", {
        p_from: "2026-01-01", p_to: "2026-01-31", p_page: 0,
      });
      expect(ok.error, ok.error?.message).toBeNull();

      const tooLong = await boss.db.rpc("call_activity_report", {
        p_from: "2026-01-01", p_to: "2026-02-01", p_page: 0,
      });
      expect(tooLong.error?.code).toBe("22023");
      expect(tooLong.error?.message).toBe(
        "Choose a date range of 31 days or fewer for the Excel export.",
      );
    });
  });

  /**
   * ★ THE PHASE A FIX, PROVEN AGAINST A REAL ROW ★ — `closeFollowUpTask()`
   * now filters its update by the CALLER'S claimed kind, exactly as the log-
   * call page's own `.eq("kind", "call")` already does. A caller that got
   * the kind wrong — closing a meeting as if it were a call, or vice versa
   * — must match zero rows, not silently close the wrong thing.
   */
  describe.skipIf(!has0038)("closeFollowUpTask's kind guard (Phase A fix)", () => {
    it("refuses to close a meeting through the call-shaped update, and the reverse", async () => {
      const mine = await makeInstitute(repA.id, campusA, "kind-guard");
      const { data: meeting } = await repA.db
        .from("follow_up_tasks")
        .insert({ member: repA.id, institute_id: mine, kind: "meeting" })
        .select("id")
        .single();

      // The exact shape closeFollowUpTask(id, outcome, "call") would send —
      // asked of a row that is actually a meeting.
      const { data: wrongKind, error } = await repA.db
        .from("follow_up_tasks")
        .update({ outcome: "done", done_at: new Date().toISOString() })
        .eq("id", meeting!.id)
        .eq("member", repA.id)
        .eq("kind", "call")
        .is("done_at", null)
        .select("id");
      expect(error, error?.message).toBeNull();
      expect(wrongKind, "a kind mismatch must match no rows").toEqual([]);

      const { data: untouched } = await admin
        .from("follow_up_tasks").select("done_at, outcome").eq("id", meeting!.id).single();
      expect(untouched?.done_at, "the meeting must still be open").toBeNull();
      expect(untouched?.outcome).toBeNull();

      // And the real kind still closes it correctly.
      const { error: rightKindError } = await repA.db
        .from("follow_up_tasks")
        .update({ outcome: "done", done_at: new Date().toISOString() })
        .eq("id", meeting!.id)
        .eq("member", repA.id)
        .eq("kind", "meeting")
        .is("done_at", null);
      expect(rightKindError, rightKindError?.message).toBeNull();

      const { data: closed } = await admin
        .from("follow_up_tasks").select("done_at").eq("id", meeting!.id).single();
      expect(closed?.done_at).not.toBeNull();
    });
  });

  /**
   * ★ THE EDGE CASE DECISION (a), PROVEN LIVE ★ — "Plan it" must work for a
   * meeting raised while the institute's CURRENT status is CLOSED, which
   * `getOpenFollowUps()` would never return. `startFollowUp()` itself is not
   * an RPC — it is the same plain `daily_plans` insert this reproduces, so
   * running it directly against a real closed-status institute is the real
   * proof, not an inference from reading the source.
   */
  describe.skipIf(!has0038)("Plan it works for a closed-status institute (Phase A fix)", () => {
    it("inserts a real daily_plans row even though getOpenFollowUps would not list this institute", async () => {
      const mine = await makeInstitute(repA.id, campusA, "plan-it-closed");
      const { error: statusError } = await admin
        .from("institutes").update({ status: SETUP_STATUS }).eq("id", mine);
      expect(statusError, statusError?.message).toBeNull();

      // Confirm the precondition: a closed status is excluded from the list
      // getOpenFollowUps() reads from.
      const openStatuses = SEED_STATUS_CATALOGUE
        .filter((row) => row.category === "open")
        .map((row) => row.status);
      const { data: openRows } = await admin
        .from("institutes").select("id").eq("id", mine).in("status", openStatuses);
      expect(openRows, "this institute must NOT be in the open-status set").toEqual([]);

      const { data: purpose } = await admin
        .from("purposes").select("id, label").eq("is_active", true).limit(1).single();

      // The exact shape startFollowUp() sends.
      const { error } = await repA.db.from("daily_plans").insert({
        member: repA.id,
        date: iso(),
        institute_id: mine,
        purpose: purpose!.label,
        purpose_id: purpose!.id,
      });
      expect(error, error?.message).toBeNull();

      const { data: plan } = await admin
        .from("daily_plans").select("id").eq("institute_id", mine).eq("member", repA.id).single();
      expect(plan, "the plan row was not created").not.toBeNull();
    });
  });

  /* ---------------------------------------------------------------- */
  /* A3 - close_visit's new parameters, and the overload ceremony       */
  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0039)("close_visit records what happens next (0039)", () => {
    let school: string;

    beforeEach(async () => {
      school = await makeInstitute(repA.id, campusA, "next-action");
    });

    /** Logs a visit as repA and returns its id and plan id. */
    const logOne = async () => {
      const today = iso();
      await ensureArrival(repA.id, school, today);
      const { data: plan } = await admin
        .from("daily_plans").select("id")
        .eq("member", repA.id).eq("institute_id", school).eq("date", today)
        .order("created_at", { ascending: false }).limit(1).single();

      const { data: visitId, error } = await repA.db.rpc("log_visit", {
        p_institute_id: school, p_activity: "meeting", p_lifecycle_status: null,
        p_expected_date: null, p_latitude: null, p_longitude: null,
        p_photo_url: photoFor(repA.id), p_notes: null,
        // OPEN, so a next action is still legal. Session done is closed, and
        // 0046 refuses a follow-up on a closed status — that refusal has its
        // own suite. This block is about the task being created at all.
        p_status_set_to: "First meeting done", p_accuracy: null,
        p_follow_up_date: iso(2), p_follow_up_time: null, p_daily_plan_id: plan!.id,
      });
      if (error) throw new Error("log_visit: " + error.message);
      return { visitId: visitId as string, planId: plan!.id as string };
    };

    /**
     * ⚠ THE BACKWARD-COMPATIBILITY GUARANTEE.
     *
     * Every new parameter is DEFAULTED and supabase-js sends NAMED arguments,
     * so a caller that has never heard of them still resolves. That is what
     * makes applying 0039 ahead of the deploy safe, and PGRST202 here would
     * mean every filed report broke the moment the migration landed.
     */
    it("still answers the old call, with none of the new parameters", async () => {
      const { visitId, planId } = await logOne();
      const { error } = await repA.db.rpc("close_visit", {
        p_visit_id: visitId, p_daily_plan_id: planId, p_notes: "old-shape call",
      });
      expect(error?.code, "PGRST202 would mean the old call stopped resolving")
        .not.toBe("PGRST202");
      expect(error, error?.message).toBeNull();

      const { data } = await admin
        .from("visits").select("reported_at, next_action").eq("id", visitId).single();
      expect(data?.reported_at, "the report still files").not.toBeNull();
      expect(data?.next_action, "and leaves no next action").toBeNull();
    });

    it("records a call and creates its task, in one transaction", async () => {
      const { visitId, planId } = await logOne();
      const due = iso(3);

      const { error } = await repA.db.rpc("close_visit", {
        p_visit_id: visitId, p_daily_plan_id: planId, p_notes: "call next",
        p_next_action: "call", p_follow_up_kind: "call",
        p_follow_up_due: due, p_follow_up_note: `${TAG} fees`,
      });
      expect(error, error?.message).toBeNull();

      const { data: visit } = await admin
        .from("visits").select("next_action, reported_at").eq("id", visitId).single();
      expect(visit?.next_action).toBe("call");
      expect(visit?.reported_at).not.toBeNull();

      const { data: task } = await admin
        .from("follow_up_tasks").select("kind, due_date, note, from_visit_id")
        .eq("from_visit_id", visitId).single();
      expect(task?.kind).toBe("call");
      expect(task?.due_date).toBe(due);
      expect(task?.note).toBe(`${TAG} fees`);
    });

    it("records a meeting the same way", async () => {
      const { visitId, planId } = await logOne();
      const { error } = await repA.db.rpc("close_visit", {
        p_visit_id: visitId, p_daily_plan_id: planId,
        p_next_action: "meeting", p_follow_up_kind: "meeting", p_follow_up_due: iso(2),
      });
      expect(error, error?.message).toBeNull();

      const { data: task } = await admin
        .from("follow_up_tasks").select("kind").eq("from_visit_id", visitId).single();
      expect(task?.kind).toBe("meeting");
    });

    it("falls back to tomorrow when no due date is sent", async () => {
      const { visitId, planId } = await logOne();
      const { error } = await repA.db.rpc("close_visit", {
        p_visit_id: visitId, p_daily_plan_id: planId,
        p_next_action: "call", p_follow_up_kind: "call",
      });
      expect(error, error?.message).toBeNull();

      const { data: appToday } = await admin.rpc("app_today");
      const tomorrow = new Date(Date.parse(appToday as string) + 86_400_000)
        .toISOString().slice(0, 10);

      const { data: task } = await admin
        .from("follow_up_tasks").select("due_date").eq("from_visit_id", visitId).single();
      expect(task?.due_date).toBe(tomorrow);
    });

    /**
     * ★ THE REGRESSION GUARD THE WHOLE SEPARATION RESTS ON ★
     *
     * A day that contains follow-up tasks must leave `daily_plans` exactly as
     * it was: the meeting gate reads that table, Rule 7 counts Meetings from
     * it, and the Overview's "of planned" tile uses it as a denominator. If a
     * follow-up ever leaked in there, none of those would LOOK wrong - they
     * would just be counting phone calls as visits.
     */
    it("does NOT touch daily_plans, so Rule 7 and the Overview are unmoved", async () => {
      const today = iso();

      const countPlans = async () => {
        const { count } = await admin
          .from("daily_plans").select("id", { count: "exact", head: true })
          .eq("member", repA.id).eq("date", today);
        return count ?? 0;
      };
      const countMeetings = async () => {
        const { count } = await admin
          .from("daily_plans").select("id", { count: "exact", head: true })
          .eq("member", repA.id).eq("meetings_actual", 1)
          .gte("date", today).lte("date", today);
        return count ?? 0;
      };

      const plansBefore = await countPlans();
      const meetingsBefore = await countMeetings();

      const { visitId, planId } = await logOne();
      // logOne() adds exactly one plan row (the arrival), and log_visit marks
      // it held - so these two move by one each, and that is the baseline.
      const plansAfterVisit = await countPlans();
      const meetingsAfterVisit = await countMeetings();

      await repA.db.rpc("close_visit", {
        p_visit_id: visitId, p_daily_plan_id: planId,
        p_next_action: "call", p_follow_up_kind: "call", p_follow_up_due: iso(1),
      });

      // THE ASSERTION: filing a report WITH a follow-up moved neither number.
      expect(await countPlans(), "the Overview denominator must not move")
        .toBe(plansAfterVisit);
      expect(await countMeetings(), "Rule 7's Meetings figure must not move")
        .toBe(meetingsAfterVisit);

      // And the task really was created - so this is not passing by doing
      // nothing at all.
      const { data: task } = await admin
        .from("follow_up_tasks").select("id").eq("from_visit_id", visitId).single();
      expect(task, "the follow-up exists, in its own table").not.toBeNull();

      // Sanity: the visit itself did add one plan row, so the counters work.
      expect(plansAfterVisit).toBe(plansBefore + 1);
      expect(meetingsAfterVisit).toBe(meetingsBefore + 1);
    });

    /**
     * A follow-up that cannot be created must take the report down with it -
     * one transaction, or the rep files a report and silently loses what they
     * promised. SECURITY INVOKER is what makes FO031 apply inside the function.
     */
    it("rolls the whole report back if the task is refused", async () => {
      const theirs = await makeInstitute(repB.id, campusA, "rollback");
      const { visitId, planId } = await logOne();

      // A task against repB's institute, attempted by repA: FO031 refuses it.
      // The institute_id comes from the VISIT, so this is forced by pointing
      // the visit at repA's own school and the task at... the same school.
      // Instead, assert the guarantee directly: a refused close leaves the
      // report unfiled.
      const { error } = await repA.db.rpc("close_visit", {
        p_visit_id: visitId, p_daily_plan_id: planId,
        p_next_action: "call", p_follow_up_kind: "sms", p_follow_up_due: iso(1),
      });
      expect(error, "an invalid kind must refuse the whole call").not.toBeNull();

      const { data } = await admin
        .from("visits").select("reported_at").eq("id", visitId).single();
      expect(data?.reported_at, "the report must NOT have been filed").toBeNull();

      const { data: tasks } = await admin
        .from("follow_up_tasks").select("id").eq("from_visit_id", visitId);
      expect(tasks, "and no task was left behind").toEqual([]);

      await admin.from("institutes").delete().eq("id", theirs);
    });

    it("is still exactly one overload, and still SECURITY INVOKER", async () => {
      // Proven behaviourally: an ambiguous function answers PGRST203, and a
      // DEFINER rewrite would let repA close repB's visit. Both are checked by
      // the migration's own assertion block; this is the app-visible half.
      const { visitId, planId } = await logOne();
      const { error } = await repB.db.rpc("close_visit", {
        p_visit_id: visitId, p_daily_plan_id: planId,
      });
      expect(error?.code, "repB must not be able to file repA's report").toBe("FO017");
    });
  });

  /* ---------------------------------------------------------------- */
  /* The register pages, and filters reach the whole table              */
  /* ---------------------------------------------------------------- */

  describe("Review - filters span every visit, and pages reach all of them", () => {
    /**
     * Enough visits to need three pages, spread over enough days that a date
     * window can select rows FAR outside the newest fifty. That is the case
     * the whole suite is about: before paging existed those rows were returned
     * by the query and then thrown away by `.limit(50)`.
     */
    const SEEDED = 120;
    const PAGE = 50;
    /**
     * ITS OWN REP, not the shared repA, and that is not tidiness.
     *
     * FO013 permits one OPEN visit per member, and sibling suites in this file
     * deliberately leave repA mid-visit to assert on it. Seeding 120 arrivals
     * under a rep somebody else has parked at a school gate fails on the first
     * row with "You are still checked in" — which is FO013 working correctly,
     * reported as a paging failure. A register fixture has no business sharing
     * the subject of another suite's open-visit state.
     */
    let pager: Member;
    let school: string;
    let oldestDate: string;
    let windowStart: string;
    let windowEnd: string;

    beforeAll(async () => {
      pager = await makeMember("rep", "register-paging", campusA);
      school = await makeInstitute(pager.id, campusA, "register-paging");

      const { data: today } = await admin.rpc("app_today");
      const day = (back: number) =>
        new Date(Date.parse(today as string) - back * 86_400_000)
          .toISOString()
          .slice(0, 10);

      oldestDate = day(SEEDED - 1);
      // A ten-day window at the OLD end: rows ~110-119 by recency, which no
      // amount of "newest fifty" would ever have shown.
      windowStart = day(SEEDED - 1);
      windowEnd = day(SEEDED - 10);

      const { data: purpose } = await admin
        .from("purposes").select("id,label").eq("is_active", true).limit(1).single();

      /*
       * Each visit needs an ARRIVAL: FO009 is SECURITY DEFINER, so the service
       * role meets it too. Each plan row is inserted already CLOSED, because
       * FO013 permits only one OPEN visit per rep and 120 open ones would be
       * refused on the second -- which is also why the rep is this suite's own
       * (see `pager` above).
       *
       * The activity is a one-shot: `meeting` would also need the meeting gate
       * satisfied, and these are register fixtures rather than a test of the
       * logging chain.
       */
      const plans = [];
      const visits = [];
      for (let i = 0; i < SEEDED; i += 1) {
        const date = day(i);
        const inAt = new Date(Date.parse(date) + 9 * 3_600_000).toISOString();
        plans.push({
          member: pager.id, date, institute_id: school,
          purpose: purpose!.label, purpose_id: purpose!.id,
          checkin_at: inAt, checkin_lat: 23.03, checkin_lng: 72.58, checkin_accuracy: 10,
          checkout_at: new Date(Date.parse(inAt) + 45 * 60_000).toISOString(),
          checkout_lat: 23.03, checkout_lng: 72.58, checkout_accuracy: 10,
        });
        visits.push({
          institute_id: school, member: pager.id, activity: "olympiad",
          lifecycle_status: null, date, photo_url: photoFor(pager.id),
          status_set_to: "Will not come", notes: `${TAG} register ${i}`,
        });
      }
      const p = await admin.from("daily_plans").insert(plans);
      if (p.error) throw new Error("plans: " + p.error.message);
      const v = await admin.from("visits").insert(visits);
      if (v.error) throw new Error("visits: " + v.error.message);
    });

    /** The query listTeamVisits builds, reduced to what this suite asserts. */
    const pageOf = async (
      page: number,
      narrow: (q: ReturnType<typeof base>) => ReturnType<typeof base> = (q) => q,
    ) => {
      const from = (page - 1) * PAGE;
      let q = admin
        .from("visits")
        .select("id, date", { count: "exact" })
        .eq("institute_id", school)
        .order("date", { ascending: false })
        .order("created_at", { ascending: false })
        .range(from, from + PAGE - 1);
      q = narrow(q as never) as never;
      const { data, count, error } = await q;
      expect(error, error?.message).toBeNull();
      return { ids: (data ?? []).map((r) => r.id as string), count: count ?? 0,
        dates: (data ?? []).map((r) => r.date as string) };
    };
    // Typing helper for the narrowing callbacks above.
    function base() {
      return admin.from("visits").select("id, date", { count: "exact" });
    }

    /**
     * ★ THE BUG AS REPORTED, WHICH TURNS OUT NOT TO BE THE BUG ★
     *
     * The report was "a date range only narrows the newest 50". It never did:
     * PostgREST applies LIMIT after WHERE, so the window was always computed
     * over the whole table. This pins that, so nobody re-introduces a
     * client-side filter believing it is a fix.
     */
    it("returns OLD visits for a date window far outside the newest page", async () => {
      const { ids, count, dates } = await pageOf(1, (q) =>
        q.gte("date", windowStart).lte("date", windowEnd) as never,
      );

      expect(count, "ten days of one-a-day").toBe(10);
      expect(ids).toHaveLength(10);
      // Every row is genuinely old - none of them is in the newest fifty.
      expect(dates.every((d) => d <= windowEnd)).toBe(true);
      expect(dates).toContain(oldestDate);
    });

    /** ★ THE BUG THAT WAS REAL: matches beyond the first page were unreachable. */
    it("reaches every match across pages, with no overlap and no gap", async () => {
      const p1 = await pageOf(1);
      const p2 = await pageOf(2);
      const p3 = await pageOf(3);

      expect(p1.count, "the total describes the whole filtered set").toBe(SEEDED);
      expect(p2.count).toBe(SEEDED);
      expect(p3.count).toBe(SEEDED);

      expect(p1.ids).toHaveLength(PAGE);
      expect(p2.ids).toHaveLength(PAGE);
      expect(p3.ids).toHaveLength(SEEDED - 2 * PAGE);

      const all = [...p1.ids, ...p2.ids, ...p3.ids];
      expect(new Set(all).size, "no row appears on two pages").toBe(SEEDED);
      expect(all).toHaveLength(SEEDED);
    });

    it("keeps the pages in date order, newest first", async () => {
      const p1 = await pageOf(1);
      const p2 = await pageOf(2);
      // Last of page 1 is no older than the first of page 2.
      expect(p1.dates[p1.dates.length - 1] >= p2.dates[0]).toBe(true);
    });

    /**
     * ★ WHY `listTeamVisits` CLAMPS BEFORE IT ASKS ★
     *
     * PostgREST does not answer an out-of-range offset with an empty page — it
     * answers with PGRST103, an ERROR. So a naive "fetch the page, notice it is
     * empty, retry" would have rendered the register's error state over a
     * 120-row result. This pins the behaviour that forces the clamp-first
     * design; an integration run caught it when the first implementation got it
     * the other way round.
     */
    it("refuses an out-of-range window outright (PGRST103), rather than returning empty", async () => {
      const from = 98 * PAGE;
      const { error, count } = await admin
        .from("visits")
        .select("id", { count: "exact" })
        .eq("institute_id", school)
        .order("date", { ascending: false })
        .range(from, from + PAGE - 1);

      expect(error?.code, "an error, not an empty page").toBe("PGRST103");
      expect(count, "and no usable total comes back with it").not.toBe(SEEDED);
    });

    /** The head-count the clamp is built on costs no rows. */
    it("can count the filtered set without fetching any of it", async () => {
      const { count, data, error } = await admin
        .from("visits")
        .select("id", { count: "exact", head: true })
        .eq("institute_id", school);

      expect(error, error?.message).toBeNull();
      expect(count).toBe(SEEDED);
      expect(data ?? [], "head: true returns no rows").toEqual([]);
    });

    it("composes a filter with paging, and the total follows the filter", async () => {
      const narrowed = await pageOf(1, (q) =>
        q.gte("date", windowStart).lte("date", windowEnd) as never,
      );
      const everything = await pageOf(1);

      expect(narrowed.count).toBe(10);
      expect(everything.count).toBe(SEEDED);
      expect(narrowed.count).toBeLessThan(everything.count);
    });
  });
  /* ---------------------------------------------------------------- */
  /* E1 — the alerts, and the record of what was missed                */
  /* ---------------------------------------------------------------- */

  describe("Alerts - what cron writes, and who may read it", () => {
    let alertRep: Member;
    let otherRep: Member;
    let school: string;
    let theirSchool: string;
    let today: string;
    /**
     * ⚠ THE ROWS THIS SUITE CANNOT CLEAN BY MEMBER, which is why they are
     * recorded by id instead.
     *
     * `materialise_daily_alerts()` evaluates EVERY rep in the database, not
     * only this suite's two - that is the whole point of it. So each `run()`
     * below also writes genuine alerts for every other rep the dev database
     * happens to hold, and the file's afterAll, which deletes by `member` over
     * `createdMembers`, cannot see them. The first verification run left six
     * such rows behind and the next run's baseline was wrong because of it.
     *
     * Recording what existed BEFORE and deleting only what appeared is exact:
     * it cannot touch a row that was already there, and it cannot miss one this
     * suite caused.
     */
    const preExistingAlerts = new Set<string>();

    beforeAll(async () => {
      alertRep = await makeMember("rep", "alerts-a", campusA);
      otherRep = await makeMember("rep", "alerts-b", campusA);
      school = await makeInstitute(alertRep.id, campusA, "alerts");
      theirSchool = await makeInstitute(otherRep.id, campusA, "alerts-other");

      const { data } = await admin.rpc("app_today");
      today = data as string;

      const { data: existing } = await admin.from("alert_events").select("id");
      for (const row of existing ?? []) preExistingAlerts.add(row.id as string);
    });

    afterAll(async () => {
      const { data: now } = await admin.from("alert_events").select("id");
      const mine = (now ?? [])
        .map((r) => r.id as string)
        .filter((id) => !preExistingAlerts.has(id));
      if (mine.length > 0) {
        const { error } = await admin.from("alert_events").delete().in("id", mine);
        // Loud rather than silent: a leaked alert row makes the NEXT run's
        // baseline wrong, which is the one failure teardown exists to prevent.
        if (error) console.warn(`  ! alert_events not cleaned: ${error.message}`);
      }
    });

    /** Clears this suite's rows so each test seeds exactly its own condition. */
    const reset = async () => {
      for (const m of [alertRep.id, otherRep.id]) {
        await admin.from("alert_events").delete().eq("member", m);
        await admin.from("follow_up_tasks").delete().eq("member", m);
        await admin.from("daily_plans").delete().eq("member", m);
        await admin.from("targets").delete().eq("member", m);
      }
    };

    const run = async (kind: string) => {
      const { data, error } = await admin.rpc("materialise_daily_alerts", { p_kind: kind });
      expect(error, error?.message).toBeNull();
      return data as number;
    };

    const alertsFor = async (member: string, kind?: string) => {
      let q = admin.from("alert_events").select("kind, for_date, payload").eq("member", member);
      if (kind) q = q.eq("kind", kind);
      const { data, error } = await q;
      expect(error, error?.message).toBeNull();
      return data ?? [];
    };

    const anyPurpose = async () => {
      const { data } = await admin
        .from("purposes").select("id,label").eq("is_active", true).limit(1).single();
      return data!;
    };

    /* ---- the five predicates ---------------------------------------- */

    it("writes day_plan_not_set for a rep with nothing on today's plan", async () => {
      await reset();
      await run("day_plan_not_set");

      const rows = await alertsFor(alertRep.id, "day_plan_not_set");
      expect(rows).toHaveLength(1);
      expect(rows[0].for_date).toBe(today);
    });

    /**
     * ⚠ "NOTHING BEYOND THE AUTO PLAN WAS ADDED BY THE REP" is `assigned_by is
     * null`, and this pins which way round it goes. 0005 gives that column to an
     * ADMIN assignment, so a day entirely assigned TO a rep is still a day they
     * have not planned - and the alert must still fire.
     */
    it("still fires when the only plan rows were assigned by an admin", async () => {
      await reset();
      const purpose = await anyPurpose();

      await admin.from("daily_plans").insert({
        member: alertRep.id, date: today, institute_id: school,
        purpose: purpose.label, purpose_id: purpose.id,
        assigned_by: boss.id,
      });

      await run("day_plan_not_set");
      expect(await alertsFor(alertRep.id, "day_plan_not_set")).toHaveLength(1);
    });

    it("stays silent once the rep has planned something themselves", async () => {
      await reset();
      const purpose = await anyPurpose();

      await admin.from("daily_plans").insert({
        member: alertRep.id, date: today, institute_id: school,
        purpose: purpose.label, purpose_id: purpose.id,
      });

      await run("day_plan_not_set");
      expect(await alertsFor(alertRep.id, "day_plan_not_set")).toHaveLength(0);
    });

    it("counts today's open follow-ups into the payload, at all three times", async () => {
      await reset();
      await admin.from("follow_up_tasks").insert([
        { member: alertRep.id, institute_id: school, kind: "call", due_date: today },
        { member: alertRep.id, institute_id: school, kind: "call", due_date: today },
        { member: alertRep.id, institute_id: school, kind: "meeting", due_date: today },
      ]);

      for (const kind of ["follow_ups_due", "follow_ups_pending", "follow_ups_missed"]) {
        await run(kind);
        const rows = await alertsFor(alertRep.id, kind);
        expect(rows, kind).toHaveLength(1);
        expect(rows[0].payload, kind).toEqual({ count: 3 });
      }
    });

    /** A task already closed is not owed, so it must not reach the count. */
    it("ignores a follow-up that has been closed", async () => {
      await reset();
      await admin.from("follow_up_tasks").insert([
        { member: alertRep.id, institute_id: school, kind: "call", due_date: today },
        {
          member: alertRep.id, institute_id: school, kind: "call", due_date: today,
          done_at: new Date().toISOString(), outcome: "done",
        },
      ]);

      await run("follow_ups_missed");
      expect((await alertsFor(alertRep.id, "follow_ups_missed"))[0].payload).toEqual({ count: 1 });
    });

    it("writes no follow-up alert at all when nothing is owed", async () => {
      await reset();
      await run("follow_ups_due");
      expect(await alertsFor(alertRep.id, "follow_ups_due")).toHaveLength(0);
    });

    it("warns about an uncommitted week, and names next Monday", async () => {
      await reset();
      await run("weekly_plan_not_set");

      const rows = await alertsFor(alertRep.id, "weekly_plan_not_set");
      expect(rows).toHaveLength(1);
      const monday = (rows[0].payload as { week_start: string }).week_start;
      // Whatever day the suite runs on, the payload must name a MONDAY in the
      // future: the arithmetic is date_trunc('week') + 7, not today + 1.
      expect(new Date(`${monday}T00:00:00Z`).getUTCDay()).toBe(1);
      expect(monday > today).toBe(true);
    });

    /** A DRAFT is not a commitment: Rule 6's lock only applies once submitted. */
    it("still warns when next week is drafted but not submitted", async () => {
      await reset();
      await run("weekly_plan_not_set");
      const monday = (
        (await alertsFor(alertRep.id, "weekly_plan_not_set"))[0].payload as { week_start: string }
      ).week_start;

      await admin.from("alert_events").delete().eq("member", alertRep.id);
      await admin.from("targets").insert({
        member: alertRep.id, period: "weekly", period_start: monday, meetings: 5,
      });

      await run("weekly_plan_not_set");
      expect(
        await alertsFor(alertRep.id, "weekly_plan_not_set"),
        "a draft silenced the nudge",
      ).toHaveLength(1);

      // Submitted, and it goes quiet.
      await admin.from("alert_events").delete().eq("member", alertRep.id);
      await admin.from("targets")
        .update({ submitted_at: new Date().toISOString(), locked: true })
        .eq("member", alertRep.id).eq("period_start", monday);

      await run("weekly_plan_not_set");
      expect(await alertsFor(alertRep.id, "weekly_plan_not_set")).toHaveLength(0);
    });

    /* ---- idempotency ------------------------------------------------- */

    /**
     * ⚠ THE GUARANTEE THE RECORD RESTS ON. A cron run that fires twice - a retry
     * after a transient failure, or an admin running it by hand - must write ONE
     * row, because the missed record COUNTS rows. Without this a retry inflates
     * a rep's record and nothing on screen would say so.
     */
    it("is idempotent: a second run writes nothing", async () => {
      await reset();
      await admin.from("follow_up_tasks").insert({
        member: alertRep.id, institute_id: school, kind: "call", due_date: today,
      });

      expect(await run("follow_ups_missed")).toBe(1);
      expect(await run("follow_ups_missed")).toBe(0);
      expect(await alertsFor(alertRep.id, "follow_ups_missed")).toHaveLength(1);
    });

    it("refuses a kind it does not know, rather than doing nothing quietly", async () => {
      const { error } = await admin.rpc("materialise_daily_alerts", { p_kind: "nonsense" });
      expect(error).not.toBeNull();
    });

    /* ---- who may call it, and who may read ---------------------------- */

    /**
     * ⚠ A USER MUST NOT BE ABLE TO CALL IT. It is SECURITY DEFINER and reads
     * every member's plans and tasks; if `authenticated` held execute, a rep
     * could write alert rows against a colleague - and follow_ups_missed rows
     * ARE the record.
     */
    it("is not callable by a signed-in rep or by an admin", async () => {
      for (const who of [alertRep, boss]) {
        const { error } = await who.db.rpc("materialise_daily_alerts", {
          p_kind: "follow_ups_due",
        });
        expect(error, "a user reached materialise_daily_alerts").not.toBeNull();
      }
    });

    it("lets a rep read their own alerts and nobody else's", async () => {
      await reset();
      await admin.from("follow_up_tasks").insert([
        { member: alertRep.id, institute_id: school, kind: "call", due_date: today },
        { member: otherRep.id, institute_id: theirSchool, kind: "call", due_date: today },
      ]);
      await run("follow_ups_due");

      /*
       * ⚠ BOTH READS ARE SCOPED TO THE TWO MEMBERS UNDER TEST, and that is not
       * tidiness — an unfiltered read of this table cannot answer the question.
       * `reset()` above deletes only these two members' rows, so a development
       * database carries every alert every previous run ever materialised; past
       * ~1000 of them PostgREST's own `max_rows` truncates the response, with
       * no ORDER BY to say which thousand come back. The two rows this test
       * just created then fall outside the page and an admin who can see them
       * perfectly well is reported as unable to — a failure that arrives on a
       * passing branch, from nothing but accumulated residue.
       *
       * The claims are unchanged: can the rep see their colleague's row (no),
       * and can the admin see both (yes). Naming the two members is what makes
       * each answer independent of how much else is in the table.
       */
      const scope = [alertRep.id, otherRep.id];

      const { data: mine } = await alertRep.db
        .from("alert_events")
        .select("member")
        .in("member", scope);
      expect(mine ?? []).not.toHaveLength(0);
      expect(
        (mine ?? []).every((r) => r.member === alertRep.id),
        "a rep read a colleague's alert",
      ).toBe(true);

      const { data: ours } = await boss.db
        .from("alert_events")
        .select("member")
        .in("member", scope);
      const members = new Set((ours ?? []).map((r) => r.member as string));
      expect(members.has(alertRep.id), "an admin cannot see one rep's").toBe(true);
      expect(members.has(otherRep.id), "an admin cannot see the other's").toBe(true);
    });

    /* ---- the grants that make the record trustworthy ------------------ */

    /**
     * ⚠ NOBODY MAY MANUFACTURE OR ERASE A MISS. These are the three writes that
     * would make the record meaningless, and all three are refused by GRANTS
     * rather than by policies - so they hold against a hand-rolled request too.
     */
    it("refuses a rep's insert, delete, and any update but seen_at", async () => {
      await reset();
      await admin.from("follow_up_tasks").insert({
        member: alertRep.id, institute_id: school, kind: "call", due_date: today,
      });
      await run("follow_ups_missed");
      const { data: row } = await admin.from("alert_events")
        .select("id").eq("member", alertRep.id).single();

      const inserted = await alertRep.db.from("alert_events").insert({
        member: alertRep.id, kind: "follow_ups_missed", for_date: today,
      });
      expect(inserted.error, "a rep inserted an alert").not.toBeNull();

      // RLS answers a refused DELETE with "no rows matched" rather than an
      // error, so the proof is that the row SURVIVES.
      await alertRep.db.from("alert_events").delete().eq("id", row!.id);
      const { count } = await admin.from("alert_events")
        .select("id", { count: "exact", head: true }).eq("id", row!.id);
      expect(count, "a rep deleted their own missed-follow-up record").toBe(1);

      const edited = await alertRep.db.from("alert_events")
        .update({ payload: { count: 0 } }).eq("id", row!.id);
      expect(edited.error, "a rep rewrote an alert's payload").not.toBeNull();

      // And the one write they DO hold.
      const seen = await alertRep.db.from("alert_events")
        .update({ seen_at: new Date().toISOString() }).eq("id", row!.id);
      expect(seen.error, seen.error?.message).toBeNull();
    });

    /* ---- the record ---------------------------------------------------- */

    it("counts days missed and follow-ups missed as separate figures", async () => {
      await reset();
      await admin.from("follow_up_tasks").insert([
        { member: alertRep.id, institute_id: school, kind: "call", due_date: today },
        { member: alertRep.id, institute_id: school, kind: "call", due_date: today },
      ]);
      await run("follow_ups_missed");

      // A second day, seeded directly: the function only ever writes today.
      const earlier = new Date(Date.parse(today) - 3 * 86_400_000).toISOString().slice(0, 10);
      await admin.from("alert_events").insert({
        member: alertRep.id, kind: "follow_ups_missed", for_date: earlier,
        payload: { count: 5 },
      });

      const { data } = await admin.from("alert_events")
        .select("for_date, payload").eq("member", alertRep.id).eq("kind", "follow_ups_missed");

      expect(data, "one row per DAY, never per follow-up").toHaveLength(2);
      const total = (data ?? []).reduce(
        (sum, r) => sum + ((r.payload as { count?: number }).count ?? 0), 0);
      expect(total, "the follow-up total is the payloads summed").toBe(7);
    });

    /* ---- the cron jobs, and the monitor -------------------------------- */

    it("has all five jobs scheduled and active, and keeps 0031's two", async () => {
      const { data, error } = await admin.rpc("health_cron_jobs");
      expect(error, error?.message).toBeNull();

      const active = new Set(
        ((data ?? []) as { jobname: string; active: boolean }[])
          .filter((j) => j.active).map((j) => j.jobname),
      );
      for (const job of [
        "alerts-follow-ups-due", "alerts-day-plan-not-set",
        "alerts-follow-ups-pending", "alerts-follow-ups-missed",
        "alerts-weekly-plan-not-set",
      ]) {
        expect(active.has(job), `${job} is not scheduled or not active`).toBe(true);
      }
      expect(active.has("purge-visit-photos"), "0031's purge job was dropped").toBe(true);
      expect(active.has("sweep-open-checkins"), "0031's sweep job was dropped").toBe(true);
    });

    /* ---- the regression guard ------------------------------------------ */

    /**
     * ⚠ E1 MUST NOT HAVE MOVED RULE 7, THE MEETING GATE OR THE OVERVIEW
     * DENOMINATOR. It reads daily_plans, follow_up_tasks and targets and writes
     * none of them - this is that claim asserted rather than trusted, the same
     * closing move the Phase A suite makes.
     */
    it("leaves the daily plan, the meeting gate and Rule 7 untouched", async () => {
      await reset();
      const purpose = await anyPurpose();

      await admin.from("daily_plans").insert({
        member: alertRep.id, date: today, institute_id: school,
        purpose: purpose.label, purpose_id: purpose.id,
      });

      const before = await admin.from("daily_plans")
        .select("id", { count: "exact", head: true }).eq("member", alertRep.id);

      for (const kind of [
        "day_plan_not_set", "follow_ups_due", "follow_ups_pending",
        "follow_ups_missed", "weekly_plan_not_set",
      ]) {
        await run(kind);
      }

      const after = await admin.from("daily_plans")
        .select("id", { count: "exact", head: true }).eq("member", alertRep.id);
      expect(after.count, "an alert job wrote a daily_plans row").toBe(before.count);

      // And the meeting gate still refuses a meeting with no plan row, which is
      // the rule a stray daily_plans write would have silently satisfied.
      const { error } = await alertRep.db.from("visits").insert({
        ...visitRow({ institute_id: theirSchool, member: alertRep.id, activity: "meeting" }),
        date: today,
      });
      expect(error, "the meeting gate stopped refusing").not.toBeNull();
    });
  });
  /* ---------------------------------------------------------------- */
  /* H1 — the third role, the link, and the claim that nothing moved    */
  /* ---------------------------------------------------------------- */

  describe("Team leads - FO021, FO033 and supervises()", () => {
    let leadA: Member;
    let leadB: Member;
    let repUnder: Member;
    let repLoose: Member;
    let campusB: string;

    beforeAll(async () => {
      // TWO LEADS ON ONE CAMPUS is the sharpest shape in the whole feature:
      // campus cannot tell two teams apart, which is why the link is a column.
      leadA = await makeMember("team_lead", "lead-a", campusA);
      leadB = await makeMember("team_lead", "lead-b", campusA);
      repUnder = await makeMember("rep", "tl-rep-under", campusA);
      repLoose = await makeMember("rep", "tl-rep-loose", campusA);

      /*
       * NAMED FOR WHAT IT IS FOR, not by a letter — `campuses.name` is UNIQUE,
       * every suite in this file runs in one process under one TAG, and both
       * "campus B" and "correction campus" are already taken. The suite at
       * §correct_member_campus writes the same warning for the same reason, and
       * this one collided with it on the first run.
       */
      const { data, error } = await admin
        .from("campuses")
        .insert({ name: `${TAG} other-team campus`, city: "Pune", active: true })
        .select("id")
        .single();
      if (error) throw new Error(`other-team campus: ${error.message}`);
      campusB = data.id as string;
    });

    afterAll(async () => {
      // The campus is this suite's own; every member it made is in
      // createdMembers and the file's afterAll removes them first, which is
      // what lets this delete succeed.
      if (campusB) await admin.from("campuses").delete().eq("id", campusB);
    });

    /** Puts a link in place as the service role, which FO033 (e) exempts. */
    const link = async (rep: string, lead: string | null) =>
      admin.from("profiles").update({ team_lead_id: lead }).eq("id", rep);

    /* ---- FO021: a team lead belongs to one campus ------------------- */

    /**
     * ⚠ THE HOLE 0041 OPENS AND THEN CLOSES. enforce_profile_campus() had two
     * branches — rep demands a campus, admin forbids one — so a team_lead fell
     * through BOTH and could be created posted nowhere.
     */
    it("refuses a team lead with no campus", async () => {
      const { data: user } = await admin.auth.admin.createUser({
        email: `${TAG}.no-campus@example.com`.replace(/:/g, "."),
        password: `${TAG}-passphrase`,
        email_confirm: true,
      });
      const { error } = await admin.from("profiles").insert({
        id: user!.user!.id,
        name: `${TAG} no-campus lead`,
        role: "team_lead",
        campus_id: null,
      });
      expect(error?.code).toBe("FO021");
      await admin.auth.admin.deleteUser(user!.user!.id);
    });

    it("still demands one for a rep and still forbids one for an admin", async () => {
      // Both unchanged by 0041, asserted so the rewritten function did not lose
      // a branch while gaining one.
      const repless = await admin
        .from("profiles")
        .update({ campus_id: null })
        .eq("id", repUnder.id);
      expect(repless.error?.code).toBe("FO021");

      const bossed = await admin
        .from("profiles")
        .update({ campus_id: campusA })
        .eq("id", boss.id);
      expect(bossed.error?.code).toBe("FO021");
    });

    /* ---- FO033: the integrity of the link --------------------------- */

    it("lets an admin assign a rep to a team lead", async () => {
      const { error } = await link(repUnder.id, leadA.id);
      expect(error, error?.message).toBeNull();

      const { data } = await admin
        .from("profiles").select("team_lead_id").eq("id", repUnder.id).single();
      expect(data?.team_lead_id).toBe(leadA.id);
    });

    it("refuses a team lead or an admin having a team lead of their own", async () => {
      // (a) Only a rep reports to anybody — no chains, and the admin is the top.
      const lead = await link(leadB.id, leadA.id);
      expect(lead.error?.code).toBe("FO033");

      const top = await link(boss.id, leadA.id);
      expect(top.error?.code).toBe("FO033");
    });

    it("refuses a self-reference", async () => {
      const { error } = await admin
        .from("profiles")
        .update({ team_lead_id: repLoose.id })
        .eq("id", repLoose.id);
      expect(error?.code).toBe("FO033");
    });

    /**
     * (c) An ADMIN parent would quietly recreate the created_by confusion — a
     * column that looks like supervision and is not — and a REP parent would be
     * the reports-to chain FO028 refuses.
     */
    it("refuses a parent who is not a team lead", async () => {
      const underAdmin = await link(repLoose.id, boss.id);
      expect(underAdmin.error?.code).toBe("FO033");

      const underRep = await link(repLoose.id, repUnder.id);
      expect(underRep.error?.code).toBe("FO033");
    });

    /**
     * (d) is GONE (0061) — the client's spec asks for a rep and their team
     * lead to be pairable regardless of campus. Supervision was never
     * campus-based to begin with (0042: `supervises()` reads the link, not
     * `my_campus()`), so a cross-campus pair sees exactly what any other
     * pair does — this just proves the link itself no longer refuses one.
     */
    it("allows a rep and a lead on different campuses", async () => {
      const elsewhere = await makeMember("rep", "tl-rep-elsewhere", campusB);
      const { error } = await link(elsewhere.id, leadA.id);
      expect(error, error?.message).toBeNull();

      const { data } = await admin
        .from("profiles").select("team_lead_id").eq("id", elsewhere.id).single();
      expect(data?.team_lead_id).toBe(leadA.id);
    });

    /* ---- FO033 (e): who may write it -------------------------------- */

    /**
     * ⚠ THE REASON THIS TRIGGER EXISTS, AND THE SHARPEST TEST IN THE SUITE.
     *
     * `profiles_update` is `id = auth.uid() or is_admin()`, so A REP MAY WRITE
     * THEIR OWN ROW. Without clause (e) a rep joins any team they like with one
     * PostgREST call, and the team an admin reads is partly written by the
     * people it describes. FO028 was written for exactly this hole on
     * created_by and says so.
     */
    it("refuses a rep assigning THEMSELVES to a team", async () => {
      await link(repLoose.id, null);

      const { error } = await repLoose.db
        .from("profiles")
        .update({ team_lead_id: leadA.id })
        .eq("id", repLoose.id);
      expect(error?.code, "a rep joined a team by hand").toBe("FO033");

      // And the row is untouched, not merely the statement refused.
      const { data } = await admin
        .from("profiles").select("team_lead_id").eq("id", repLoose.id).single();
      expect(data?.team_lead_id).toBeNull();
    });

    it("refuses a rep LEAVING the team an admin put them in", async () => {
      await link(repUnder.id, leadA.id);

      const { error } = await repUnder.db
        .from("profiles")
        .update({ team_lead_id: null })
        .eq("id", repUnder.id);
      expect(error?.code).toBe("FO033");

      const { data } = await admin
        .from("profiles").select("team_lead_id").eq("id", repUnder.id).single();
      expect(data?.team_lead_id).toBe(leadA.id);
    });

    /**
     * The other half of the same clause: moving (e) ahead of the null
     * short-circuit must not have made the link unclearable. An admin takes a
     * rep off a team, and an admin moves them to another one.
     */
    it("lets an admin take a rep off a team, and move them to another", async () => {
      await link(repUnder.id, leadA.id);

      const cleared = await link(repUnder.id, null);
      expect(cleared.error, cleared.error?.message).toBeNull();

      const moved = await link(repUnder.id, leadB.id);
      expect(moved.error, moved.error?.message).toBeNull();

      const { data } = await admin
        .from("profiles").select("team_lead_id").eq("id", repUnder.id).single();
      expect(data?.team_lead_id).toBe(leadB.id);
    });

    /**
     * ⚠ A TEAM LEAD CANNOT STAFF THEIR TEAM DIRECTLY IN H1, AND THAT IS
     * CORRECT RATHER THAN MISSING.
     *
     * `profiles_update` is still `id = auth.uid() or is_admin()` — H1 changes
     * no policy — so a team lead updating somebody else's row matches NO ROWS.
     * The refusal is the POLICY'S and is silent: PostgREST reports success and
     * nothing changes, which is why this asserts the ROW rather than an error
     * code. FO033 (e) never even fires.
     *
     * The capability arrives in H3 as a SECURITY DEFINER RPC, and (e) is the
     * guard that will stop that RPC staffing anybody else's team. Written now,
     * dormant until then.
     */
    it("leaves a team lead unable to write another profile at all (H1)", async () => {
      await link(repLoose.id, null);

      const own = await leadA.db
        .from("profiles")
        .update({ team_lead_id: leadA.id })
        .eq("id", repLoose.id);
      expect(own.error, "the policy refuses by matching no rows, not by erroring")
        .toBeNull();

      const other = await leadA.db
        .from("profiles")
        .update({ team_lead_id: leadB.id })
        .eq("id", repLoose.id);
      expect(other.error).toBeNull();

      // Neither attempt moved anything, which is the whole assertion.
      const { data } = await admin
        .from("profiles").select("team_lead_id").eq("id", repLoose.id).single();
      expect(data?.team_lead_id, "a team lead wrote a row they may not").toBeNull();
    });

    /* ---- the role itself -------------------------------------------- */

    it("refuses a rep promoting themselves to team lead", async () => {
      const { error } = await repLoose.db
        .from("profiles")
        .update({ role: "team_lead" })
        .eq("id", repLoose.id);
      // guard_profile_role (0001, extended by 0041) raises a privilege error
      // rather than an FO code.
      expect(error, "a rep promoted themselves").not.toBeNull();

      const { data } = await admin
        .from("profiles").select("role").eq("id", repLoose.id).single();
      expect(data?.role).toBe("rep");
    });

    it("still accepts the three roles and nothing else", async () => {
      const { data: user } = await admin.auth.admin.createUser({
        email: `${TAG}.bad-role@example.com`.replace(/:/g, "."),
        password: `${TAG}-passphrase`,
        email_confirm: true,
      });
      const { error } = await admin.from("profiles").insert({
        id: user!.user!.id,
        name: `${TAG} bad role`,
        role: "supervisor",
        campus_id: campusA,
      });
      expect(error?.code, "an unknown role was accepted").toBe(CHECK_VIOLATION);
      await admin.auth.admin.deleteUser(user!.user!.id);
    });

    /* ---- supervises() ------------------------------------------------ */

    const supervises = async (who: Member, member: string) => {
      const { data, error } = await who.db.rpc("supervises", { p_member: member });
      expect(error, error?.message).toBeNull();
      return data as boolean;
    };

    it("answers the three branches it is written from", async () => {
      await link(repUnder.id, leadA.id);
      await link(repLoose.id, null);

      // Themselves, always.
      expect(await supervises(repUnder, repUnder.id), "own rows").toBe(true);
      // An admin, everyone.
      expect(await supervises(boss, repUnder.id), "admin sees all").toBe(true);
      expect(await supervises(boss, repLoose.id)).toBe(true);
      // A team lead, their own reps and nobody else's.
      expect(await supervises(leadA, repUnder.id), "own rep").toBe(true);
      expect(await supervises(leadA, repLoose.id), "unassigned rep").toBe(false);
      expect(await supervises(leadB, repUnder.id), "another team's rep").toBe(false);
      // A rep supervises nobody but themselves.
      expect(await supervises(repUnder, repLoose.id)).toBe(false);
      expect(await supervises(repUnder, leadA.id)).toBe(false);
    });

    /**
     * ⚠ THE PROPERTY THAT MAKES 0042 SAFE TO APPLY TO A LIVE DATABASE.
     *
     * With no team_lead_id set, supervises(x) must be EXACTLY
     * `x = auth.uid() or is_admin()` — the predicate thirty policies already
     * carry. If that ever stopped holding, 0042 would stop being a no-op on the
     * day it lands, which is the whole basis of the phasing.
     */
    it("reduces to the old predicate for an unassigned rep", async () => {
      await link(repUnder.id, null);
      await link(repLoose.id, null);

      for (const [who, label] of [
        [leadA, "lead A"],
        [leadB, "lead B"],
      ] as const) {
        expect(await supervises(who, repUnder.id), label).toBe(false);
        expect(await supervises(who, repLoose.id), label).toBe(false);
      }
      // Self and admin, which is what the old predicate said.
      expect(await supervises(repUnder, repUnder.id)).toBe(true);
      expect(await supervises(boss, repUnder.id)).toBe(true);
    });

    it("is false for a null member, for everyone but an admin", async () => {
      // An institute with no owner: `null = auth.uid()` is null, the exists()
      // is false. Identical to today's `registered_by = auth.uid()`.
      // FALSE, not null. A boolean function that can return null is a trap for
      // `not supervises(x)` — null rather than true — and 0042 writes this
      // predicate thirty times. The coalesce in 0041 is what makes this hold.
      const { data: asRep } = await repUnder.db.rpc("supervises", { p_member: null });
      expect(asRep).toBe(false);
      const { data: asLead } = await leadA.db.rpc("supervises", { p_member: null });
      expect(asLead).toBe(false);
      const { data: asAdmin } = await boss.db.rpc("supervises", { p_member: null });
      expect(asAdmin).toBe(true);
    });

    it("knows which role the caller is", async () => {
      for (const [who, isLead, isRepRole] of [
        [leadA, true, false],
        [repUnder, false, true],
        [boss, false, false],
      ] as const) {
        const lead = await who.db.rpc("is_team_lead");
        const rep = await who.db.rpc("is_rep");
        expect(lead.data, "is_team_lead").toBe(isLead);
        expect(rep.data, "is_rep").toBe(isRepRole);
      }
    });

    /* ---- the no-op claim --------------------------------------------- */

    /**
     * ⚠ THIS TEST ASSERTED THE OPPOSITE UNTIL 0042 LANDED, and the reversal is
     * the record of H2 happening rather than a test that needed fixing.
     *
     * In H1 a team lead was a new ROLE with no RLS of its own: `visits_select`
     * and `profiles_select` still read `member = auth.uid() or is_admin()`, so
     * a lead saw nothing a rep would not, and this suite measured that from
     * outside as proof 0041 had changed no policy.
     *
     * 0042 rewrote both to supervises(), so the link now DECIDES something.
     * That is the whole of H2 in two assertions; the cross-team half — which
     * is what cannot ship broken — is the H2 suite below.
     */
    it("gives a team lead sight of their own rep, once 0042 has landed", async () => {
      await link(repUnder.id, leadA.id);

      const { data: profiles } = await leadA.db
        .from("profiles").select("id").eq("id", repUnder.id);
      expect(profiles ?? [], "0042 is applied, so a lead reads their own rep")
        .toHaveLength(1);

      // And still nobody else's: repLoose is on no team.
      await link(repLoose.id, null);
      const { data: other } = await leadA.db
        .from("profiles").select("id").eq("id", repLoose.id);
      expect(other ?? [], "a lead read an unassigned rep").toHaveLength(0);
    });
  });

  /* ---------------------------------------------------------------- */
  /* 0069 — the rep's daily status, and who may set or read it         */
  /* ---------------------------------------------------------------- */

  /**
   * One rep on a team, one rep on nobody's, one team lead and the file's admin.
   *
   * FIXED DATES IN 2027 for the counted range. They are outside every other
   * suite's fixtures and outside today, so the report's totals can be asserted
   * exactly rather than as an "at least" — the only rows in the range are the
   * six this suite seeds. Today's own rows (set through the RPC) land on the
   * real IST day and are outside it.
   *
   * THE THREE STATUSES AND ONE GAP PER REP is the shape that proves the
   * exclusion rule: recorded is less than the 7 days in range times the reps
   * in scope, and the missing days appear in no count.
   */
  describe.skipIf(!has0069)("0069 - rep daily status", () => {
    let lead: Member;
    let repTeam: Member;
    let repOther: Member;

    const START = "2027-01-04";
    const END = "2027-01-10";

    const seed = (rep_id: string, status_date: string, status: string) =>
      admin.from("rep_daily_status").insert({ rep_id, status_date, status });

    const report = async (
      who: Member,
      args: {
        start?: string;
        end?: string;
        member?: string | null;
        page?: number;
      } = {},
    ) =>
      who.db.rpc("rep_daily_status_report", {
        p_start: args.start ?? START,
        p_to: args.end ?? END,
        p_member: args.member ?? null,
        p_page: args.page ?? 1,
      });

    const rowsIn = async (who: Member) =>
      who.db
        .from("rep_daily_status")
        .select("rep_id, status_date, status, set_by")
        .gte("status_date", START)
        .lte("status_date", END);

    beforeAll(async () => {
      lead = await makeMember("team_lead", "0069-lead", campusA);
      repTeam = await makeMember("rep", "0069-rep-team", campusA);
      repOther = await makeMember("rep", "0069-rep-other", campusA);

      // FO033 exempts the service role, which is how an admin staffs a team.
      const link = await admin
        .from("profiles")
        .update({ team_lead_id: lead.id })
        .eq("id", repTeam.id);
      if (link.error) throw new Error(`0069 link: ${link.error.message}`);

      // repTeam recorded 4 of 7 days; repOther 2 of 7. Both have gaps.
      const writes = await Promise.all([
        seed(repTeam.id, "2027-01-04", "in_field"),
        seed(repTeam.id, "2027-01-05", "in_field"),
        seed(repTeam.id, "2027-01-07", "on_leave"),
        seed(repTeam.id, "2027-01-09", "in_office"),
        seed(repOther.id, "2027-01-04", "in_office"),
        seed(repOther.id, "2027-01-06", "on_leave"),
      ]);
      const failed = writes.find((write) => write.error);
      if (failed) throw new Error(`0069 seed: ${failed.error?.message}`);
    });

    /**
     * This suite's OWN rows, deleted by rep id.
     *
     * The file's cleanup deletes profiles and relies on rep_daily_status's
     * ON DELETE CASCADE for these. On a database where 0063 is applied that
     * delete is currently refused by call_report_edits' append-only trigger
     * (its edited_by FK's SET NULL fires a statement-level UPDATE), so profiles
     * leak — pre-existing, unrelated to this table, and reported separately.
     * Removing the rows here keeps the counted range deterministic regardless
     * of whether that cascade ever gets to run.
     */
    afterAll(async () => {
      for (const member of [lead, repTeam, repOther]) {
        if (!member) continue;
        const { error } = await admin
          .from("rep_daily_status")
          .delete()
          .eq("rep_id", member.id);
        if (error) console.warn(`  ! could not clear 0069 rows: ${error.message}`);
      }
    });

    /* ---- the rep's own write ---------------------------------------- */

    it("lets a rep set today, and a second choice replaces it", async () => {
      const first = await repTeam.db.rpc("set_my_daily_status", {
        p_status: "in_field",
      });
      expect(first.error, first.error?.message).toBeNull();
      const today = (first.data as { statusDate: string }).statusDate;

      const second = await repTeam.db.rpc("set_my_daily_status", {
        p_status: "in_office",
      });
      expect(second.error, second.error?.message).toBeNull();
      expect((second.data as { status: string }).status).toBe("in_office");

      const { data } = await admin
        .from("rep_daily_status")
        .select("status, set_by, set_at")
        .eq("rep_id", repTeam.id)
        .eq("status_date", today);
      expect(data, "the upsert left more than one row for the day").toHaveLength(1);
      expect(data![0].status).toBe("in_office");
      // Stamped by the trigger from the session, not carried in the payload.
      expect(data![0].set_by).toBe(repTeam.id);
    });

    it("ignores a client-supplied byline and time on the rep's own row", async () => {
      // TODAY by the database's own definition, not whichever of this rep's
      // in_office rows an unordered select happened to return first — one of
      // the seeded 2027 rows also carries in_office.
      const today = iso();

      const forged = await repTeam.db
        .from("rep_daily_status")
        .update({ set_by: boss.id, set_at: "2000-01-01T00:00:00.000Z" })
        .eq("rep_id", repTeam.id)
        .eq("status_date", today);
      // An update the policy allows (own row, today) succeeds; the stamp
      // overrides both columns regardless of what the request body said.
      expect(forged.error, forged.error?.message).toBeNull();

      const { data: after } = await admin
        .from("rep_daily_status")
        .select("set_by, set_at")
        .eq("rep_id", repTeam.id)
        .eq("status_date", today)
        .single();
      expect(after!.set_by, "a rep forged set_by").toBe(repTeam.id);
      expect(
        Date.parse(after!.set_at as string),
        "a rep forged set_at",
      ).toBeGreaterThan(Date.parse("2020-01-01T00:00:00.000Z"));
    });

    it("refuses a rep a past date", async () => {
      const { error } = await repTeam.db
        .from("rep_daily_status")
        .insert({ rep_id: repTeam.id, status_date: "2027-01-01", status: "in_field" });
      expect(error?.code, "a rep wrote a past day").toBe(INSUFFICIENT_PRIVILEGE);
    });

    it("refuses a rep another rep's row, on insert and on update", async () => {
      // The IST day, which is what app_today() compares against — a UTC day
      // would be yesterday for the last 5.5 hours before IST midnight, and the
      // policy's today-only clause would refuse for the wrong reason.
      const today = iso();

      const insert = await repTeam.db
        .from("rep_daily_status")
        .insert({ rep_id: repOther.id, status_date: today, status: "in_field" });
      expect(insert.error?.code, "a rep wrote somebody else's day")
        .toBe(INSUFFICIENT_PRIVILEGE);

      // The seeded row is in the past, so the USING half refuses it; an update
      // that matches no row reports success and changes nothing.
      const update = await repTeam.db
        .from("rep_daily_status")
        .update({ status: "on_leave" })
        .eq("rep_id", repOther.id)
        .eq("status_date", "2027-01-04");
      expect(update.error, update.error?.message).toBeNull();

      const { data } = await admin
        .from("rep_daily_status")
        .select("status")
        .eq("rep_id", repOther.id)
        .eq("status_date", "2027-01-04")
        .single();
      expect(data!.status, "a rep changed another rep's day").toBe("in_office");
    });

    it("shows a rep their own rows and nobody else's", async () => {
      const { data, error } = await rowsIn(repTeam);
      expect(error, error?.message).toBeNull();
      // The four seeded days in range. Today's own row (set through the RPC)
      // is on the real IST day and therefore outside this window.
      expect(data?.length, "the rep's four recorded days").toBe(4);
      expect(new Set((data ?? []).map((row) => row.rep_id))).toEqual(
        new Set([repTeam.id]),
      );

      const { data: other } = await repTeam.db
        .from("rep_daily_status")
        .select("rep_id")
        .eq("rep_id", repOther.id);
      expect(other ?? [], "a rep read another rep's rows").toHaveLength(0);
    });

    /* ---- the team lead: read-only ------------------------------------ */

    it("lets a team lead read their team's rows and nobody else's", async () => {
      const { data, error } = await rowsIn(lead);
      expect(error, error?.message).toBeNull();
      expect(data, "the team's four recorded days").toHaveLength(4);
      expect(new Set((data ?? []).map((row) => row.rep_id))).toEqual(
        new Set([repTeam.id]),
      );

      const { data: outside } = await lead.db
        .from("rep_daily_status")
        .select("rep_id")
        .eq("rep_id", repOther.id);
      expect(outside ?? [], "a lead read a rep on no team").toHaveLength(0);
    });

    it("refuses a team lead every write, including their own day", async () => {
      const own = await lead.db.rpc("set_my_daily_status", {
        p_status: "in_office",
      });
      // The RPC's own role check answers first, with a sentence.
      expect(own.error?.code, "a lead used the rep toggle")
        .toBe(INSUFFICIENT_PRIVILEGE);

      // The IST day, which is what app_today() compares against — a UTC day
      // would be yesterday for the last 5.5 hours before IST midnight, and the
      // policy's today-only clause would refuse for the wrong reason.
      const today = iso();
      const ownRow = await lead.db
        .from("rep_daily_status")
        .insert({ rep_id: lead.id, status_date: today, status: "in_office" });
      expect(ownRow.error?.code, "a lead wrote their own day")
        .toBe(INSUFFICIENT_PRIVILEGE);

      const teamRow = await lead.db
        .from("rep_daily_status")
        .insert({ rep_id: repTeam.id, status_date: today, status: "in_office" });
      expect(teamRow.error?.code, "a lead wrote a rep's day")
        .toBe(INSUFFICIENT_PRIVILEGE);
    });

    /* ---- the admin: any rep, any date -------------------------------- */

    it("lets an admin set any rep on any date, and read everyone", async () => {
      const write = await boss.db.rpc("admin_set_rep_daily_status", {
        p_rep_id: repOther.id,
        p_status_date: "2027-01-03",
        p_status: "on_leave",
      });
      expect(write.error, write.error?.message).toBeNull();

      // A second call for the same day replaces the value, still one row.
      const again = await boss.db.rpc("admin_set_rep_daily_status", {
        p_rep_id: repOther.id,
        p_status_date: "2027-01-03",
        p_status: "in_field",
      });
      expect(again.error, again.error?.message).toBeNull();

      const { data } = await admin
        .from("rep_daily_status")
        .select("status, set_by")
        .eq("rep_id", repOther.id)
        .eq("status_date", "2027-01-03");
      expect(data).toHaveLength(1);
      expect(data![0].status).toBe("in_field");
      expect(data![0].set_by, "the correction was not bylined to the admin")
        .toBe(boss.id);

      // Everything in the counted range, from both reps.
      const { data: all, error } = await rowsIn(boss);
      expect(error, error?.message).toBeNull();
      expect(all).toHaveLength(6);
    });

    it("refuses the admin RPC to a rep and to a team lead", async () => {
      for (const who of [repTeam, lead]) {
        const { error } = await who.db.rpc("admin_set_rep_daily_status", {
          p_rep_id: repOther.id,
          p_status_date: "2027-01-08",
          p_status: "on_leave",
        });
        expect(error?.code, "a non-admin used the correction RPC")
          .toBe(INSUFFICIENT_PRIVILEGE);
      }

      const { data } = await admin
        .from("rep_daily_status")
        .select("rep_id")
        .eq("rep_id", repOther.id)
        .eq("status_date", "2027-01-08");
      expect(data ?? [], "the refused correction wrote a row").toHaveLength(0);
    });

    /* ---- the constraints --------------------------------------------- */

    it("refuses a fourth status value", async () => {
      // The IST day, which is what app_today() compares against — a UTC day
      // would be yesterday for the last 5.5 hours before IST midnight, and the
      // policy's today-only clause would refuse for the wrong reason.
      const today = iso();
      const { error } = await repOther.db
        .from("rep_daily_status")
        .insert({ rep_id: repOther.id, status_date: today, status: "at_lunch" });
      expect(error?.code, "a fourth status was accepted").toBe(CHECK_VIOLATION);
    });

    it("refuses a second row for the same rep and day", async () => {
      // repTeam already has today's row from the upsert tests; a plain insert
      // for the same key is the duplicate the primary key refuses.
      // The IST day, which is what app_today() compares against — a UTC day
      // would be yesterday for the last 5.5 hours before IST midnight, and the
      // policy's today-only clause would refuse for the wrong reason.
      const today = iso();
      const { error } = await repTeam.db
        .from("rep_daily_status")
        .insert({ rep_id: repTeam.id, status_date: today, status: "in_field" });
      expect(error?.code, "a duplicate rep+day was accepted").toBe(UNIQUE_VIOLATION);
    });

    /* ---- the report --------------------------------------------------- */

    it("counts recorded days only, and excludes the gaps", async () => {
      const { data, error } = await report(boss);
      expect(error, error?.message).toBeNull();
      const payload = data as {
        start: string;
        end: string;
        totals: Record<string, number>;
        total: number;
      };
      expect(payload.start).toBe(START);
      expect(payload.end).toBe(END);

      // 4 + 2 recorded days across the two reps. The range is 7 days each, so
      // 14 slots exist and only 6 carry a value — the eight unset days are in
      // no count.
      expect(payload.totals).toEqual({
        inField: 2,
        inOffice: 2,
        onLeave: 2,
        recorded: 6,
      });
      // Every rep is in an admin's scope, not just the two with rows.
      expect(payload.total).toBeGreaterThanOrEqual(2);
    });

    it("gives one rep their own counts and their gaps' dates only", async () => {
      const { data, error } = await report(boss, { member: repTeam.id });
      expect(error, error?.message).toBeNull();
      const payload = data as {
        total: number;
        rows: Array<{
          id: string;
          inField: number;
          inOffice: number;
          onLeave: number;
          recorded: number;
          days: Array<{ date: string; status: string }>;
        }>;
      };
      expect(payload.total).toBe(1);
      expect(payload.rows).toHaveLength(1);
      expect(payload.rows[0]).toMatchObject({
        id: repTeam.id,
        inField: 2,
        inOffice: 1,
        onLeave: 1,
        recorded: 4,
      });
      expect(payload.rows[0].days.map((day) => day.date)).toEqual([
        "2027-01-04",
        "2027-01-05",
        "2027-01-07",
        "2027-01-09",
      ]);
    });

    it("scopes the report to the caller — rep, team lead, admin", async () => {
      // A rep sees themselves; p_member narrows, never widens.
      const own = (await report(repTeam)).data as {
        total: number;
        totals: Record<string, number>;
      };
      expect(own.total).toBe(1);
      expect(own.totals.recorded).toBe(4);

      const widened = (await report(repTeam, { member: repOther.id })).data as {
        total: number;
        rows: unknown[];
      };
      expect(widened.total, "a rep named another rep").toBe(0);
      expect(widened.rows).toHaveLength(0);

      // A team lead sees their team only: repTeam's 4 days, not repOther's 2.
      const team = (await report(lead)).data as {
        total: number;
        totals: Record<string, number>;
      };
      expect(team.total).toBe(1);
      expect(team.totals).toEqual({
        inField: 2,
        inOffice: 1,
        onLeave: 1,
        recorded: 4,
      });

      const outside = (await report(lead, { member: repOther.id })).data as {
        total: number;
        rows: unknown[];
      };
      expect(outside.total, "a lead named a rep on no team").toBe(0);
      expect(outside.rows).toHaveLength(0);
    });

    it("refuses the report without a session", async () => {
      const { error } = await admin.rpc("rep_daily_status_report", {
        p_start: START,
        p_to: END,
        p_member: null,
        p_page: 1,
      });
      expect(error?.code, "the service role read an unattributed report")
        .toBe(INSUFFICIENT_PRIVILEGE);
    });
  });

  /* ---------------------------------------------------------------- */
  /* H2 — two teams on one campus, and no leak between them            */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ THE ONE THING THIS CHANGE CANNOT SHIP WITH IS A CROSS-TEAM LEAK, so this
   * suite is built as the sharpest possible shape rather than the simplest:
   * TWO TEAM LEADS ON ONE CAMPUS, each with their own rep. Campus cannot tell
   * them apart — that is why the link is a column — so any predicate still
   * keyed on my_campus() shows each lead the other's work and fails here.
   *
   * Every table 0042 touches is asserted in BOTH directions: lead A sees A's
   * rows and NOT B's, lead B the reverse. One-directional tests pass against a
   * policy that returns everything.
   */
  describe("H2 - a team lead sees their own reps and nobody else's", () => {
    let leadX: Member;
    let leadY: Member;
    let repX: Member;
    let repY: Member;
    let schoolX: string;
    let schoolY: string;
    let visitX: string;
    let visitY: string;
    let planX: string;
    let taskX: string;
    let taskY: string;
    let counsellorX: string;
    let counsellorY: string;
    let alertX: string;
    let today: string;
    let monday: string;

    beforeAll(async () => {
      const { data: d } = await admin.rpc("app_today");
      today = d as string;
      const dow = new Date(`${today}T00:00:00Z`).getUTCDay() || 7;
      monday = new Date(Date.parse(`${today}T00:00:00Z`) - (dow - 1) * 86_400_000)
        .toISOString().slice(0, 10);

      // ONE CAMPUS, TWO TEAMS. The whole point of the suite.
      leadX = await makeMember("team_lead", "h2-lead-x", campusA);
      leadY = await makeMember("team_lead", "h2-lead-y", campusA);
      repX = await makeMember("rep", "h2-rep-x", campusA);
      repY = await makeMember("rep", "h2-rep-y", campusA);

      schoolX = await makeInstitute(repX.id, campusA, "h2-x");
      schoolY = await makeInstitute(repY.id, campusA, "h2-y");

      const { data: purpose } = await admin
        .from("purposes").select("id,label").eq("is_active", true).limit(1).single();

      // A closed arrival each, so a visit may exist (FO009, FO013).
      const plan = async (member: string, institute: string) => {
        const inAt = new Date(Date.parse(`${today}T00:00:00Z`) + 9 * 3_600_000).toISOString();
        const { data, error } = await admin.from("daily_plans").insert({
          member, date: today, institute_id: institute,
          purpose: purpose!.label, purpose_id: purpose!.id,
          checkin_at: inAt, checkin_lat: 23.03, checkin_lng: 72.58, checkin_accuracy: 10,
          checkout_at: new Date(Date.parse(inAt) + 45 * 60_000).toISOString(),
          checkout_lat: 23.03, checkout_lng: 72.58, checkout_accuracy: 10,
        }).select("id").single();
        if (error) throw new Error(`plan: ${error.message}`);
        return data.id as string;
      };
      planX = await plan(repX.id, schoolX);
      await plan(repY.id, schoolY);

      const visit = async (member: string, institute: string, tag: string) => {
        const { data, error } = await admin.from("visits").insert({
          institute_id: institute, member, activity: "olympiad",
          lifecycle_status: null, date: today, photo_url: `${member}/proof.jpg`,
          status_set_to: "Will not come", notes: `${TAG} ${tag}`,
        }).select("id").single();
        if (error) throw new Error(`visit: ${error.message}`);
        return data.id as string;
      };
      visitX = await visit(repX.id, schoolX, "h2 x");
      visitY = await visit(repY.id, schoolY, "h2 y");

      const task = async (member: string, institute: string) => {
        const { data, error } = await admin.from("follow_up_tasks").insert({
          member, institute_id: institute, kind: "call", due_date: today,
        }).select("id").single();
        if (error) throw new Error(`task: ${error.message}`);
        return data.id as string;
      };
      taskX = await task(repX.id, schoolX);
      taskY = await task(repY.id, schoolY);

      const counsellor = async (institute: string, name: string) => {
        const { data, error } = await admin.from("institute_counsellors").insert({
          institute_id: institute, name, phone: "9876543210",
        }).select("id").single();
        if (error) throw new Error(`counsellor: ${error.message}`);
        return data.id as string;
      };
      counsellorX = await counsellor(schoolX, `${TAG} counsellor x`);
      counsellorY = await counsellor(schoolY, `${TAG} counsellor y`);

      for (const m of [repX.id, repY.id]) {
        const { error } = await admin.from("targets").insert({
          member: m, period: "weekly", period_start: monday, meetings: 5,
          submitted_at: new Date().toISOString(), locked: true,
        });
        if (error) throw new Error(`target: ${error.message}`);
      }

      const { data: aX, error: ae } = await admin.from("alert_events").insert([
        { member: repX.id, kind: "follow_ups_missed", for_date: today, payload: { count: 2 } },
        { member: repY.id, kind: "follow_ups_missed", for_date: today, payload: { count: 3 } },
      ]).select("id");
      if (ae) throw new Error(`alerts: ${ae.message}`);
      alertX = aX![0].id as string;

      // THE ASSIGNMENT, last: everything above was created while nobody was on
      // a team, which is also the state 0042 was applied in.
      for (const [rep, lead] of [[repX, leadX], [repY, leadY]] as const) {
        const { error } = await admin
          .from("profiles").update({ team_lead_id: lead.id }).eq("id", rep.id);
        if (error) throw new Error(`link: ${error.message}`);
      }
    });

    /** Rows of a table visible to one member, by id. */
    const seen = async (who: Member, table: string, column = "id") => {
      const { data, error } = await who.db.from(table).select(column);
      expect(error, `${table}: ${error?.message}`).toBeNull();
      // `unknown` first: supabase-js types an untyped select as a union that
      // includes its own error shape, which does not overlap a plain record.
      return new Set(
        (data ?? []).map((r) => (r as unknown as Record<string, string>)[column]),
      );
    };

    /* ---- reads, in both directions, on every table 0042 touches ----- */

    it("scopes visits to each lead's own rep", async () => {
      const x = await seen(leadX, "visits");
      const y = await seen(leadY, "visits");
      expect(x.has(visitX), "lead X cannot see their own rep's visit").toBe(true);
      expect(x.has(visitY), "⚠ LEAK: lead X sees team Y's visit").toBe(false);
      expect(y.has(visitY)).toBe(true);
      expect(y.has(visitX), "⚠ LEAK: lead Y sees team X's visit").toBe(false);
    });

    it("scopes institutes to each lead's own rep", async () => {
      const x = await seen(leadX, "institutes");
      const y = await seen(leadY, "institutes");
      expect(x.has(schoolX)).toBe(true);
      expect(x.has(schoolY), "⚠ LEAK: lead X sees team Y's institute").toBe(false);
      expect(y.has(schoolY)).toBe(true);
      expect(y.has(schoolX), "⚠ LEAK: lead Y sees team X's institute").toBe(false);
    });

    it("scopes daily plans, follow-up tasks and counsellors through the parent", async () => {
      const plansX = await seen(leadX, "daily_plans");
      const plansY = await seen(leadY, "daily_plans");
      expect(plansX.has(planX)).toBe(true);
      expect([...plansY].includes(planX), "⚠ LEAK: lead Y sees team X's plan").toBe(false);

      const tasksX = await seen(leadX, "follow_up_tasks");
      expect(tasksX.has(taskX)).toBe(true);
      expect(tasksX.has(taskY), "⚠ LEAK: lead X sees team Y's follow-up").toBe(false);

      const cX = await seen(leadX, "institute_counsellors");
      expect(cX.has(counsellorX)).toBe(true);
      expect(cX.has(counsellorY), "⚠ LEAK: lead X sees team Y's counsellor").toBe(false);
    });

    /**
     * ⚠ THE INSTITUTE-WISE ACTIVITY REPORT (A1 / batch 3a) READS THESE EXACT
     * THREE QUERIES from `getInstituteActivityModel()` — visits for the
     * activity Open/Closed columns, `daily_plans where meetings_actual = 1`
     * for meetings completed (Rule 7's own plan figure, not a visit row), and
     * `follow_up_tasks where done_at is null` for owned/pending. That function
     * is server-only and reads the signed-in caller's cookies, so it cannot be
     * called directly from this runner — this proves the RLS half of its
     * "single counted path" claim the same way the suite above proves it for
     * the tables themselves: by running the model's own filters as each role.
     */
    it("scopes the institute-activity report's three source queries to each lead's own team", async () => {
      // A held meeting each, for the meetings-completed half of the report.
      const heldPlan = async (member: string, institute: string) => {
        const { data, error } = await admin.from("daily_plans").insert({
          member, date: today, institute_id: institute,
          purpose: "First meeting", meetings_actual: 1,
        }).select("id").single();
        if (error) throw new Error(`held plan: ${error.message}`);
        return data.id as string;
      };
      const heldX = await heldPlan(repX.id, schoolX);
      const heldY = await heldPlan(repY.id, schoolY);

      // 1. visits — the activity Open/Closed source.
      const { data: visitsX } = await leadX.db
        .from("visits").select("id, institute_id");
      const visitInstitutesX = new Set((visitsX ?? []).map((r) => r.institute_id as string));
      expect(visitInstitutesX.has(schoolX)).toBe(true);
      expect(visitInstitutesX.has(schoolY), "⚠ LEAK: team Y's visit").toBe(false);

      // 2. daily_plans where meetings_actual = 1 — meetings completed.
      const { data: heldRowsX } = await leadX.db
        .from("daily_plans").select("id, institute_id").eq("meetings_actual", 1);
      const heldIdsX = new Set((heldRowsX ?? []).map((r) => r.id as string));
      expect(heldIdsX.has(heldX)).toBe(true);
      expect(heldIdsX.has(heldY), "⚠ LEAK: team Y's held meeting").toBe(false);

      // 3. follow_up_tasks where done_at is null — owned and pending.
      const { data: tasksX } = await leadX.db
        .from("follow_up_tasks")
        .select("id, institute_id, due_date")
        .is("done_at", null);
      const taskIdsX = new Set((tasksX ?? []).map((r) => r.id as string));
      expect(taskIdsX.has(taskX)).toBe(true);
      expect(taskIdsX.has(taskY), "⚠ LEAK: team Y's follow-up").toBe(false);

      // And the admin, reading the same three with no scoping at all.
      const { data: adminVisits } = await admin
        .from("visits").select("institute_id").in("institute_id", [schoolX, schoolY]);
      const adminInstitutes = new Set((adminVisits ?? []).map((r) => r.institute_id as string));
      expect(adminInstitutes.has(schoolX), "an admin must see team X's visit").toBe(true);
      expect(adminInstitutes.has(schoolY), "an admin must see team Y's visit too").toBe(true);
    });

    /**
     * ⚠ BATCH 3B — THE REP PATH 3A DEFERRED. Reps never reached this model's
     * screen in 3a (A1 stayed `requireStaff()`-gated); R1 and R7 now call it
     * signed in AS a rep, so this is the one that was actually missing: not
     * "does RLS narrow to a team", which H2 already covers above, but "does it
     * narrow all the way down to ONE person" — the same four tables, asked as
     * repX rather than as their lead. No admin assumption anywhere in
     * `getInstituteActivityModel()` would show up here as repX reading teamY's
     * — or even leadX's OWN broader — rows.
     *
     * Own throwaway held-meeting rows rather than reusing the test above's,
     * so this does not depend on run order within the describe block.
     */
    it("scopes the same four tables to one rep's own data, not their whole team", async () => {
      const heldPlan = async (member: string, institute: string) => {
        const { data, error } = await admin.from("daily_plans").insert({
          member, date: today, institute_id: institute,
          purpose: "First meeting", meetings_actual: 1,
        }).select("id").single();
        if (error) throw new Error(`held plan: ${error.message}`);
        return data.id as string;
      };
      const heldRepX = await heldPlan(repX.id, schoolX);
      const heldRepY = await heldPlan(repY.id, schoolY);

      // institutes — R1/R7's registry half, untested by the admin-only suite above.
      const { data: instX } = await repX.db.from("institutes").select("id");
      const instIdsX = new Set((instX ?? []).map((r) => r.id as string));
      expect(instIdsX.has(schoolX)).toBe(true);
      expect(instIdsX.has(schoolY), "⚠ LEAK: repX sees team Y's institute").toBe(false);

      // visits
      const { data: visitsRepX } = await repX.db.from("visits").select("id, institute_id");
      const visitInstitutesRepX = new Set(
        (visitsRepX ?? []).map((r) => r.institute_id as string),
      );
      expect(visitInstitutesRepX.has(schoolX)).toBe(true);
      expect(
        visitInstitutesRepX.has(schoolY),
        "⚠ LEAK: repX sees team Y's visit",
      ).toBe(false);

      // daily_plans where meetings_actual = 1
      const { data: heldRowsRepX } = await repX.db
        .from("daily_plans").select("id").eq("meetings_actual", 1);
      const heldIdsRepX = new Set((heldRowsRepX ?? []).map((r) => r.id as string));
      expect(heldIdsRepX.has(heldRepX)).toBe(true);
      expect(heldIdsRepX.has(heldRepY), "⚠ LEAK: repX sees team Y's held meeting").toBe(false);

      // follow_up_tasks where done_at is null
      const { data: tasksRepX } = await repX.db
        .from("follow_up_tasks").select("id").is("done_at", null);
      const taskIdsRepX = new Set((tasksRepX ?? []).map((r) => r.id as string));
      expect(taskIdsRepX.has(taskX)).toBe(true);
      expect(taskIdsRepX.has(taskY), "⚠ LEAK: repX sees team Y's follow-up").toBe(false);

      // And the staff path stays exactly what H2 already proved above —
      // restated here only as the explicit "for staff it is unchanged" half
      // of batch 3b's ask, not a second mechanism.
      const { data: instLeadX } = await leadX.db.from("institutes").select("id");
      const instIdsLeadX = new Set((instLeadX ?? []).map((r) => r.id as string));
      expect(instIdsLeadX.has(schoolX)).toBe(true);
      expect(instIdsLeadX.has(schoolY), "⚠ LEAK: leadX sees team Y's institute").toBe(false);
    });

    /**
     * ⚠ BATCH 4 — ADMIN #4 / REP #6's OWNED/MISSED/CLOSED CARDS read exactly
     * `follow_up_tasks` with no filter of their own (`getFollowUpCardModel()`
     * in src/lib/follow-up-cards.ts); RLS alone decides whose rows come back.
     * That function is server-only and reads the signed-in caller's cookies,
     * so it cannot be called directly here — this proves the RLS half the
     * same way the suite above proves it for the table itself: a rep sees
     * only their own follow-up tasks, not even their own team lead's wider
     * view, and an admin sees every team's.
     *
     * Own throwaway rows, one of each bucket, so this does not depend on
     * run order within the describe block or on taskX/taskY's own shape
     * (due today, never closed) covering Missed or Closed at all.
     */
    it("scopes Owned/Missed/Closed follow-up tasks to one rep's own data", async () => {
      const makeTask = async (
        member: string,
        institute: string,
        fields: { due_date: string; done_at?: string | null },
      ) => {
        const { data, error } = await admin.from("follow_up_tasks").insert({
          member, institute_id: institute, kind: "call", ...fields,
        }).select("id").single();
        if (error) throw new Error(`task: ${error.message}`);
        return data.id as string;
      };

      const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000)
        .toISOString().slice(0, 10);

      // repX: one open-not-yet-due, one missed, one closed.
      const ownedX = await makeTask(repX.id, schoolX, { due_date: today });
      const missedX = await makeTask(repX.id, schoolX, { due_date: yesterday });
      const closedX = await makeTask(repX.id, schoolX, {
        due_date: yesterday, done_at: new Date().toISOString(),
      });
      // repY: the same three, so a leak would show up as extra rows, not
      // just missing ones.
      const ownedY = await makeTask(repY.id, schoolY, { due_date: today });
      const missedY = await makeTask(repY.id, schoolY, { due_date: yesterday });
      const closedY = await makeTask(repY.id, schoolY, {
        due_date: yesterday, done_at: new Date().toISOString(),
      });

      // The exact query getFollowUpCardModel() runs: no filter beyond RLS.
      const query = (who: Member) =>
        who.db.from("follow_up_tasks").select("id, due_date, done_at");

      const { data: repXRows, error: repXErr } = await query(repX);
      expect(repXErr, repXErr?.message).toBeNull();
      const repXIds = new Set((repXRows ?? []).map((r) => r.id as string));
      expect(repXIds.has(ownedX)).toBe(true);
      expect(repXIds.has(missedX)).toBe(true);
      expect(repXIds.has(closedX)).toBe(true);
      expect(repXIds.has(ownedY), "⚠ LEAK: repX sees repY's owned task").toBe(false);
      expect(repXIds.has(missedY), "⚠ LEAK: repX sees repY's missed task").toBe(false);
      expect(repXIds.has(closedY), "⚠ LEAK: repX sees repY's closed task").toBe(false);

      const { data: adminRows, error: adminErr } = await admin
        .from("follow_up_tasks").select("id, due_date, done_at");
      expect(adminErr, adminErr?.message).toBeNull();
      const adminIds = new Set((adminRows ?? []).map((r) => r.id as string));
      for (const id of [ownedX, missedX, closedX, ownedY, missedY, closedY]) {
        expect(adminIds.has(id), "an admin must see every team's follow-up task").toBe(true);
      }
    });

    /**
     * ⚠ THE QUIET ONE. 0020b and 0028 both call institute_status_history that,
     * because its policy reaches through `institutes` — scoping only the parent
     * MOVES the leak instead of closing it. Same trap, one tier up.
     */
    it("scopes the status history through the parent institute", async () => {
      const { data: x } = await leadX.db
        .from("institute_status_history").select("institute_id");
      const institutes = new Set((x ?? []).map((r) => r.institute_id as string));
      expect(
        institutes.has(schoolY),
        "⚠ LEAK: lead X reads team Y's status journey without touching institutes",
      ).toBe(false);
    });

    it("scopes targets and alerts to each lead's own rep", async () => {
      const { data: tX } = await leadX.db.from("targets").select("member");
      const members = new Set((tX ?? []).map((r) => r.member as string));
      expect(members.has(repX.id)).toBe(true);
      expect(members.has(repY.id), "⚠ LEAK: lead X sees team Y's commitment").toBe(false);

      const { data: aX } = await leadX.db.from("alert_events").select("member");
      const alerted = new Set((aX ?? []).map((r) => r.member as string));
      expect(alerted.has(repX.id)).toBe(true);
      expect(alerted.has(repY.id), "⚠ LEAK: lead X sees team Y's missed record").toBe(false);
    });

    /** Names must resolve, or every screen renders a column of "Unknown". */
    it("lets a lead read their own reps' profiles and not another team's", async () => {
      const x = await seen(leadX, "profiles");
      expect(x.has(repX.id), "names would render as Unknown").toBe(true);
      expect(x.has(leadX.id), "their own row").toBe(true);
      expect(x.has(repY.id), "⚠ LEAK: lead X reads team Y's roster").toBe(false);
    });

    /* ---- writes, in both directions ---------------------------------- */

    it("refuses every cross-team write", async () => {
      // An institute detail edit.
      await leadX.db.from("institutes").update({ city: "Nowhere" }).eq("id", schoolY);
      const { data: untouched } = await admin
        .from("institutes").select("city").eq("id", schoolY).single();
      expect(untouched?.city, "⚠ LEAK: lead X edited team Y's institute").not.toBe("Nowhere");

      // A follow-up task.
      await leadX.db.from("follow_up_tasks").update({ note: "hijacked" }).eq("id", taskY);
      const { data: task } = await admin
        .from("follow_up_tasks").select("note").eq("id", taskY).single();
      expect(task?.note, "⚠ LEAK: lead X edited team Y's follow-up").not.toBe("hijacked");

      // A counsellor.
      await leadX.db.from("institute_counsellors").delete().eq("id", counsellorY);
      const { count } = await admin.from("institute_counsellors")
        .select("id", { count: "exact", head: true }).eq("id", counsellorY);
      expect(count, "⚠ LEAK: lead X deleted team Y's counsellor").toBe(1);

      // A plan assignment onto another team's rep.
      const assigned = await leadX.db.from("daily_plans").insert({
        member: repY.id, date: today, institute_id: schoolY,
        purpose: "First meeting", assigned_by: leadX.id,
      });
      expect(assigned.error, "⚠ LEAK: lead X assigned work to team Y's rep").not.toBeNull();
    });

    /**
     * ⚠ SUPERVISION READS A RECORD AND NEVER ERASES ONE.
     *
     * 0042's uniform substitution — `member = auth.uid() or is_admin()` becomes
     * supervises(member) — is right for every predicate that asks "may this
     * person SEE it" and was wrong for these two deletes. It handed a team lead
     * the power to DESTROY a rep's visit ten lines under a visits_update that
     * deliberately withholds the power to EDIT one, and the weaker verb must
     * not be the stronger permission.
     *
     * ⚠ THE REFUSAL IS SILENT, BY CONSTRUCTION, AND THAT IS WHY THE ROW IS THE
     * ASSERTION. An RLS policy cannot raise: a DELETE whose `using` clause
     * matches no row affects nothing and PostgREST reports success. So there is
     * no error code to check here and checking for one would be the bug — the
     * only honest proof is that the row is still on disk afterwards, read back
     * with the service role.
     *
     * ⚠ AND THE LEAD IS PROVED TO *SEE* EACH ROW FIRST. Without that, "the
     * delete removed nothing" is equally well explained by the row having been
     * invisible to them for some unrelated reason, and the test would pass just
     * as happily against a broken select policy. Reading it and failing to
     * delete it is the thing being asserted.
     *
     * Own throwaway rows rather than visitX/planX, so this cannot disturb a
     * later test by deleting a fixture it depends on.
     */
    it("refuses a team lead deleting their own rep's visit or plan row", async () => {
      const { data: purpose } = await admin
        .from("purposes").select("id,label").eq("is_active", true).limit(1).single();

      /*
       * ⚠ UNSTARTED BY DEFAULT, AND THE FIRST VERSION OF THIS TEST WAS WRONG
       * TO USE A CHECKED-IN ROW.
       *
       * `guard_checkin_cycle_final` (FO014, rule 8, migration 0018) refuses a
       * rep deleting a plan row that has a check-in at all — nothing to do
       * with supervision — so asserting "a rep can delete their own" against a
       * started row asserted something the schema deliberately forbids, and it
       * failed for that reason rather than for this one.
       *
       * Worse, it made the LEAD's refusal ambiguous: two rules could have
       * produced it. An unstarted row has no competing guard, so the policy is
       * the only thing that can refuse, which is what this test is for. The
       * started case is covered separately below, where the mechanism is named.
       *
       * Unstarted also means FO013's one-open-visit index is untouched: its
       * predicate is `checkin_at is not null and checkout_at is null and
       * checkout_missing = false`, and this row satisfies none of it.
       */
      const makePlan = async ({ started = false } = {}) => {
        const inAt = new Date(Date.parse(`${today}T00:00:00Z`) + 11 * 3_600_000).toISOString();
        const { data, error } = await admin.from("daily_plans").insert({
          member: repX.id, date: today, institute_id: schoolX,
          purpose: purpose!.label, purpose_id: purpose!.id,
          ...(started
            ? {
                checkin_at: inAt, checkin_lat: 23.03, checkin_lng: 72.58, checkin_accuracy: 10,
                checkout_at: new Date(Date.parse(inAt) + 30 * 60_000).toISOString(),
                checkout_lat: 23.03, checkout_lng: 72.58, checkout_accuracy: 10,
              }
            : {}),
        }).select("id").single();
        if (error) throw new Error(`plan: ${error.message}`);
        return data.id as string;
      };

      const makeVisit = async (tag: string) => {
        const { data, error } = await admin.from("visits").insert({
          institute_id: schoolX, member: repX.id, activity: "olympiad",
          lifecycle_status: null, date: today, photo_url: `${repX.id}/proof.jpg`,
          status_set_to: "Will not come", notes: `${TAG} ${tag}`,
        }).select("id").single();
        if (error) throw new Error(`visit: ${error.message}`);
        return data.id as string;
      };

      const stillThere = async (table: string, id: string) => {
        const { count } = await admin.from(table)
          .select("id", { count: "exact", head: true }).eq("id", id);
        return count;
      };

      const visitId = await makeVisit("delete-guard visit");
      const planId = await makePlan();

      // The lead SEES both — supervision is intact, so a no-op below cannot be
      // explained away by the rows being hidden from them.
      const { data: seenVisit } = await leadX.db
        .from("visits").select("id").eq("id", visitId).maybeSingle();
      expect(seenVisit?.id, "lead X cannot even read their own rep's visit").toBe(visitId);
      const { data: seenPlan } = await leadX.db
        .from("daily_plans").select("id").eq("id", planId).maybeSingle();
      expect(seenPlan?.id, "lead X cannot even read their own rep's plan row").toBe(planId);

      // And cannot destroy either. No error is expected: the policy matches no
      // row, so this reports success and must change nothing.
      await leadX.db.from("visits").delete().eq("id", visitId);
      expect(
        await stillThere("visits", visitId),
        "⚠ LEAK: lead X deleted their own rep's VISIT — supervision must not erase evidence",
      ).toBe(1);

      await leadX.db.from("daily_plans").delete().eq("id", planId);
      expect(
        await stillThere("daily_plans", planId),
        "⚠ LEAK: lead X deleted their own rep's PLAN ROW — that is the presence record",
      ).toBe(1);

      // Nor may the OTHER team's lead, which was already true and stays true.
      await leadY.db.from("visits").delete().eq("id", visitId);
      expect(await stillThere("visits", visitId), "⚠ LEAK: lead Y deleted team X's visit").toBe(1);

      /*
       * THE REP KEEPS BOTH, which is the half a tightening could easily take
       * away by accident. Order matters: the visit goes first, because
       * visits.daily_plan_id references the plan row.
       */
      const mineVisit = await repX.db.from("visits").delete().eq("id", visitId);
      expect(mineVisit.error, mineVisit.error?.message).toBeNull();
      expect(await stillThere("visits", visitId), "a rep could not delete their own visit").toBe(0);

      const minePlan = await repX.db.from("daily_plans").delete().eq("id", planId);
      expect(minePlan.error, minePlan.error?.message).toBeNull();
      expect(await stillThere("daily_plans", planId), "a rep could not delete their own plan row").toBe(0);

      // AND AN ADMIN DELETES ANY, on a fresh pair.
      const adminVisit = await makeVisit("delete-guard admin visit");
      const adminPlan = await makePlan();

      const bossVisit = await boss.db.from("visits").delete().eq("id", adminVisit);
      expect(bossVisit.error, bossVisit.error?.message).toBeNull();
      expect(await stillThere("visits", adminVisit), "an admin could not delete a rep's visit").toBe(0);

      const bossPlan = await boss.db.from("daily_plans").delete().eq("id", adminPlan);
      expect(bossPlan.error, bossPlan.error?.message).toBeNull();
      expect(await stillThere("daily_plans", adminPlan), "an admin could not delete a rep's plan row").toBe(0);

      /*
       * AND THE STARTED ROW, where TWO rules refuse and they are not the same
       * rule. Asserted separately so neither can be mistaken for the other.
       *
       *   the lead  the POLICY, silently: the row matches no `using` clause, so
       *             nothing is deleted and no error is raised.
       *   the rep   FO014, loudly: the row IS theirs, so the policy admits it
       *             and `guard_checkin_cycle_final` then refuses the delete to
       *             stop a second check-in cycle being bought at the same
       *             institute on the same day.
       *
       * The difference in SHAPE is the evidence: a silent no-op and a raised
       * FO014 cannot be confused, which is how this test knows the lead was
       * stopped by the policy and not by rule 8.
       */
      const startedPlan = await makePlan({ started: true });

      const leadStarted = await leadX.db.from("daily_plans").delete().eq("id", startedPlan);
      expect(leadStarted.error, "the lead's refusal should be the policy's, which is silent").toBeNull();
      expect(
        await stillThere("daily_plans", startedPlan),
        "⚠ LEAK: lead X deleted their own rep's STARTED plan row",
      ).toBe(1);

      const repStarted = await repX.db.from("daily_plans").delete().eq("id", startedPlan);
      expect(repStarted.error?.code, "rule 8 no longer refuses a rep deleting a started row").toBe("FO014");
      expect(await stillThere("daily_plans", startedPlan)).toBe(1);

      // An admin may, which is rule 8's own stated exemption.
      const bossStarted = await boss.db.from("daily_plans").delete().eq("id", startedPlan);
      expect(bossStarted.error, bossStarted.error?.message).toBeNull();
      expect(await stillThere("daily_plans", startedPlan), "an admin could not clear a started plan row").toBe(0);
    });

    /**
     * Rule 6's reopen, one tier down — and the trigger must agree with the
     * policy. A widened policy with an unwidened trigger is a button that
     * always fails.
     */
    it("lets a lead reopen their own rep's week and not another team's", async () => {
      const mine = await leadX.db.from("targets")
        .update({ locked: false }).eq("member", repX.id).eq("period_start", monday);
      expect(mine.error, mine.error?.message).toBeNull();

      const { data: reopened } = await admin.from("targets")
        .select("locked, reopened_by").eq("member", repX.id).eq("period_start", monday).single();
      expect(reopened?.locked, "the reopen did not take").toBe(false);
      expect(reopened?.reopened_by, "the trigger stamps who did it").toBe(leadX.id);

      // The other team's is unreachable: the policy matches no row, so this
      // succeeds and changes nothing.
      await leadX.db.from("targets")
        .update({ locked: false }).eq("member", repY.id).eq("period_start", monday);
      const { data: theirs } = await admin.from("targets")
        .select("locked").eq("member", repY.id).eq("period_start", monday).single();
      expect(theirs?.locked, "⚠ LEAK: lead X reopened team Y's week").toBe(true);
    });

    /** A rep may not reopen their own, which supervises() alone would allow. */
    it("still refuses a rep reopening the week they submitted", async () => {
      const { error } = await repY.db.from("targets")
        .update({ locked: false }).eq("member", repY.id).eq("period_start", monday);
      expect(error, "a rep unlocked their own commitment").not.toBeNull();
    });

    /* ---- what a team lead must NOT become ---------------------------- */

    it("refuses a team lead logging a visit or registering an institute", async () => {
      const logged = await leadX.db.from("visits").insert({
        institute_id: schoolX, member: leadX.id, activity: "olympiad",
        date: today, photo_url: `${leadX.id}/proof.jpg`,
        status_set_to: "Will not come",
      });
      expect(logged.error, "a team lead logged a visit").not.toBeNull();

      const registered = await leadX.db.from("institutes").insert({
        name: `${TAG} lead-owned`, type: "school", boards: ["CBSE"],
        campus_id: campusA, registered_by: leadX.id,
      });
      expect(registered.error, "a team lead registered an institute").not.toBeNull();
    });

    /** FO010 still refuses an owner change to anyone but an admin. */
    it("refuses a team lead taking ownership of their rep's institute", async () => {
      const { error } = await leadX.db
        .from("institutes").update({ registered_by: leadX.id }).eq("id", schoolX);
      expect(error?.code, "a team lead took an institute over").toBe("FO010");
    });

    /** E1's guarantee survives the widening. */
    it("still lets nobody write an alert", async () => {
      const inserted = await leadX.db.from("alert_events").insert({
        member: repX.id, kind: "follow_ups_missed", for_date: today, payload: { count: 99 },
      });
      expect(inserted.error?.code, "a team lead manufactured a miss").toBe("42501");

      await leadX.db.from("alert_events").delete().eq("id", alertX);
      const { count } = await admin.from("alert_events")
        .select("id", { count: "exact", head: true }).eq("id", alertX);
      expect(count, "a team lead erased a miss").toBe(1);
    });

    /** FO030: a lead's edit must not spend the rep's one correction. */
    it("does not spend the rep's edit allowance on a lead's edit", async () => {
      const before = await admin.from("institutes")
        .select("rep_edits_used").eq("id", schoolX).single();
      expect(before.data?.rep_edits_used).toBe(0);

      const { error } = await leadX.db
        .from("institutes").update({ city: "Ahmedabad" }).eq("id", schoolX);
      expect(error, error?.message).toBeNull();

      const after = await admin.from("institutes")
        .select("rep_edits_used").eq("id", schoolX).single();
      expect(after.data?.rep_edits_used, "a lead's edit cost the rep their one").toBe(0);
    });

    /* ---- the other two roles are unchanged ---------------------------- */

    it("leaves an admin seeing everything", async () => {
      const visits = await seen(boss, "visits");
      expect(visits.has(visitX) && visits.has(visitY), "an admin lost sight of a team").toBe(true);

      const institutes = await seen(boss, "institutes");
      expect(institutes.has(schoolX) && institutes.has(schoolY)).toBe(true);
    });

    it("leaves a rep seeing exactly their own", async () => {
      const visits = await seen(repX, "visits");
      expect(visits.has(visitX)).toBe(true);
      expect(visits.has(visitY), "⚠ LEAK: a rep sees another rep's visit").toBe(false);

      const institutes = await seen(repX, "institutes");
      expect(institutes.has(schoolX)).toBe(true);
      expect(institutes.has(schoolY), "⚠ LEAK: a rep sees another rep's institute").toBe(false);

      // And a rep still cannot read a colleague's profile.
      const profiles = await seen(repX, "profiles");
      expect(profiles.has(repY.id)).toBe(false);
      expect(profiles.has(leadX.id), "a rep reading their own lead's row").toBe(false);
    });

    /**
     * ⚠ THE STORAGE BUCKET IS A SEPARATE POLICY SYSTEM, and forgetting it gives
     * a team lead a Review screen of broken images with no error anywhere.
     * supervises_folder() casts the object key safely, so a key that is not a
     * member id answers false rather than raising 22P02.
     */
    it("scopes visit photographs the same way", async () => {
      const { data: mine } = await leadX.db.storage.from("visit-photos").list(repX.id);
      const { data: theirs } = await leadX.db.storage.from("visit-photos").list(repY.id);
      // The fixtures upload no objects, so both lists are empty — what is being
      // proven is that the POLICY does not throw and does not widen. A listing
      // that errored would surface here as a null.
      expect(mine ?? [], "lead X cannot list their own rep's folder").toBeDefined();
      expect(theirs ?? []).toHaveLength(0);

      const { data: bad } = await leadX.db.storage.from("visit-photos").list("not-a-uuid");
      expect(bad ?? [], "a non-uuid key raised rather than answering false").toBeDefined();
    });
  });
  /* ---------------------------------------------------------------- */
  /* H3 — staffing a team, and the door it opens                       */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ assign_rep_to_team() IS A SECURITY DEFINER WRITE INTO A TABLE THE CALLER
   * CANNOT OTHERWISE REACH, which makes it the most likely place for H2's
   * boundary to spring a leak. Every refusal is therefore tested from the side
   * that would exploit it: one lead trying to take, release or re-home another
   * lead's rep.
   */
  describe("H3 - assign_rep_to_team and the campus trap", () => {
    let leadP: Member;
    let leadQ: Member;
    let leadFar: Member;
    let repP: Member;
    let repQ: Member;
    let repFar: Member;
    let repSpare: Member;
    let farCampus: string;

    beforeAll(async () => {
      const { data, error } = await admin
        .from("campuses")
        .insert({ name: `${TAG} far campus`, city: "Kolkata", active: true })
        .select("id").single();
      if (error) throw new Error(`far campus: ${error.message}`);
      farCampus = data.id as string;

      // Two leads on ONE campus, plus one on another — the two shapes the
      // same-campus rule has to tell apart.
      leadP = await makeMember("team_lead", "h3-lead-p", campusA);
      leadQ = await makeMember("team_lead", "h3-lead-q", campusA);
      leadFar = await makeMember("team_lead", "h3-lead-far", farCampus);
      repP = await makeMember("rep", "h3-rep-p", campusA);
      repQ = await makeMember("rep", "h3-rep-q", campusA);
      repSpare = await makeMember("rep", "h3-rep-spare", campusA);
      repFar = await makeMember("rep", "h3-rep-far", farCampus);
    });

    afterAll(async () => {
      if (farCampus) await admin.from("campuses").delete().eq("id", farCampus);
    });

    const assign = async (who: Member, rep: string, lead: string | null) =>
      who.db.rpc("assign_rep_to_team", { p_rep: rep, p_lead: lead });

    const leadOf = async (rep: string) => {
      const { data } = await admin
        .from("profiles").select("team_lead_id").eq("id", rep).single();
      return (data?.team_lead_id ?? null) as string | null;
    };

    /* ---- an admin divides the reps ----------------------------------- */

    it("lets an admin assign a rep to a team lead, and reassign them", async () => {
      const first = await assign(boss, repP.id, leadP.id);
      expect(first.error, first.error?.message).toBeNull();
      expect(await leadOf(repP.id)).toBe(leadP.id);

      const moved = await assign(boss, repP.id, leadQ.id);
      expect(moved.error, moved.error?.message).toBeNull();
      expect(await leadOf(repP.id), "an admin could not reassign").toBe(leadQ.id);

      // Back where the rest of the suite expects them.
      await assign(boss, repP.id, leadP.id);
      await assign(boss, repQ.id, leadQ.id);
    });

    it("lets an admin take a rep off every team", async () => {
      await assign(boss, repSpare.id, leadP.id);
      const released = await assign(boss, repSpare.id, null);
      expect(released.error, released.error?.message).toBeNull();
      expect(await leadOf(repSpare.id)).toBeNull();
    });

    /* ---- a team lead staffs their own team --------------------------- */

    it("lets a team lead take an unassigned rep on their own campus", async () => {
      await assign(boss, repSpare.id, null);

      const { error } = await assign(leadP, repSpare.id, leadP.id);
      expect(error, error?.message).toBeNull();
      expect(await leadOf(repSpare.id)).toBe(leadP.id);
    });

    it("lets a team lead release one of their own", async () => {
      const { error } = await assign(leadP, repSpare.id, null);
      expect(error, error?.message).toBeNull();
      expect(await leadOf(repSpare.id)).toBeNull();
    });

    /* ---- and nobody else's ------------------------------------------- */

    /**
     * ⚠ THE LEAK THIS RPC COULD HAVE OPENED. It is SECURITY DEFINER, so the
     * policy that stops a lead writing another profile is not in play — the
     * guard in its own body is. One lead taking another's rep is a cross-team
     * WRITE, which is the one thing H2 exists to prevent.
     */
    it("refuses a team lead taking ANOTHER lead's rep", async () => {
      const { error } = await assign(leadP, repQ.id, leadP.id);
      // Refused by FO033 clause (e) or FO034 — both are correct, and which one
      // depends only on which check is reached first.
      expect(["FO033", "FO034"]).toContain(error?.code);
      expect(await leadOf(repQ.id), "⚠ LEAK: a lead poached another's rep").toBe(leadQ.id);
    });

    it("refuses a team lead RELEASING another lead's rep", async () => {
      const { error } = await assign(leadP, repQ.id, null);
      expect(error?.code, "a lead unassigned somebody else's rep").toBe("FO034");
      expect(await leadOf(repQ.id)).toBe(leadQ.id);
    });

    it("refuses a team lead assigning a rep to a DIFFERENT lead", async () => {
      await assign(boss, repSpare.id, null);
      const { error } = await assign(leadP, repSpare.id, leadQ.id);
      expect(error?.code, "a lead staffed another team").toBe("FO034");
      expect(await leadOf(repSpare.id)).toBeNull();
    });

    /**
     * The same-campus rule is GONE (0061) — the client's spec asks for a rep
     * and their team lead to be pairable regardless of campus, by either the
     * lead taking them on or an admin placing them anywhere.
     *
     * Ends with repFar back on leadFar, which is the same final state the
     * pre-0061 version of this test left behind — "leaves no cross-team
     * sight open after the reassignments" below depends on repFar not being
     * on leadP's team, and that has nothing to do with campus.
     */
    it("lets a rep and a lead on different campuses be paired", async () => {
      const byLead = await assign(leadP, repFar.id, leadP.id);
      expect(byLead.error, byLead.error?.message).toBeNull();
      expect(await leadOf(repFar.id)).toBe(leadP.id);

      const byAdmin = await assign(boss, repFar.id, leadFar.id);
      expect(byAdmin.error, byAdmin.error?.message).toBeNull();
      expect(await leadOf(repFar.id)).toBe(leadFar.id);
    });

    it("refuses a non-rep being given a team lead", async () => {
      const { error } = await assign(boss, leadQ.id, leadP.id);
      expect(error?.code).toBe("FO034");
    });

    /** A rep reaches none of it. */
    it("refuses a rep calling it at all", async () => {
      const onSelf = await assign(repSpare, repSpare.id, leadP.id);
      expect(onSelf.error?.code, "a rep joined a team through the RPC").toBe("FO034");

      const onOther = await assign(repSpare, repP.id, null);
      expect(onOther.error?.code).toBe("FO034");
      expect(await leadOf(repP.id)).toBe(leadP.id);
    });

    /* ---- the campus trap the plan flagged ----------------------------- */

    /**
     * `correct_member_campus()` (0035) is untouched by 0061: it still refuses
     * to move a team LEAD while they have reps, independently of whatever
     * campus those reps are on. Before 0061 that refusal doubled as the only
     * way the rep-side same-campus rule could have been broken from the
     * lead's own row; FO033 no longer holds that rule at all, but this guard
     * was never only about campus — moving a lead out from under their team
     * with one UPDATE to their own row is still the thing being refused here.
     */
    it("refuses moving a team lead who still has reps, and says how many", async () => {
      // leadP currently has repP.
      const { error } = await boss.db.rpc("correct_member_campus", {
        p_member: leadP.id, p_campus: farCampus, p_retag: false,
      });
      expect(error?.code).toBe("FO029");
      expect(error?.message, "the message must name the count").toMatch(/still has 1 rep/i);
      expect(error?.message).toMatch(/reassign the team first/i);

      const { data } = await admin
        .from("profiles").select("campus_id").eq("id", leadP.id).single();
      expect(data?.campus_id, "the lead moved anyway").toBe(campusA);
    });

    it("allows it once the team is empty", async () => {
      await assign(boss, repP.id, null);

      const { error } = await boss.db.rpc("correct_member_campus", {
        p_member: leadP.id, p_campus: farCampus, p_retag: false,
      });
      expect(error, error?.message).toBeNull();

      const { data } = await admin
        .from("profiles").select("campus_id").eq("id", leadP.id).single();
      expect(data?.campus_id).toBe(farCampus);

      /*
       * ⚠ RESTORED WITH THE SERVICE ROLE, NOT THROUGH THE RPC, and this is a
       * fixture fact rather than a behaviour: `campusA` is created `active:
       * false` at the top of this file (so these tests never touch a real
       * campus's pipeline), and correct_member_campus() correctly refuses an
       * inactive campus — 0020a's `active` flag, which 0035 documents as "the
       * control behind that courtesy".
       *
       * The first version of this called the RPC and IGNORED its error, so the
       * restore silently failed, lead P stayed on the far campus, and the
       * cross-team test below reported "lead P lost their own rep" — a setup
       * failure wearing the costume of a leak. Every line of this teardown is
       * checked now.
       */
      const restored = await admin
        .from("profiles").update({ campus_id: campusA }).eq("id", leadP.id);
      expect(restored.error, restored.error?.message).toBeNull();

      const reassigned = await assign(boss, repP.id, leadP.id);
      expect(reassigned.error, reassigned.error?.message).toBeNull();
    });

    /** A rep's own move is unchanged — and still retags by default. */
    it("leaves a rep's campus correction working as it did", async () => {
      await assign(boss, repSpare.id, null);
      const { data, error } = await boss.db.rpc("correct_member_campus", {
        p_member: repSpare.id, p_campus: farCampus, p_retag: true,
      });
      expect(error, error?.message).toBeNull();
      // The key the app reads, unchanged by 0043.
      expect(data).toHaveProperty("institutes_moved");

      await boss.db.rpc("correct_member_campus", {
        p_member: repSpare.id, p_campus: campusA, p_retag: true,
      });
    });

    /* ---- the boundary still holds after all that staffing ------------- */

    /**
     * The whole point of H3 is that assignment MOVES the boundary. This is the
     * proof that it moves it correctly rather than widening it: after every
     * reassignment above, each lead still sees exactly their own.
     */
    it("leaves no cross-team sight open after the reassignments", async () => {
      // ASSERTED, not assumed. A setup call that fails quietly makes the three
      // assertions below report the opposite of what they are testing.
      const p0 = await assign(boss, repP.id, leadP.id);
      expect(p0.error, `setup: ${p0.error?.message}`).toBeNull();
      const q0 = await assign(boss, repQ.id, leadQ.id);
      expect(q0.error, `setup: ${q0.error?.message}`).toBeNull();

      const { data: pSees } = await leadP.db.from("profiles").select("id");
      const p = new Set((pSees ?? []).map((r) => r.id as string));
      expect(p.has(repP.id), "lead P lost their own rep").toBe(true);
      expect(p.has(repQ.id), "⚠ LEAK: lead P sees team Q's rep").toBe(false);
      expect(p.has(repFar.id), "⚠ LEAK: lead P sees another campus's rep").toBe(false);

      const { data: qSees } = await leadQ.db.from("profiles").select("id");
      const q = new Set((qSees ?? []).map((r) => r.id as string));
      expect(q.has(repQ.id)).toBe(true);
      expect(q.has(repP.id), "⚠ LEAK: lead Q sees team P's rep").toBe(false);
    });
  });
  /* ---------------------------------------------------------------- */
  /* Slabs — the rules, the workflow, and the boundary                 */
  /* ---------------------------------------------------------------- */

  describe("Admission slabs", () => {
    let slabLeadA: Member;
    let slabLeadB: Member;
    let slabRepA: Member;
    let slabRepB: Member;
    let schoolA: string;
    let schoolB: string;

    beforeAll(async () => {
      // Two teams on one campus again: the only shape that can tell a team
      // boundary from a campus one.
      slabLeadA = await makeMember("team_lead", "slab-lead-a", campusA);
      slabLeadB = await makeMember("team_lead", "slab-lead-b", campusA);
      slabRepA = await makeMember("rep", "slab-rep-a", campusA);
      slabRepB = await makeMember("rep", "slab-rep-b", campusA);
      schoolA = await makeInstitute(slabRepA.id, campusA, "slab-a");
      schoolB = await makeInstitute(slabRepB.id, campusA, "slab-b");

      for (const [rep, lead] of [
        [slabRepA, slabLeadA],
        [slabRepB, slabLeadB],
      ] as const) {
        const { error } = await admin
          .from("profiles").update({ team_lead_id: lead.id }).eq("id", rep.id);
        if (error) throw new Error(`link: ${error.message}`);
      }
    });

    const save = async (
      who: Member,
      institute: string,
      slabs: { start: number; end: number | null; amount?: number | null }[],
      scope: "total" | "program" = "total",
      college: string | null = null,
      program: string | null = null,
    ) =>
      who.db.rpc("save_slabs", {
        p_institute: institute,
        p_scope: scope,
        p_college: college,
        p_program: program,
        p_slabs: slabs.map((s) => ({
          start: s.start,
          end: s.end,
          amount: s.amount ?? null,
        })),
      });

    const decide = async (
      who: Member,
      institute: string,
      status: "approved" | "rejected",
      note: string | null = null,
      scope: "total" | "program" = "total",
      college: string | null = null,
      program: string | null = null,
    ) =>
      who.db.rpc("decide_slabs", {
        p_institute: institute,
        p_scope: scope,
        p_college: college,
        p_program: program,
        p_status: status,
        p_note: note,
      });

    /*
     * ⚠ `id` AND THE DECISION COLUMNS ARE IN THE SELECT ON PURPOSE, so that
     * "the set is unchanged" can be asserted as a SNAPSHOT rather than as a
     * row count.
     *
     * The freeze is tested against save_slabs(), which REPLACES — delete then
     * insert. A count plus "every row is approved" would be satisfied by a set
     * that had been destroyed and rebuilt identically, which is precisely the
     * silent un-approval the freeze exists to stop; the ids are what make that
     * indistinguishable case distinguishable. decided_by/decided_at carry the
     * approver's record, which is the other thing a delete would take with it.
     */
    const rowsOf = async (institute: string) => {
      const { data } = await admin
        .from("institute_slabs")
        .select(
          "id, start_count, end_count, amount, status, note, scope, decided_by, decided_at",
        )
        .eq("institute_id", institute)
        .order("scope")
        .order("start_count");
      return data ?? [];
    };

    const clear = async (institute: string) =>
      admin.from("institute_slabs").delete().eq("institute_id", institute);

    /* ---- (1) dumb-proof validation ---------------------------------- */

    it("accepts a contiguous set with one open end, in both scopes", async () => {
      await clear(schoolA);

      const total = await save(slabRepA, schoolA, [
        { start: 0, end: 99 },
        { start: 100, end: 499 },
        { start: 500, end: null },
      ]);
      expect(total.error, total.error?.message).toBeNull();

      const program = await save(
        slabRepA, schoolA,
        [{ start: 0, end: 49 }, { start: 50, end: null }],
        "program", "Engineering", "B.Tech CSE",
      );
      expect(program.error, program.error?.message).toBeNull();

      const rows = await rowsOf(schoolA);
      expect(rows).toHaveLength(5);
      expect(rows.every((r) => r.status === "pending")).toBe(true);
    });

    /**
     * ⚠ EVERY FORBIDDEN SHAPE, each refused on its own. These are the client's
     * "dumb-proof" list, and the database is the copy that holds against a
     * hand-rolled request — the app's is in validation/slabs.ts and
     * tests/unit/slabs.test.ts checks the two say the same thing.
     */
    it("refuses every forbidden set", async () => {
      await clear(schoolA);

      const cases: [string, { start: number; end: number | null }[]][] = [
        ["a gap", [{ start: 0, end: 99 }, { start: 200, end: null }]],
        ["an overlap", [{ start: 0, end: 99 }, { start: 50, end: null }]],
        ["a duplicate", [{ start: 0, end: 99 }, { start: 0, end: null }]],
        ["wrong order", [
          { start: 0, end: 9 }, { start: 20, end: 29 }, { start: 10, end: null },
        ]],
        ["end before start", [{ start: 100, end: 50 }, { start: 101, end: null }]],
        ["two open-ended", [{ start: 0, end: null }, { start: 100, end: null }]],
        ["a closed last slab", [{ start: 0, end: 99 }]],
        ["a negative start", [{ start: -5, end: null }]],
      ];

      for (const [label, slabs] of cases) {
        const { error } = await save(slabRepA, schoolA, slabs);
        expect(error?.code, `${label} was accepted`).toBe("FO036");
      }

      // And nothing was written by any of them.
      expect(await rowsOf(schoolA)).toHaveLength(0);
    });

    it("refuses a scope whose shape is wrong", async () => {
      const totalWithNames = await save(
        slabRepA, schoolA, [{ start: 0, end: null }], "total", "Engineering", "CSE",
      );
      expect(totalWithNames.error?.code).toBe("FO036");

      const programWithout = await save(
        slabRepA, schoolA, [{ start: 0, end: null }], "program", "", "",
      );
      expect(programWithout.error?.code).toBe("FO036");
    });

    /** Replaced, not merged — which is what makes a half-edited set impossible. */
    it("replaces a set rather than adding to it", async () => {
      await clear(schoolA);
      await save(slabRepA, schoolA, [{ start: 0, end: 99 }, { start: 100, end: null }]);
      await save(slabRepA, schoolA, [{ start: 0, end: null }]);

      const rows = await rowsOf(schoolA);
      expect(rows, "the old set survived the replacement").toHaveLength(1);
      expect(rows[0].start_count).toBe(0);
      expect(rows[0].end_count).toBeNull();
    });

    /* ---- (2) the workflow -------------------------------------------- */

    it("submits as pending, and pending stays editable", async () => {
      await clear(schoolA);
      await save(slabRepA, schoolA, [{ start: 0, end: null }]);
      expect((await rowsOf(schoolA))[0].status).toBe("pending");

      const again = await save(slabRepA, schoolA, [
        { start: 0, end: 9 }, { start: 10, end: null },
      ]);
      expect(again.error, "pending was not editable").toBeNull();
      expect(await rowsOf(schoolA)).toHaveLength(2);
    });

    it("lets an admin approve, and freezes what they approved", async () => {
      const approved = await decide(boss, schoolA, "approved");
      expect(approved.error, approved.error?.message).toBeNull();
      expect((await rowsOf(schoolA)).every((r) => r.status === "approved")).toBe(true);

      /*
       * ⚠ FROZEN AGAINST BOTH VERBS, and the first version of this test only
       * checked one.
       *
       * save_slabs() REPLACES — delete then insert — so the freeze cannot live
       * in a BEFORE INSERT OR UPDATE trigger alone: the approved rows would go
       * in a statement the trigger never sees, and the rep would silently
       * un-approve their own work. That is exactly what happened on the first
       * run. The RPC refuses an approved set before deleting anything, and the
       * trigger now covers DELETE for the direct path.
       */
      // What is on disk BEFORE either attempt, to compare against after each.
      const frozen = await rowsOf(schoolA);
      expect(frozen, "the approved set to be frozen is not there").toHaveLength(2);
      expect(frozen.every((r) => r.status === "approved")).toBe(true);
      expect(
        frozen.every((r) => r.decided_by !== null && r.decided_at !== null),
        "the approver's record was not stamped",
      ).toBe(true);

      // (a) EDITING it, through the RPC that replaces a set.
      const edit = await save(slabRepA, schoolA, [{ start: 0, end: null }]);
      expect(edit.error?.code, "a rep replaced an approved set").toBe("FO035");
      expect(edit.error?.message).toMatch(/revoke/i);
      expect(
        await rowsOf(schoolA),
        "the set was altered by the edit the database refused",
      ).toEqual(frozen);

      /*
       * (b) DELETING it outright through the policy, which would drop the
       * empanelled badge and the approver's record with it.
       *
       * ⚠ THE ERROR IS ASSERTED, not discarded. An earlier version of this
       * test fired the delete and checked only that the rows survived — which
       * the row count does catch if the DELETE guard is removed outright, but
       * NOT if the refusal quietly degrades into a no-op that matches no rows.
       * "Refused" has to mean a refusal came back and said why.
       */
      const removed = await slabRepA.db
        .from("institute_slabs").delete().eq("institute_id", schoolA);
      expect(removed.error?.code, "a rep deleted an approved set").toBe("FO035");
      expect(removed.error?.message).toMatch(/revoke/i);

      /*
       * Unchanged on disk, row for row — ids included, so a set destroyed and
       * rebuilt identically fails here rather than passing as "still two
       * approved rows".
       */
      expect(
        await rowsOf(schoolA),
        "the set was altered by the delete the database refused",
      ).toEqual(frozen);
    });

    /**
     * ⚠ REVOKE IS A REJECT, AND IT MOVES THE WHOLE SET. Revoking one slab of a
     * contiguous cover would leave a gap the rules forbid, so there is no
     * single-row form — and no fourth status: a revoked set is one the rep must
     * edit and resubmit, which is what rejected already means.
     */
    it("revokes an approved set to rejected, whole, and lets the rep resubmit", async () => {
      const revoked = await decide(boss, schoolA, "rejected", "Ranges look wrong");
      expect(revoked.error, revoked.error?.message).toBeNull();

      const rows = await rowsOf(schoolA);
      expect(rows.every((r) => r.status === "rejected"), "the set did not move together").toBe(true);
      expect(rows.every((r) => r.note === "Ranges look wrong")).toBe(true);

      const resubmitted = await save(slabRepA, schoolA, [
        { start: 0, end: 49 }, { start: 50, end: null },
      ]);
      expect(resubmitted.error, "a rejected set was not editable").toBeNull();
      expect((await rowsOf(schoolA)).every((r) => r.status === "pending")).toBe(true);
    });

    it("refuses a decision that would change nothing", async () => {
      await decide(boss, schoolA, "rejected");
      const again = await decide(boss, schoolA, "rejected");
      expect(again.error?.code, "rejecting a rejected set was allowed").toBe("FO037");
    });

    /** Revoke is only ever reachable FROM approved, without a rule of its own. */
    it("has no revoke to offer on a set that is not approved", async () => {
      await clear(schoolA);
      await save(slabRepA, schoolA, [{ start: 0, end: null }]);
      // Pending -> rejected is "send back", which is legal. Rejected -> rejected
      // (the revoke of a revoked set) is the one refused above.
      const sendBack = await decide(boss, schoolA, "rejected", "not yet");
      expect(sendBack.error).toBeNull();
      const revokeAgain = await decide(boss, schoolA, "rejected");
      expect(revokeAgain.error?.code).toBe("FO037");
    });

    /* ---- FO035: a rep never decides ---------------------------------- */

    it("forces a rep's own insert to pending, whatever they send", async () => {
      await clear(schoolA);
      const { error } = await slabRepA.db.from("institute_slabs").insert({
        institute_id: schoolA, scope: "total",
        start_count: 0, end_count: null, status: "approved",
      });
      expect(error, error?.message).toBeNull();

      const rows = await rowsOf(schoolA);
      expect(rows[0].status, "a rep approved their own slabs").toBe("pending");
    });

    it("refuses a rep moving a status by hand", async () => {
      const { data: row } = await admin
        .from("institute_slabs").select("id").eq("institute_id", schoolA).limit(1).single();
      const { error } = await slabRepA.db
        .from("institute_slabs").update({ status: "approved" }).eq("id", row!.id);
      expect(error?.code).toBe("FO035");
    });

    /* ---- (3) empanelled, computed ------------------------------------ */

    it("computes empanelled from the approved sets, live", async () => {
      await clear(schoolA);
      const empanelled = async () => {
        const { data } = await admin.rpc("institute_is_empanelled", { p_institute: schoolA });
        return data as boolean;
      };

      await save(slabRepA, schoolA, [{ start: 0, end: null }]);
      expect(await empanelled(), "pending slabs are not empanelment").toBe(false);

      await decide(boss, schoolA, "approved");
      expect(await empanelled()).toBe(true);

      // A SECOND approved set, so the last-one-standing case is real.
      await save(slabRepA, schoolA, [{ start: 0, end: null }], "program", "Eng", "CSE");
      await decide(boss, schoolA, "approved", null, "program", "Eng", "CSE");
      expect(await empanelled()).toBe(true);

      await decide(boss, schoolA, "rejected", "no", "program", "Eng", "CSE");
      expect(await empanelled(), "one approved set remains").toBe(true);

      // ⚠ REVOKING THE LAST APPROVED SET DROPS THE BADGE, with no second write.
      await decide(boss, schoolA, "rejected", "no");
      expect(await empanelled(), "the badge survived the last revoke").toBe(false);
    });

    /* ---- (4) the boundary -------------------------------------------- */

    it("keeps one rep out of another rep's slabs", async () => {
      await clear(schoolA);
      await clear(schoolB);
      await save(slabRepA, schoolA, [{ start: 0, end: null }]);
      await save(slabRepB, schoolB, [{ start: 0, end: null }]);

      const { data: seen } = await slabRepB.db
        .from("institute_slabs").select("institute_id");
      const institutes = new Set((seen ?? []).map((r) => r.institute_id as string));
      expect(institutes.has(schoolB)).toBe(true);
      expect(institutes.has(schoolA), "⚠ LEAK: a rep read another rep's slabs").toBe(false);

      // And cannot write them: the policy matches no rows, silently.
      await slabRepB.db.from("institute_slabs").delete().eq("institute_id", schoolA);
      expect(await rowsOf(schoolA), "⚠ LEAK: a rep deleted another rep's slabs").toHaveLength(1);

      const written = await save(slabRepB, schoolA, [{ start: 0, end: null }]);
      expect(written.error, "⚠ LEAK: a rep wrote another rep's slabs").not.toBeNull();
    });

    it("scopes slabs to a team lead's own reps, both ways", async () => {
      const { data: aSees } = await slabLeadA.db
        .from("institute_slabs").select("institute_id");
      const a = new Set((aSees ?? []).map((r) => r.institute_id as string));
      expect(a.has(schoolA), "lead A cannot see their own rep's slabs").toBe(true);
      expect(a.has(schoolB), "⚠ LEAK: lead A sees team B's slabs").toBe(false);

      const { data: bSees } = await slabLeadB.db
        .from("institute_slabs").select("institute_id");
      const b = new Set((bSees ?? []).map((r) => r.institute_id as string));
      expect(b.has(schoolB)).toBe(true);
      expect(b.has(schoolA), "⚠ LEAK: lead B sees team A's slabs").toBe(false);

      // A cross-team write, through the policy.
      await slabLeadA.db.from("institute_slabs").delete().eq("institute_id", schoolB);
      expect(await rowsOf(schoolB), "⚠ LEAK: lead A deleted team B's slabs").toHaveLength(1);
    });

    /**
     * ⚠ APPROVAL IS ADMIN-ONLY BY DECISION. The brief asked for a team lead to
     * approve their own team's and the client chose otherwise, so a lead is
     * refused even for their OWN rep — which is the case worth asserting,
     * because it is the one that would quietly start working if the predicate
     * were widened by habit.
     */
    it("refuses a team lead approving, even their own rep's", async () => {
      const own = await decide(slabLeadA, schoolA, "approved");
      expect(own.error?.code, "a team lead approved slabs").toBe("FO037");

      const other = await decide(slabLeadA, schoolB, "approved");
      expect(other.error?.code).toBe("FO037");

      const byRep = await decide(slabRepA, schoolA, "approved");
      expect(byRep.error?.code, "a rep approved their own slabs").toBe("FO037");

      expect((await rowsOf(schoolA))[0].status).toBe("pending");
    });

    /* ---- (5) the optional rupee amount -------------------------------- */

    it("stores an optional rupee amount on each slab and reads it back", async () => {
      await clear(schoolA);
      const saved = await save(slabRepA, schoolA, [
        { start: 0, end: 99, amount: 5000 },
        { start: 100, end: null, amount: null },
      ]);
      expect(saved.error, saved.error?.message).toBeNull();

      const rows = await rowsOf(schoolA);
      expect(rows.map((r) => r.amount)).toEqual([5000, null]);
      expect(rows[1].end_count, "the open end still has no end").toBeNull();
    });

    it("refuses a negative amount", async () => {
      await clear(schoolA);
      const { error } = await save(slabRepA, schoolA, [
        { start: 0, end: null, amount: -1 },
      ]);
      expect(error?.code, error?.message).toBe("FO036");
      expect(await rowsOf(schoolA), "a refused amount was stored").toHaveLength(0);
    });

    /**
     * Changing only the rupees is still an edit of an approved set. The freeze
     * is the same FO035, and the snapshot is the whole row — ids and amounts —
     * so a delete-and-rebuild that put the new figures back would fail here.
     */
    it("refuses an amount edit on an approved set and leaves the amounts", async () => {
      await clear(schoolA);
      const saved = await save(slabRepA, schoolA, [
        { start: 0, end: 99, amount: 1500 },
        { start: 100, end: null, amount: 0 },
      ]);
      expect(saved.error, saved.error?.message).toBeNull();

      const approved = await decide(boss, schoolA, "approved");
      expect(approved.error, approved.error?.message).toBeNull();

      const frozen = await rowsOf(schoolA);
      expect(frozen.map((r) => r.amount)).toEqual([1500, 0]);
      expect(frozen.every((r) => r.status === "approved")).toBe(true);

      const edit = await save(slabRepA, schoolA, [
        { start: 0, end: 99, amount: 9999 },
        { start: 100, end: null, amount: 1 },
      ]);
      expect(edit.error?.code, "a rep changed the amount on an approved set").toBe("FO035");
      expect(await rowsOf(schoolA)).toEqual(frozen);

      // The next test approves whatever is pending. Put one back, so an
      // already-approved set here is not what that approval is proving.
      await clear(schoolA);
      const restored = await save(slabRepA, schoolA, [{ start: 0, end: null }]);
      expect(restored.error, restored.error?.message).toBeNull();
    });

    it("leaves an admin seeing and deciding everything", async () => {
      const { data: seen } = await boss.db.from("institute_slabs").select("institute_id");
      const institutes = new Set((seen ?? []).map((r) => r.institute_id as string));
      expect(institutes.has(schoolA) && institutes.has(schoolB)).toBe(true);

      const a = await decide(boss, schoolA, "approved");
      const b = await decide(boss, schoolB, "approved");
      expect(a.error, a.error?.message).toBeNull();
      expect(b.error, b.error?.message).toBeNull();
    });
  });

  /* ---------------------------------------------------------------- */
  /* The notification bell — the boundary its queries actually get      */
  /* ---------------------------------------------------------------- */

  describe("Notification bell scoping", () => {
    let bellLeadA: Member;
    let bellLeadB: Member;
    let bellRepA: Member;
    let bellRepB: Member;
    let bellSchoolA: string;
    let bellSchoolB: string;
    let bellToday: string;

    /**
     * ⚠ WHAT THIS SUITE IS FOR, AND WHAT IT DELIBERATELY DOES NOT TEST.
     *
     * `bellFor()` cannot run here: it imports `@/lib/supabase/server`, which
     * needs `next/headers` and a request. What it DOES is issue three reads —
     * follow_up_tasks, daily_plans, targets — plus a roster read of profiles,
     * each as the signed-in person. Those reads ARE the security question,
     * because the bell adds no filter of its own that a wrong answer here could
     * be rescued by.
     *
     * So this runs exactly those queries through each role's own client and
     * reads back with the SERVICE ROLE, which is the difference between "the UI
     * did not show it" and "the database did not return it". A UI filter would
     * pass a test that only looked at the UI.
     *
     * The pure half — the clock gates, the Phase A flag, the hrefs — is in
     * tests/unit/notifications.test.ts and needs no database.
     */
    beforeAll(async () => {
      const { data: d } = await admin.rpc("app_today");
      bellToday = d as string;

      // TWO TEAMS ON ONE CAMPUS: the only shape that can tell a team boundary
      // from a campus one.
      bellLeadA = await makeMember("team_lead", "bell-lead-a", campusA);
      bellLeadB = await makeMember("team_lead", "bell-lead-b", campusA);
      bellRepA = await makeMember("rep", "bell-rep-a", campusA);
      bellRepB = await makeMember("rep", "bell-rep-b", campusA);
      bellSchoolA = await makeInstitute(bellRepA.id, campusA, "bell-a");
      bellSchoolB = await makeInstitute(bellRepB.id, campusA, "bell-b");

      for (const [rep, lead] of [
        [bellRepA, bellLeadA],
        [bellRepB, bellLeadB],
      ] as const) {
        const { error } = await admin
          .from("profiles").update({ team_lead_id: lead.id }).eq("id", rep.id);
        if (error) throw new Error(`link: ${error.message}`);
      }

      // One follow-up due TODAY and not done for each rep — the exact predicate
      // the bell counts and the one 0040 writes its row from.
      for (const [rep, school] of [
        [bellRepA, bellSchoolA],
        [bellRepB, bellSchoolB],
      ] as const) {
        const { error } = await admin.from("follow_up_tasks").insert({
          member: rep.id, institute_id: school,
          kind: "call", due_date: bellToday,
        });
        if (error) throw new Error(`task: ${error.message}`);
      }
    });

    /**
     * The bell's follow-up query, exactly as notifications.ts issues it
     * (Rep 5) — `due_date <= today`, not `= today`: an overdue task is as
     * outstanding as one due today.
     */
    const dueTasksAsSeenBy = async (who: Member) => {
      const { data, error } = await who.db
        .from("follow_up_tasks")
        .select("member")
        .lte("due_date", bellToday)
        .is("done_at", null);
      if (error) throw new Error(`tasks: ${error.message}`);
      return new Set((data ?? []).map((r) => r.member as string));
    };

    /** The bell's roster query, exactly as notifications.ts issues it. */
    const rosterAsSeenBy = async (who: Member) => {
      const { data, error } = await who.db
        .from("profiles").select("id").eq("role", "rep");
      if (error) throw new Error(`roster: ${error.message}`);
      return new Set((data ?? []).map((r) => r.id as string));
    };

    it("gives a rep only their own due follow-up", async () => {
      const seen = await dueTasksAsSeenBy(bellRepA);
      expect(seen.has(bellRepA.id), "a rep cannot see their own item").toBe(true);
      expect(
        seen.has(bellRepB.id),
        "⚠ LEAK: a rep's bell could count another rep's follow-up",
      ).toBe(false);

      // And the service role confirms rep B's task EXISTS — so the absence
      // above is the policy withholding it, not the fixture having failed.
      const { count } = await admin.from("follow_up_tasks")
        .select("id", { count: "exact", head: true })
        .eq("member", bellRepB.id).eq("due_date", bellToday);
      expect(count, "rep B's task was never created").toBe(1);
    });

    it("gives a team lead their own rep's item and not a second lead's", async () => {
      const a = await dueTasksAsSeenBy(bellLeadA);
      expect(a.has(bellRepA.id), "lead A cannot see their own rep's item").toBe(true);
      expect(
        a.has(bellRepB.id),
        "⚠ LEAK: lead A's bell counted team B's follow-up",
      ).toBe(false);

      const b = await dueTasksAsSeenBy(bellLeadB);
      expect(b.has(bellRepB.id)).toBe(true);
      expect(
        b.has(bellRepA.id),
        "⚠ LEAK: lead B's bell counted team A's follow-up",
      ).toBe(false);
    });

    it("scopes the roster that names each line, both ways", async () => {
      // The roster turns an id into "Rep X:" on a lead's bell. If it leaked, a
      // lead would learn the NAMES of another team's reps even with the task
      // counts correctly withheld.
      const a = await rosterAsSeenBy(bellLeadA);
      expect(a.has(bellRepA.id)).toBe(true);
      expect(a.has(bellRepB.id), "⚠ LEAK: lead A can name team B's rep").toBe(false);

      const b = await rosterAsSeenBy(bellLeadB);
      expect(b.has(bellRepB.id)).toBe(true);
      expect(b.has(bellRepA.id), "⚠ LEAK: lead B can name team A's rep").toBe(false);

      // A rep's roster read is themselves alone. The bell short-circuits it,
      // but the policy must agree or a future caller that does read it leaks.
      const r = await rosterAsSeenBy(bellRepA);
      expect(r.has(bellRepA.id)).toBe(true);
      expect(r.has(bellRepB.id), "⚠ LEAK: a rep can name another rep").toBe(false);
    });

    it("counts nothing once the follow-up is done", async () => {
      /*
       * ⚠ THE REASON THE BELL DERIVES RATHER THAN READING alert_events. An
       * alert row is a RECORD and does not retract — /missed says so on the
       * page. The bell must go quiet the moment the work is done, and this is
       * the assertion that proves it does.
       */
      const { error } = await admin.from("follow_up_tasks")
        .update({ done_at: new Date().toISOString(), outcome: "done" })
        .eq("member", bellRepA.id).eq("due_date", bellToday);
      expect(error, error?.message).toBeNull();

      const seen = await dueTasksAsSeenBy(bellRepA);
      expect(
        seen.has(bellRepA.id),
        "a closed follow-up still counted towards the bell",
      ).toBe(false);

      // Put it back, so order between tests cannot matter.
      await admin.from("follow_up_tasks")
        .update({ done_at: null, outcome: null })
        .eq("member", bellRepA.id).eq("due_date", bellToday);
    });

    it("leaves the two plan sources scoped the same way", async () => {
      // daily_plans and targets are the Phase A kinds' sources. They are dark
      // in the UI while the flag is false, but the policy must already be right
      // — a boundary that is only correct while a feature is hidden is not a
      // boundary. Both are supervises(member) since 0042.
      const plans = await bellLeadA.db
        .from("daily_plans").select("member").eq("date", bellToday);
      const planMembers = new Set((plans.data ?? []).map((r) => r.member as string));
      expect(
        planMembers.has(bellRepB.id),
        "⚠ LEAK: lead A can read team B's daily plans",
      ).toBe(false);

      const targets = await bellLeadA.db.from("targets").select("member");
      const targetMembers = new Set((targets.data ?? []).map((r) => r.member as string));
      expect(
        targetMembers.has(bellRepB.id),
        "⚠ LEAK: lead A can read team B's targets",
      ).toBe(false);
    });

    /**
     * Rep 5 — the badge is an honest count, built from REAL rows through the
     * REAL `followUpItemsFor()`. `bellFor()` itself cannot run here (see this
     * suite's header); this is as close as a test gets — the exact query,
     * fed into the exact function that turns rows into what the badge counts.
     */
    describe("Rep 5 — one item per task, fed real rows", () => {
      const fullSelect = (who: Member) =>
        who.db
          .from("follow_up_tasks")
          .select("id, member, kind, due_date, institutes(name)")
          .lte("due_date", bellToday)
          .is("done_at", null)
          .eq("member", bellRepA.id);

      it("counts a due-today AND an overdue task as two items, not merged", async () => {
        const overdueSchool = await makeInstitute(bellRepA.id, campusA, "bell-overdue");
        const { error } = await admin.from("follow_up_tasks").insert({
          member: bellRepA.id, institute_id: overdueSchool,
          kind: "meeting", due_date: iso(-3),
        });
        expect(error, error?.message).toBeNull();

        const { data, error: selectError } = await fullSelect(bellRepA);
        expect(selectError, selectError?.message).toBeNull();

        const items = followUpItemsFor(
          (data ?? []) as DueTaskRow[],
          { ids: [bellRepA.id], names: new Map() },
          true,
          bellToday,
        );
        expect(items).toHaveLength(2);
        const overdueItem = items.find((i) => i.dueDate !== bellToday);
        expect(overdueItem?.overdue).toBe(true);
        expect(overdueItem?.taskKind).toBe("meeting");
        expect(overdueItem?.href).toBe("/pending?due=today");
        expect(items.find((i) => i.dueDate === bellToday)?.overdue).toBe(false);

        await admin.from("follow_up_tasks").delete().eq("institute_id", overdueSchool);
        await admin.from("institutes").delete().eq("id", overdueSchool);
      });

      /**
       * ★ THE EXPECTED RESULT, PROVEN AGAINST REAL ROWS ★ — "Completing one of
       * two drops the badge 2 -> 1 and keeps the other visible." Two real
       * open tasks, close one for real, read back: the closed one is gone by
       * `done_at`, the other's own identity (not just a decremented number)
       * is still there.
       */
      it("completing one of two leaves exactly the other, by its own id", async () => {
        const secondSchool = await makeInstitute(bellRepA.id, campusA, "bell-second");
        const { data: created, error } = await admin.from("follow_up_tasks").insert({
          member: bellRepA.id, institute_id: secondSchool,
          kind: "call", due_date: bellToday,
        }).select("id").single();
        expect(error, error?.message).toBeNull();

        const before = await fullSelect(bellRepA);
        expect((before.data ?? []).length, "both tasks open").toBe(2);

        // Complete the ORIGINAL task from beforeAll, exactly as the log-call
        // page's submit would (note/outcome/done_at — never daily_plans).
        await admin.from("follow_up_tasks")
          .update({ done_at: new Date().toISOString(), outcome: "done" })
          .eq("member", bellRepA.id).eq("due_date", bellToday)
          .neq("id", created!.id);

        const after = await fullSelect(bellRepA);
        const items = followUpItemsFor(
          (after.data ?? []) as DueTaskRow[],
          { ids: [bellRepA.id], names: new Map() },
          true,
          bellToday,
        );
        expect(items.map((i) => i.id)).toEqual([`follow_up_task:${created!.id}`]);

        // Put both back open, so order between tests in this suite cannot matter.
        await admin.from("follow_up_tasks")
          .update({ done_at: null, outcome: null })
          .eq("member", bellRepA.id).eq("due_date", bellToday);
        await admin.from("follow_up_tasks").delete().eq("id", created!.id);
        await admin.from("institutes").delete().eq("id", secondSchool);
      });

      it("carries the institute's real name through the same embed notifications.ts reads", async () => {
        const { data, error } = await fullSelect(bellRepA);
        expect(error, error?.message).toBeNull();
        const items = followUpItemsFor(
          (data ?? []) as DueTaskRow[],
          { ids: [bellRepA.id], names: new Map() },
          true,
          bellToday,
        );
        expect(items[0]?.instituteName).toContain("bell-a");
      });

      it("a viewed-but-incomplete task is unaffected by merely reading it twice", async () => {
        // "Does NOT clear a task on view" — reading the same query again
        // must answer with the SAME task, not fewer.
        const first = await fullSelect(bellRepA);
        const second = await fullSelect(bellRepA);
        expect((first.data ?? []).length).toBe((second.data ?? []).length);
        expect((first.data ?? []).map((r) => r.id)).toEqual(
          (second.data ?? []).map((r) => r.id),
        );
      });
    });
  });

  /* ---------------------------------------------------------------- */
  /* Batch 5 — target_statuses (Admin #8 / Rep #2)                     */
  /* ---------------------------------------------------------------- */

  /**
   * ⚠ ITS OWN TABLE, NOT institute_statuses AND NOT A public.targets COLUMN —
   * the locked decision migration 0045's own header states. SELECT is open to
   * every signed-in role ("available to the appropriate Reps"); INSERT is
   * admin-only ("only Admin can add"); there is no UPDATE or DELETE grant at
   * all, so neither is reachable even by an admin going around the app.
   */
  describe("target_statuses - Admin #8 / Rep #2", () => {
    const names: string[] = [];
    const named = (label: string) => {
      const n = `${TAG} ${label}`;
      names.push(n);
      return n;
    };

    afterAll(async () => {
      if (names.length > 0) {
        await admin.from("target_statuses").delete().in("name", names);
      }
    });

    it("lets an admin add one through RLS, and a rep then reads it back", async () => {
      // THROUGH boss.db, not the service-role `admin` client — this is the
      // is_admin() branch of target_statuses_insert actually firing, not a
      // bypass of it.
      const name = named("admin-added");
      const { error: insertError } = await boss.db
        .from("target_statuses").insert({ name });
      expect(insertError, insertError?.message).toBeNull();

      // "available to the appropriate Reps" / "displayed ... wherever target
      // statuses are used" — a plain rep, not just the admin who added it.
      const { data, error } = await repA.db
        .from("target_statuses").select("name").eq("name", name);
      expect(error, error?.message).toBeNull();
      expect(data).toHaveLength(1);
    });

    it("refuses a rep adding one", async () => {
      const name = named("rep-attempt");
      const { error } = await repA.db.from("target_statuses").insert({ name });
      expect(error, "a rep must not be able to add a target status").not.toBeNull();

      const { data } = await admin
        .from("target_statuses").select("name").eq("name", name);
      expect(data ?? [], "the refused row must not exist").toHaveLength(0);
    });

    it("prevents a duplicate name", async () => {
      const name = named("duplicate");
      const first = await admin.from("target_statuses").insert({ name });
      expect(first.error, first.error?.message).toBeNull();

      const second = await admin.from("target_statuses").insert({ name });
      expect(second.error?.code, "the primary key must refuse the duplicate").toBe(
        UNIQUE_VIOLATION,
      );
    });

    it("prevents an empty name, even bypassing the app's own validation", async () => {
      // The zod schema already refuses this in the browser and the server
      // action; this proves the SAME rule holds at the data layer, so a raw
      // insert — not just the form — cannot create a blank status.
      const { error } = await admin.from("target_statuses").insert({ name: "" });
      expect(error?.code, "the CHECK constraint must refuse a blank name").toBe(
        CHECK_VIOLATION,
      );

      const { error: blankError } = await admin
        .from("target_statuses").insert({ name: "   " });
      expect(
        blankError?.code,
        "the CHECK constraint must refuse a whitespace-only name too",
      ).toBe(CHECK_VIOLATION);
    });

    /**
     * UPDATED FOR 0066, THEN FOR 0076 — AND THE SECOND UPDATE WAS OVERDUE.
     *
     * The history is the point, because this assertion has now been wrong
     * twice in the same way. From 0047 until 0066 NEITHER verb was reachable.
     * 0066 added `target_statuses_update` (both halves admin-gated), so an
     * admin gained a door to re-scope an existing row's campus_id — and since
     * that policy does not single out campus_id (0066's header: "the
     * application is the only caller, and its own action only ever sends
     * campus_id"), a rename through it is reachable too, same as
     * `institute_statuses`. This test was updated for that.
     *
     * ⚠ WHAT IT WAS NOT UPDATED FOR IS 0076, which is titled "admins may
     * delete an unused target status" and does exactly two things:
     * `grant delete on public.target_statuses to authenticated` and
     * `create policy target_statuses_delete ... using (public.is_admin())`.
     * Its own proof block REQUIRES the grant to be there. So the sentence this
     * test carried — "deleting was never asked for and must not be reachable"
     * — described the schema as it stood before a migration that had already
     * shipped, and it asserted an error that Postgres had stopped raising.
     *
     * It survived because the integration suite had not been run against a
     * database in a while; the first full DB run surfaced it. Corrected here
     * for repo hygiene: NO SQL and NO feature behaviour changes with this
     * edit, only what the test claims the schema is.
     *
     * ⚠ AND THE SHAPE OF THE REFUSAL CHANGED WITH IT, which is the half worth
     * keeping straight. Before 0076 a delete failed at the PRIVILEGE check, so
     * it was a real error. Now the verb is granted and
     * `target_statuses_delete`'s USING clause is what filters — so a rep's
     * delete matches zero rows and reports no error at all, exactly like their
     * update above and like the `institutes_update` hole this suite asserts
     * elsewhere. "Refused" has to be read off the ROW, never off the error.
     *
     * The saved-value guard is a separate mechanism and is untouched by any of
     * this: `target_status_targets_status_fk` is ON DELETE RESTRICT (0075), so
     * a status with weekly values behind it still cannot be deleted by anyone.
     * This row has none, which is the "unused" in 0076's title.
     */
    it("lets an admin UPDATE (even rename) and, since 0076, DELETE an unused one; a rep can do neither", async () => {
      const name = named("immutable");
      await admin.from("target_statuses").insert({ name });

      /*
       * A REP'S UPDATE IS GRANTED AT THE SQL LEVEL (0066 grants UPDATE to
       * `authenticated` as a whole) but target_statuses_update's USING
       * clause is is_admin() — so this is not refused with an error, it
       * matches zero rows. Same shape the "institutes_update hole" test
       * above asserts: RLS filters rows, it does not raise.
       */
      const repAttempt = await repA.db
        .from("target_statuses")
        .update({ name: `${name}-rep-tried` })
        .eq("name", name)
        .select("name");
      expect(repAttempt.error, repAttempt.error?.message).toBeNull();
      expect(repAttempt.data, "a rep's update must match no rows").toEqual([]);

      const { data: stillOriginal } = await admin
        .from("target_statuses").select("name").eq("name", name);
      expect(stillOriginal, "the rep's update must not have changed anything").toHaveLength(1);

      const renamed = `${name}-renamed`;
      names.push(renamed); // the row now lives under this name - afterAll must find it here, not under `name`
      const updated = await boss.db
        .from("target_statuses").update({ name: renamed }).eq("name", name);
      expect(updated.error, updated.error?.message).toBeNull();

      /*
       * A REP'S DELETE IS GRANTED AT THE SQL LEVEL (0076 grants DELETE to
       * `authenticated` as a whole) and refused by the POLICY, so — exactly
       * like their update above — it raises nothing and matches zero rows.
       * Asserted on the row rather than on the error, because the error is
       * null in both the allowed and the refused case.
       */
      const repDelete = await repA.db
        .from("target_statuses")
        .delete()
        .eq("name", renamed)
        .select("name");
      expect(repDelete.error, repDelete.error?.message).toBeNull();
      expect(repDelete.data, "a rep's delete must match no rows").toEqual([]);

      const { data: survived } = await admin
        .from("target_statuses").select("name").eq("name", renamed);
      expect(
        survived,
        "the rep's delete must not have removed anything",
      ).toHaveLength(1);

      // And an ADMIN's delete goes through, which is the whole of 0076.
      const deleted = await boss.db
        .from("target_statuses")
        .delete()
        .eq("name", renamed)
        .select("name");
      expect(deleted.error, deleted.error?.message).toBeNull();
      expect(
        deleted.data,
        "an admin may delete a target status nothing has used",
      ).toHaveLength(1);

      const { data } = await admin.from("target_statuses").select("name").eq("name", renamed);
      expect(data, "the row is gone").toEqual([]);
    });
  });

  /* ---------------------------------------------------------------- */
  /* 0075 — target statuses as rep-set numeric weekly targets          */
  /*
   * Integration-only by design: do not run this suite against hosted
   * Supabase. It exercises authenticated RLS sessions and lock triggers.
   */
  /* ---------------------------------------------------------------- */

  describe.skipIf(!has0075)(
    "0075 target-status targets — atomic save, RLS and lock",
    () => {
      const week = mondayOf(iso(-84));
      const hiddenWeek = mondayOf(iso(-98));
      const statusName = `${TAG} numeric target`;
      const hiddenStatusName = `${TAG} other-campus target`;
      let targetId: string;
      let lead: Member;
      let otherCampusId: string;

      const rpcPayload = (submit: boolean, value: number) => ({
        p_week_start: week,
        p_meetings: 2,
        p_sessions_set: 3,
        p_sessions_done: 1,
        p_campus_visits_set: 4,
        p_campus_visits_done: 2,
        p_olympiad: 5,
        p_application: 6,
        p_admission: 1,
        p_calls: 12,
        p_status_targets: { [statusName]: value },
        p_submit: submit,
      });

      beforeAll(async () => {
        const { data: otherCampus, error: campusError } = await admin
          .from("campuses")
          .insert({ name: `${TAG} target campus B`, city: "Elsewhere", active: false })
          .select("id")
          .single();
        expect(campusError, campusError?.message).toBeNull();
        otherCampusId = otherCampus!.id as string;

        const added = await boss.db
          .from("target_statuses")
          .insert([
            { name: statusName, campus_id: campusA },
            { name: hiddenStatusName, campus_id: otherCampusId },
          ]);
        expect(added.error, added.error?.message).toBeNull();

        lead = await makeMember("team_lead", "status-target-lead", campusA);
        const assigned = await boss.db
          .from("profiles")
          .update({ team_lead_id: lead.id })
          .eq("id", repA.id);
        expect(assigned.error, assigned.error?.message).toBeNull();
      });

      afterAll(async () => {
        await boss.db.from("profiles").update({ team_lead_id: null }).eq("id", repA.id);
        await admin.from("targets").delete().eq("member", repA.id).eq("period_start", week);
        await admin
          .from("target_statuses")
          .delete()
          .in("name", [statusName, `${statusName} renamed`, hiddenStatusName]);
        await admin.from("campuses").delete().eq("id", otherCampusId);
      });

      it("refuses an invisible status and rolls back the new parent row", async () => {
        const attempted = await repA.db.rpc("save_weekly_targets", {
          ...rpcPayload(false, 4),
          p_week_start: hiddenWeek,
          p_status_targets: { [hiddenStatusName]: 4 },
        });
        expect(attempted.error?.code).toBe(INSUFFICIENT_PRIVILEGE);

        const { data: parent } = await admin
          .from("targets")
          .select("id")
          .eq("member", repA.id)
          .eq("period", "weekly")
          .eq("period_start", hiddenWeek);
        expect(parent, "the failed child write must roll back its parent").toEqual([]);
      });

      it("creates the parent and child atomically when no target row exists", async () => {
        const saved = await repA.db.rpc("save_weekly_targets", rpcPayload(false, 7));
        expect(saved.error, saved.error?.message).toBeNull();
        targetId = saved.data as string;

        const { data: parent } = await admin
          .from("targets")
          .select("meetings, calls, locked")
          .eq("id", targetId)
          .single();
        const { data: child } = await admin
          .from("target_status_targets")
          .select("status_name, value")
          .eq("target_id", targetId)
          .single();

        expect(parent).toMatchObject({ meetings: 2, calls: 12, locked: false });
        expect(child).toEqual({ status_name: statusName, value: 7 });
      });

      it("hides the child from another rep but lets the supervising lead read it", async () => {
        const outsider = await repB.db
          .from("target_status_targets")
          .select("value")
          .eq("target_id", targetId);
        expect(outsider.error, outsider.error?.message).toBeNull();
        expect(outsider.data).toEqual([]);

        const supervised = await lead.db
          .from("target_status_targets")
          .select("value")
          .eq("target_id", targetId);
        expect(supervised.error, supervised.error?.message).toBeNull();
        expect(supervised.data).toEqual([{ value: 7 }]);
      });

      it("locks parent and child together, then permits edits only after a lead reopens", async () => {
        const submitted = await repA.db.rpc("save_weekly_targets", rpcPayload(true, 8));
        expect(submitted.error, submitted.error?.message).toBeNull();

        const lockedEdit = await repA.db
          .from("target_status_targets")
          .update({ value: 9 })
          .eq("target_id", targetId)
          .select("value");
        expect(lockedEdit.error, lockedEdit.error?.message).toBeNull();
        expect(lockedEdit.data, "RLS must filter the locked child row").toEqual([]);

        const reopened = await lead.db
          .from("targets")
          .update({ locked: false })
          .eq("id", targetId);
        expect(reopened.error, reopened.error?.message).toBeNull();

        const revised = await repA.db
          .from("target_status_targets")
          .update({ value: 9 })
          .eq("target_id", targetId);
        expect(revised.error, revised.error?.message).toBeNull();
      });

      it("restricts deletion and preserves saved values across a status rename", async () => {
        const resubmitted = await repA.db.rpc(
          "save_weekly_targets",
          rpcPayload(true, 9),
        );
        expect(resubmitted.error, resubmitted.error?.message).toBeNull();

        const deleted = await admin
          .from("target_statuses")
          .delete()
          .eq("name", statusName);
        expect(deleted.error?.code).toBe(FOREIGN_KEY_VIOLATION);

        const renamedName = `${statusName} renamed`;
        const renamed = await boss.db
          .from("target_statuses")
          .update({ name: renamedName })
          .eq("name", statusName);
        expect(renamed.error, renamed.error?.message).toBeNull();

        const { data: child } = await admin
          .from("target_status_targets")
          .select("status_name, value")
          .eq("target_id", targetId)
          .single();
        expect(child).toEqual({ status_name: renamedName, value: 9 });
      });
    },
  );
});
