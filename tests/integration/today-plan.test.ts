import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Migration 0107 - the rep Dashboard's Today's plan.
 *
 * `getTodayPlan()` calls `materialise_due_followups()` before it reads anything,
 * so ONE follow-up the table refuses used to be "We could not load today's plan"
 * on every visit to the home screen. These drive the REAL loader as a signed-in
 * rep: only the cookie-bound client is swapped, so RLS and every trigger apply.
 *
 * SELF-SKIPPING without credentials, like its neighbours, and it deletes the
 * rows it creates.
 */
const session = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => session.client }));

import { countHeldVisits } from "@/lib/dashboard-metrics";
import { todayISO } from "@/lib/dates";
import { getTodayPlan } from "@/lib/visits";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const configured = Boolean(url && anon && serviceKey);
const suite = configured ? describe : describe.skip;
const tag = `test:plan:${Date.now().toString(36)}`;

const service = configured
  ? createClient(url!, serviceKey!, { auth: { persistSession: false } })
  : (null as unknown as SupabaseClient);

const OPEN = "First meeting done";
const CLOSED = "Not Interested";
/** Closed, and in no campus the reps can see - so is_open() is NULL to them. */
const HIDDEN = `${tag} hidden`;

const dayFromToday = (days: number) => {
  const date = new Date(`${todayISO()}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

type Rep = { id: string; client: SupabaseClient };

suite("Today's plan loads whatever a rep's follow-ups look like (0107)", () => {
  const users: string[] = [];
  const institutes: string[] = [];
  let campus = "";
  let admin: Rep;

  const must = <T,>({ data, error }: { data: T; error: unknown }): NonNullable<T> => {
    if (error) throw error;
    return data as NonNullable<T>;
  };

  const makeUser = async (role: "admin" | "rep"): Promise<Rep> => {
    const email = `${crypto.randomUUID()}@example.test`;
    const password = `Test-${crypto.randomUUID()}-aA1!`;
    const created = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user) throw created.error;
    const id = created.data.user.id;
    users.push(id);
    must(
      await service
        .from("profiles")
        .upsert({ id, name: `${tag} ${role}`, role, campus_id: role === "rep" ? campus : null })
        .select("id"),
    );
    const client = createClient(url!, anon!, { auth: { persistSession: false } });
    const signedIn = await client.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw signedIn.error;
    return { id, client };
  };

  const makeInstitute = async (rep: Rep, status: string | null = OPEN) => {
    const row = must(
      await service
        .from("institutes")
        .insert({
          name: `${tag} ${institutes.length}`,
          type: "school",
          campus_id: campus,
          registered_by: rep.id,
          address: "12 Synthetic Road",
          area: "Salt Lake",
          city: "Kolkata",
          state: "West Bengal",
          pincode: "700091",
          boards: ["CBSE"],
          class11: [],
          class12: {},
          status,
        })
        .select("id")
        .single(),
    );
    institutes.push(row.id as string);
    return row.id as string;
  };

  /** A call the rep files through log_call(), exactly as the form does. */
  const fileCall = async (rep: Rep, institute: string, followUp: string, next: string | null) => {
    const task = must(
      await service
        .from("follow_up_tasks")
        .insert({ member: rep.id, institute_id: institute, kind: "call", due_date: dayFromToday(-1) })
        .select("id")
        .single(),
    );
    const logged = await rep.client.rpc("log_call", {
      p_task_id: task.id,
      p_status_set_to: OPEN,
      p_follow_up_date: followUp,
      p_notes: "Spoke to the principal.",
      p_next_action: next,
    });
    if (logged.error) throw logged.error;
    return task.id as string;
  };

  const setStatus = async (institute: string, status: string) =>
    must(await service.from("institutes").update({ status }).eq("id", institute).select("id"));

  const loadAs = (rep: Rep, member = rep.id) => {
    session.client = rep.client;
    return getTodayPlan(member);
  };

  const entriesFor = async (rep: Rep, member = rep.id) => {
    const plan = await loadAs(rep, member);
    if (!plan.ok) throw new Error("getTodayPlan() answered { ok: false }");
    return plan.entries;
  };

  beforeAll(async () => {
    campus = must(await service.from("campuses").select("id").limit(1))[0]!.id as string;
    must(
      await service
        .from("institute_statuses")
        .insert({ status: HIDDEN, category: "closed", is_global: false })
        .select("status"),
    );
    admin = await makeUser("admin");
  });

  afterAll(async () => {
    if (!configured) return;
    // `from_call_id` is ON DELETE RESTRICT, so a recovered task is unlinked before
    // delete_member() - the one path past the append-only call_report_edits -
    // clears each rep out with their institutes.
    must(
      await service
        .from("follow_up_tasks")
        .update({ from_call_id: null })
        .in("institute_id", institutes)
        .select("id"),
    );
    for (const id of users.filter((user) => user !== admin.id)) {
      const removed = await admin.client.rpc("delete_member", { p_member: id });
      if (removed.error) throw removed.error;
    }
    must(await service.from("institute_statuses").delete().eq("status", HIDDEN).select("status"));
    for (const id of users) await service.auth.admin.deleteUser(id);
  });

  it("answers an empty plan, not an error, for a rep with nothing planned", async () => {
    const rep = await makeUser("rep");
    const entries = await entriesFor(rep);
    expect(entries).toEqual([]);
    expect(countHeldVisits(entries)).toBe(0);
  });

  it("counts planned and held, and shows a rep only their own plan", async () => {
    const rep = await makeUser("rep");
    const other = await makeUser("rep");
    const [first, second] = [await makeInstitute(rep), await makeInstitute(rep)];
    const at = new Date().toISOString();
    must(
      await service
        .from("daily_plans")
        .insert([
          { member: rep.id, institute_id: first, date: todayISO(), purpose: "First meeting",
            checkin_at: at, checkin_lat: 22.5, checkin_lng: 88.3, checkout_at: at, meetings_actual: 1 },
          { member: rep.id, institute_id: second, date: todayISO(), purpose: "First meeting",
            checkin_at: null, checkin_lat: null, checkin_lng: null, checkout_at: null, meetings_actual: null },
        ])
        .select("id"),
    );
    const entries = await entriesFor(rep);
    expect(entries).toHaveLength(2);
    expect(countHeldVisits(entries)).toBe(1);

    expect(await entriesFor(other)).toEqual([]);
    expect(await entriesFor(other, rep.id)).toEqual([]);
  });

  it("still puts a due follow-up from a call on today's plan", async () => {
    const rep = await makeUser("rep");
    const institute = await makeInstitute(rep);
    await fileCall(rep, institute, todayISO(), null);
    expect((await entriesFor(rep)).map((entry) => entry.institute_id)).toEqual([institute]);
    // And a second load neither duplicates it nor fails.
    expect(await entriesFor(rep)).toHaveLength(1);
  });

  it.each([
    ["closed", CLOSED],
    ["closed under a status the rep's campus cannot see", HIDDEN],
  ])("FO038: loads when a call is owed at an institute whose visit status is %s", async (_, status) => {
    const rep = await makeUser("rep");
    const blocked = await makeInstitute(rep);
    const healthy = await makeInstitute(rep);
    await fileCall(rep, blocked, todayISO(), null);
    await fileCall(rep, healthy, todayISO(), null);
    await setStatus(blocked, status);
    // The refused one is skipped; the rest of the day is still there.
    expect((await entriesFor(rep)).map((entry) => entry.institute_id)).toEqual([healthy]);
  });

  it("23514: loads after an admin moves a filed call's follow-up date", async () => {
    const rep = await makeUser("rep");
    const institute = await makeInstitute(rep);
    const call = await fileCall(rep, institute, dayFromToday(3), "call");
    const edited = await admin.client.rpc("admin_update_call_report", {
      p_task_id: call,
      p_status_set_to: OPEN,
      p_follow_up_date: todayISO(),
      p_notes: "Moved up.",
    });
    if (edited.error) throw edited.error;

    expect(await entriesFor(rep)).toEqual([]);
    const recovered = must(
      await service.from("follow_up_tasks").select("kind, purpose_id").eq("from_call_id", call),
    );
    expect(recovered).toEqual([{ kind: "call", purpose_id: null }]);
  });
});
