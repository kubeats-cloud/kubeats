import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Three small screen changes that are easy to undo by accident, so each has
 * the one assertion that would catch the undoing.
 *
 * Source-text assertions rather than a rendered tree, matching how every other
 * component rule in tests/unit is checked here (`log-visit-form.test.ts`,
 * `capture-fields.test.ts`): there is no DOM environment configured for this
 * suite, and what is worth protecting is the WIRING — which control, holding
 * which value, posting which field.
 */

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

describe("the daily plan's two pickers are searchable", () => {
  const plan = read("src/components/dashboard/daily-plan.tsx");

  it("uses the shared Combobox for both, not a plain Select", () => {
    expect(plan).toContain('from "@/components/ui/combobox"');
    // A Select at ~20 options is the control this replaced; a rep's registry
    // passes that long before the list is navigable by scrolling.
    expect(plan).not.toContain('from "@/components/ui/select"');
    expect(plan).not.toMatch(/<SelectTrigger/);
    expect((plan.match(/<Combobox/g) ?? []).length).toBe(2);
  });

  it("keeps the submitted values exactly as the Selects posted them", () => {
    // The institute is posted by id and the purpose by LABEL — the label is
    // what daily_plans.purpose stores. Both ride hidden inputs, which is what
    // makes the swap invisible to the server action and to dailyPlanSchema.
    expect(plan).toContain('<input type="hidden" name="institute_id" value={instituteId} />');
    expect(plan).toContain('<input type="hidden" name="purpose" value={purpose} />');
    expect(plan).toMatch(
      /purposes\.map\(\(option\) => \(\{ value: option\.label, label: option\.label \}\)\)/,
    );
  });

  it("builds its options from the list already on the form, with no new fetch", () => {
    // Same source, same label function, same catalogue — both lists arrive as
    // props from the page. A reader of its own here would be a round trip for
    // data the page already handed down.
    expect(plan).toMatch(
      /institutes\.map\(\(institute\) => \(\{[\s\S]*?institutePickerLabel\(catalogue, institute\)/,
    );
    expect(plan).toContain("institutes: PickerInstitute[]");
    expect(plan).toContain("purposes: PurposeOption[]");
  });

  it("memoises both option lists", () => {
    // Combobox filters inside a useMemo keyed on `options`; a fresh array each
    // render would re-filter one picker on every keystroke in the other.
    expect((plan.match(/useMemo\(/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(plan).toMatch(/instituteOptions: ComboboxOption\[\] = useMemo\(/);
    expect(plan).toMatch(/purposeOptions: ComboboxOption\[\] = useMemo\(/);
  });

  it("still mounts empty, which is what the form's reset argument rests on", () => {
    // `value={instituteId || null}` — "" is this form's empty and null is
    // Combobox's, so an unanswered picker shows its placeholder and
    // dailyPlanSchema refuses the submit with a sentence.
    expect(plan).toContain("value={instituteId || null}");
    expect(plan).toContain("value={purpose || null}");
    expect(plan).toContain('const [instituteId, setInstituteId] = useState("")');
    expect(plan).toContain('const [purpose, setPurpose] = useState("")');
  });
});

describe("the login password field can be revealed", () => {
  const form = read("src/app/login/login-form.tsx");

  it("defaults to hidden and toggles only the input type", () => {
    expect(form).toContain("const [revealed, setRevealed] = useState(false)");
    expect(form).toContain('type={revealed ? "text" : "password"}');
  });

  it("names the action it will perform, and carries its own state", () => {
    expect(form).toContain('aria-label={revealed ? "Hide password" : "Show password"}');
    expect(form).toContain("aria-pressed={revealed}");
    // A bare <button> inside a form submits it.
    expect(form).toMatch(/<button\s+type="button"/);
    expect(form).toMatch(/EyeOffIcon|EyeIcon/);
  });

  it("changes nothing about what is posted or what a password manager sees", () => {
    expect(form).toContain('name="password"');
    expect(form).toContain('autoComplete="current-password"');
    expect(form).toContain("maxLength={72}");
    // The toggle is presentation. The schema, the action and the error path
    // are untouched.
    expect(form).toContain("loginSchema.safeParse(");
    expect(form).toContain("useActionState(signIn, INITIAL)");
  });
});
