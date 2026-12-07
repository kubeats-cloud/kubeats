"use client";

import { useState } from "react";
import { MenuIcon } from "lucide-react";
import { SidebarNav } from "@/components/layout/sidebar-nav";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { NavGroup } from "@/lib/nav";

/**
 * The supervisor's navigation on a phone.
 *
 * ⚠ A DRAWER RATHER THAN A THUMB BAR, and the asymmetry with the rep is the
 * point. A rep's five screens are the job, used one-handed at a school gate, so
 * they are pinned where a thumb reaches. A supervisor's fourteen are read
 * sitting down, usually on a laptop, and occasionally checked on a phone — so
 * on a phone they get the same four groups behind one tap instead of a bar that
 * could show a third of them.
 *
 * ⚠ IT IS THE SAME COMPONENT THE SIDEBAR USES. `SidebarNav` renders both, so
 * the groups, their order and their labels cannot differ between the two
 * widths. Only the row height does, because this one is under a thumb.
 *
 * State is local and deliberately touches no URL: opening a menu is not a
 * navigation, and a `?menu=open` would put a dialog in somebody's back button.
 */
export function NavDrawer({
  groups,
  roleLabel,
}: {
  groups: NavGroup[];
  /** "Admin" or "Team lead" — says which workspace this menu belongs to. */
  roleLabel: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    // `md:hidden`: above this width the sidebar is on screen permanently and a
    // hamburger beside it would be a second door to the same room.
    <div className="md:hidden">
      <Sheet open={open} onOpenChange={setOpen}>
        {/*
          Not `SheetTrigger`, because the button carries a `Button` of its own
          and `asChild` nesting buys nothing here: the open state is already
          lifted so the links can close it.
        */}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="text-muted-foreground hover:text-foreground -ml-1 size-9"
          aria-label="Open menu"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <MenuIcon className="size-[20px]" aria-hidden />
        </Button>

        <SheetContent
          side="left"
          /*
            ⚠ `data-[side=left]:w-[17rem]`, NOT A BARE `w-[17rem]`. The
            primitive sizes a left sheet with `data-[side=left]:w-3/4` and
            tailwind-merge treats a base utility and a variant of it as
            different keys, so a plain width here would lose to that variant
            and the drawer would be three-quarters of the screen. Matching the
            variant is what overrides it — the same trap the field-activity
            panel documents for the right-hand side.
          */
          className="gap-0 p-0 data-[side=left]:w-[17rem] sm:data-[side=left]:max-w-[17rem]"
        >
          <SheetHeader className="border-border border-b">
            <SheetTitle className="pr-10">Menu</SheetTitle>
            <SheetDescription>{roleLabel} workspace</SheetDescription>
          </SheetHeader>

          {/*
            Scrolls inside the sheet rather than with it, so the header stays
            readable on a short screen with four groups open.
          */}
          <SidebarNav
            groups={groups}
            onNavigate={() => setOpen(false)}
            className="flex-1 overflow-y-auto px-3 py-4"
          />
        </SheetContent>
      </Sheet>
    </div>
  );
}
