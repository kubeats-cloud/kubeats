import Image from "next/image";
import { DesktopNav } from "@/components/layout/desktop-nav";
import { NotificationBell } from "@/components/layout/notification-bell";
import { SignOutButton } from "@/components/layout/sign-out-button";
import type { NavItem } from "@/lib/nav";
import type { NotificationItem } from "@/lib/notification-kinds";
import type { Role } from "@/lib/auth";

/**
 * How each role is named on screen.
 *
 * A MAP RATHER THAN `capitalize`, which is what this used. The CSS was fine for
 * two values and wrong on the third: `team_lead` renders as "Team_lead", the
 * underscore and all. One place to name a role, so the bar and the badge below
 * cannot disagree.
 */
const ROLE_LABEL: Record<Role, string> = {
  rep: "Rep",
  team_lead: "Team lead",
  admin: "Admin",
};

/**
 * The app bar.
 *
 * It used to be the flame gradient end to end, which looked like the brand and
 * hid it: the logo is itself a red-to-gold flame, so sitting it on a red-to-gold
 * bar left a mark you could only find if you knew it was there. The bar is now
 * a white surface with a hairline border — the logo carries its own colour
 * against it, and the wordmark is near-black and legible at a glance.
 *
 * The flame did not leave the app, it left the chrome: it is on primary
 * actions, the active tab, and section accents, where it means "this is the
 * thing to press" rather than "this is a header". Restraint in the frame is
 * what makes the accents read as deliberate.
 *
 * Sign-out lives here because reps have no Settings tab, so it has to be
 * reachable from every screen for everyone. It is the one control in this bar
 * that can answer back: a rep with a visit still open is refused and sent to
 * finish it, which is why it is its own client component.
 */
export function TopBar({
  name,
  role,
  showRole,
  items,
  notifications,
  showBell,
}: {
  name: string;
  role: Role;
  /** Only true when a profile row actually loaded, so we never label a guess. */
  showRole: boolean;
  items: NavItem[];
  /** What is currently due for this reader, computed in the layout. */
  notifications: NotificationItem[];
  /**
   * Whether this reader has a bell at all.
   *
   * ⚠ SEPARATE FROM `notifications.length`, deliberately. An ADMIN has no bell;
   * a rep with nothing due has a bell with no badge. Keying presence off the
   * count would collapse those two into one and take the bell away from every
   * rep on a quiet morning - which reads as a broken header, not as calm.
   */
  showBell: boolean;
}) {
  return (
    <header
      /*
        `data-app-bar` is addressed by the `@media print` block in globals.css,
        which hides the shell so a printed page reads as a document rather than
        as a screenshot of an app. An attribute rather than a class because a
        class here would read as styling and be the first thing a restyle
        removed.
      */
      data-app-bar
      className="border-border bg-card sticky top-0 z-30 border-b"
    >
      <div className="mx-auto flex h-14 w-full max-w-2xl items-center gap-3 px-4 md:h-16 md:max-w-6xl md:gap-6 md:px-6">
        {/* Brand ---------------------------------------------------------- */}
        <div className="flex min-w-0 items-center gap-2.5">
          <Image
            src="/brand/kubeats-mark.png"
            alt=""
            width={36}
            height={36}
            priority
            className="size-8 shrink-0 md:size-9"
          />
          <div className="min-w-0 leading-none">
            <p className="text-[15px] font-semibold tracking-tight md:text-base">
              KUbeats
            </p>
            <p className="text-muted-foreground mt-0.5 truncate text-[11px] md:hidden">
              {name}
            </p>
          </div>
        </div>

        <div className="flex-1" />

        <DesktopNav items={items} />

        {/* Identity and exit ---------------------------------------------- */}
        <div className="flex shrink-0 items-center gap-2 md:gap-3">
          <span className="border-border hidden h-6 border-l md:block" />

          <div className="hidden text-right md:block">
            <p className="text-[13px] leading-tight font-medium">{name}</p>
            {showRole && (
              <p className="text-muted-foreground text-[11px] leading-tight">
                {ROLE_LABEL[role]}
              </p>
            )}
          </div>

          {/* The narrow-screen badge, where the name block above is hidden.
              A team lead gets one too: on a phone it is the only thing on
              screen saying which workspace you are in, and "no badge" has
              meant "rep" since this was written. */}
          {showRole && role !== "rep" && (
            <span className="bg-secondary text-muted-foreground rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase md:hidden">
              {ROLE_LABEL[role]}
            </span>
          )}

          {/*
            THE BELL SITS BEFORE SIGN-OUT, which puts the two controls that can
            change what is on screen together at the end of the bar and keeps
            the destructive one last. An ADMIN gets no bell rather than an empty
            one: `bellFor()` returns before it queries anything, and `showBell`
            is what makes that absence deliberate rather than a count of zero.
          */}
          {showBell && <NotificationBell items={notifications} />}

          {/*
            A CLIENT COMPONENT, because sign-out can now be REFUSED. A rep still
            checked in somewhere is told to finish that visit first, and the
            refusal needs somewhere to appear and a way back to the visit — see
            sign-out-button.tsx. The check itself is the server action's; this
            bar only makes room for the answer.
          */}
          <SignOutButton />
        </div>
      </div>
    </header>
  );
}
