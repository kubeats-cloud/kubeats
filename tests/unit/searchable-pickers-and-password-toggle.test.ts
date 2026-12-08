import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  TAP_SLOP_PX,
  commitThenClose,
  isTapGesture,
  keepsComboboxOpen,
} from "@/components/ui/combobox-interaction";

/**
 * Small screen changes that are easy to undo by accident, so each has the one
 * assertion that would catch the undoing.
 *
 * Source-text assertions rather than a rendered tree, matching how every other
 * component rule in tests/unit is checked here (`log-visit-form.test.ts`,
 * `capture-fields.test.ts`): there is no DOM environment configured for this
 * suite, and what is worth protecting is the WIRING — which control, holding
 * which value, posting which field.
 *
 * The combobox dismiss fix is checked BOTH ways, and the split is deliberate.
 * Its three decisions live in `combobox-interaction.ts` as plain functions with
 * no React and no DOM, so those are CALLED here rather than read — which is the
 * only way to assert that a commit happens before a close. What cannot be
 * called is which props the two shells pass, so the `autoFocus` asymmetry, the
 * guard's presence on each layer and the mouse/touch split on an option row
 * stay source-text.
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

/* ------------------------------------------------------------------ */
/* The dropdown that dismissed before the selection committed          */
/* ------------------------------------------------------------------ */

/**
 * A stand-in for an element, down to the one method the guard calls.
 *
 * `combobox-interaction.ts` duck-types its surfaces precisely so this suite —
 * which has no DOM environment — can hand it two of these instead of a
 * browser.
 */
const surface = (...inside: unknown[]) => ({
  contains: (node: unknown) => inside.includes(node),
});

/** A node, as the guard recognises one: anything carrying a numeric nodeType. */
const node = (nodeName: string) => ({ nodeType: 1, nodeName });

describe("choosing an option commits before the picker closes", () => {
  it("calls onSelect first and closes second", () => {
    const calls: string[] = [];
    commitThenClose({
      value: "inst-7",
      onSelect: (value) => calls.push(`select:${value}`),
      close: () => calls.push("close"),
    });
    /*
     * THE ORDER IS THE BUG. Closing first unmounted the layer and let a
     * dismissal landing in the same tick pre-empt the value, which on a phone
     * is every tick. A test that only checked both were called would have
     * passed against the broken version.
     */
    expect(calls).toEqual(["select:inst-7", "close"]);
  });

  it("still closes, so a choice does not leave the picker open", () => {
    let closed = false;
    commitThenClose({
      value: "x",
      onSelect: () => {},
      close: () => {
        closed = true;
      },
    });
    expect(closed).toBe(true);
  });
});

describe("a finger dragging to scroll the list chooses nothing", () => {
  /*
   * ⚠ A SECOND BUG, uncovered rather than caused by the dismiss fix. An option
   * row committed on `pointerdown` — the instant a thumb lands — so a rep
   * dragging to scroll forty-seven institutes selected the row they started
   * the drag on and the sheet closed holding the WRONG school. It was
   * unreachable while the panel sat behind the keyboard; with the panel where
   * the rep can see it, it is the next thing they hit. Measured in a
   * touch-emulated Chrome: scrollTop stayed 0 and institute_id became inst-7.
   */
  it("treats a lift within the slop as a tap", () => {
    expect(isTapGesture({ x: 195, y: 400 }, { x: 195, y: 400 })).toBe(true);
    expect(isTapGesture({ x: 195, y: 400 }, { x: 198, y: 404 })).toBe(true);
    // Exactly on the threshold is still a tap — a thumb resting on a row.
    expect(
      isTapGesture({ x: 195, y: 400 }, { x: 195, y: 400 + TAP_SLOP_PX }),
    ).toBe(true);
  });

  it("treats a longer travel as a scroll, in either direction", () => {
    expect(isTapGesture({ x: 195, y: 400 }, { x: 195, y: 340 })).toBe(false);
    expect(isTapGesture({ x: 195, y: 400 }, { x: 195, y: 470 })).toBe(false);
    // Diagonal counts: the distance is euclidean, not per-axis, so a drag that
    // is under the threshold on both axes separately can still be a scroll.
    expect(isTapGesture({ x: 195, y: 400 }, { x: 205, y: 410 })).toBe(false);
  });

  it("keeps a mouse press committing on pointerdown, untouched", () => {
    const combobox = read("src/components/ui/combobox.tsx");
    /*
     * The ONE behaviour that must not change. A mouse cannot pan a list, so
     * there is no gesture to tell apart — and the original reason for
     * pointerdown stands: click fires after the popover has begun closing on
     * blur, which loses the selection.
     */
    expect(combobox).toMatch(
      /if \(event\.pointerType === "mouse"\) \{\s*\n\s*event\.preventDefault\(\);\s*\n\s*choose\(option\);/,
    );
    // Touch decides on the lift, and gives up the moment Chrome claims the
    // gesture for scrolling.
    expect(combobox).toContain("onPointerUp={(event) => {");
    expect(combobox).toContain("onPointerCancel={() => {");
    expect(combobox).toContain("isTapGesture(started, {");
    // No preventDefault on a touch pointerdown: that is how you stop the list
    // scrolling at all.
    expect(combobox).not.toMatch(
      /press\.current = \{[\s\S]{0,200}event\.preventDefault\(\)/,
    );
  });
});

describe("the dismiss guard refuses only the dismissals that are not real", () => {
  const trigger = node("BUTTON");
  const search = node("INPUT");
  const row = node("LI");
  const surfaces = {
    trigger: surface(trigger),
    content: surface(search, row),
  };

  it("keeps the picker open when the interaction is the trigger itself", () => {
    // Toggling is the trigger's own job; dismissing as well is how one tap
    // closes and reopens the panel.
    expect(
      keepsComboboxOpen({ type: "pointerdown", target: trigger }, surfaces),
    ).toBe(true);
  });

  it("keeps it open when the target is its own search field or option row", () => {
    // Typing and scrolling happen inside the content. An "outside" event
    // pointing back into it means the viewport moved, not that the rep left.
    expect(
      keepsComboboxOpen({ type: "pointerdown", target: search }, surfaces),
    ).toBe(true);
    expect(
      keepsComboboxOpen({ type: "focusin", target: search }, surfaces),
    ).toBe(true);
    expect(
      keepsComboboxOpen({ type: "pointerdown", target: row }, surfaces),
    ).toBe(true);
  });

  it("keeps it open through a keyboard, IME or viewport transition", () => {
    // Focus parked on <body> or the document while an on-screen keyboard
    // closes, a composition mid-flight, and a target that is no longer a node.
    expect(
      keepsComboboxOpen({ type: "focusin", target: node("BODY") }, surfaces),
    ).toBe(true);
    expect(
      keepsComboboxOpen({ type: "focusin", target: node("HTML") }, surfaces),
    ).toBe(true);
    expect(
      keepsComboboxOpen({ type: "focusin", target: { nodeType: 9 } }, surfaces),
    ).toBe(true);
    expect(keepsComboboxOpen({ type: "focusin", target: null }, surfaces)).toBe(
      true,
    );
    expect(
      keepsComboboxOpen(
        { type: "pointerdown", target: node("DIV"), composing: true },
        surfaces,
      ),
    ).toBe(true);
  });

  it("lets a real outside tap close it, and never sees Escape", () => {
    /*
     * THE HALF THAT MATTERS MOST. A guard that refused everything would turn a
     * stuck-closed dropdown into a stuck-open one. An overlay press — the
     * mobile sheet's intended close — is a pointerdown on an element that is
     * neither the trigger nor inside the content.
     */
    expect(
      keepsComboboxOpen({ type: "pointerdown", target: node("DIV") }, surfaces),
    ).toBe(false);
    // A pointerdown on the page background legitimately targets <body>; only a
    // FOCUS landing there is a transition.
    expect(
      keepsComboboxOpen(
        { type: "pointerdown", target: node("BODY") },
        surfaces,
      ),
    ).toBe(false);
    // Escape never reaches this guard at all — Radix routes it through
    // onEscapeKeyDown, which neither shell touches.
    expect(read("src/components/ui/combobox.tsx")).not.toContain(
      "onEscapeKeyDown",
    );
  });

  it("does not need the panel mounted to answer", () => {
    // Both refs are null between open and the portal's first commit.
    expect(
      keepsComboboxOpen({ type: "pointerdown", target: node("DIV") }, {}),
    ).toBe(false);
    expect(keepsComboboxOpen({ type: "focusin", target: null }, {})).toBe(true);
  });
});

describe("the shared Combobox's two shells are wired for touch", () => {
  const combobox = read("src/components/ui/combobox.tsx");
  const sheet = combobox.slice(combobox.indexOf("function ComboboxSheet"));
  const popover = combobox.slice(
    combobox.indexOf("function ComboboxPopover"),
    combobox.indexOf("function ComboboxSheet"),
  );

  it("autofocuses the DESKTOP search field and not the MOBILE one", () => {
    /*
     * ⚠ THE FIX. One `autoFocus`, on the popover. Autofocusing the sheet
     * raised the on-screen keyboard with it; `svh` kept the panel pinned to
     * the unshrunk layout viewport behind the keyboard, so a tap aimed at an
     * option landed on the overlay and dismissed the layer before the option's
     * onPointerDown could commit.
     *
     * Counted as well as located, because the count is what regresses: a
     * second one anywhere in this file is the bug coming back.
     */
    expect((combobox.match(/^\s*autoFocus$/gm) ?? []).length).toBe(1);
    expect(popover).toMatch(/^\s*autoFocus$/m);
    expect(sheet).not.toMatch(/^\s*autoFocus$/m);
  });

  it("matches FilterMultiSelect, the copy that never had the bug", () => {
    // Same component, same two shells, and its sheet has never autofocused.
    const filter = read("src/components/leads/filter-multi-select.tsx");
    const filterSheet = filter.slice(
      filter.indexOf("function MultiSelectSheet"),
    );
    expect(filterSheet).not.toMatch(/autoFocus/);
  });

  it("guards the dismissable layer on both PopoverContent and SheetContent", () => {
    for (const hook of [
      "onInteractOutside",
      "onPointerDownOutside",
      "onFocusOutside",
    ]) {
      expect(popover).toContain(`${hook}={guardDismiss}`);
      expect(sheet).toContain(`${hook}={guardDismiss}`);
    }
    // The guard has to be able to recognise both surfaces, which means both
    // refs are attached in both shells.
    for (const shell of [popover, sheet]) {
      expect(shell).toContain("ref={triggerRef}");
      expect(shell).toContain("ref={contentRef}");
    }
  });

  it("delegates both decisions to the tested helper rather than inlining them", () => {
    expect(combobox).toContain('from "@/components/ui/combobox-interaction"');
    expect(combobox).toContain("commitThenClose({");
    expect(combobox).toContain("keepsComboboxOpen(interaction, {");
    // The old order, which is what the commit-then-close test above exists to
    // keep out and this one keeps out of the component as well.
    expect(combobox).not.toMatch(/setOpen\(false\);\s*\n\s*onSelect\(/);
  });

  it("keeps the search input inside the content, and the popover non-modal", () => {
    // Outside the content it would be an outside-interaction on every
    // keystroke. Inside, Radix counts it as part of the layer.
    expect(popover.indexOf("<SearchBox")).toBeGreaterThan(
      popover.indexOf("<PopoverContent"),
    );
    expect(sheet.indexOf("<SearchBox")).toBeGreaterThan(
      sheet.indexOf("<SheetContent"),
    );
    // `modal` is never set, so Radix's Popover default — non-modal — stands.
    expect(combobox).not.toMatch(/<Popover\b[^>]*\bmodal/);
  });

  it("lets a composition say it is in flight without touching open", () => {
    expect(combobox).toContain("composingRef.current = true");
    expect(combobox).toContain("composingRef.current = false");
    // setQuery is the only thing typing moves. If it also closed the panel,
    // filtering would cost one reopen per keystroke.
    expect(combobox).not.toMatch(/setQuery\([^)]*\);\s*\n\s*setOpen\(/);
  });
});
