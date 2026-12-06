"use client";

import { useState } from "react";
import { ActivityCard } from "@/components/activity/activity-card";
import {
  ACTIVITY_TABS,
  DEFAULT_ACTIVITY_TAB,
  type ActivityPanelKey,
} from "@/components/activity/activity-tabs-meta";

/**
 * The container the five reports share.
 *
 * ⚠ CARD SWITCHING IS LOCAL STATE, NOT NAVIGATION. The five report panels
 * (`rep`/`call`/`pipeline`/`institute`/`field`) are fetched and rendered
 * server-side once, on the Activity page's own load — this component only
 * decides which ONE is visible, via a plain `useState` and the `hidden`
 * attribute on its siblings. Clicking a card never calls `router.push` and
 * never re-renders the page, which is what "swaps the report in place" means
 * here.
 *
 * `initialTab` seeds the state from `?tab=`, so a report's own Apply/Clear/
 * sort/page link — which DOES navigate, because it needs fresh server data —
 * can carry `tab=<itself>` and land back on the card the reader was using.
 * Between navigations, though, this state can drift from the URL (switching
 * cards never writes one), which is why every outgoing link a report box
 * builds states its own tab explicitly rather than trusting `?tab=`.
 */
export function ActivityTabs({
  initialTab = DEFAULT_ACTIVITY_TAB,
  rep,
  call,
  pipeline,
  institute,
  field,
}: {
  initialTab?: ActivityPanelKey;
  rep: React.ReactNode;
  call: React.ReactNode;
  pipeline: React.ReactNode;
  institute: React.ReactNode;
  field: React.ReactNode;
}) {
  const [tab, setTab] = useState<ActivityPanelKey>(initialTab);
  const panels: Record<ActivityPanelKey, React.ReactNode> = {
    rep,
    call,
    pipeline,
    institute,
    field,
  };

  return (
    <>
      <div
        role="tablist"
        aria-label="Activity report"
        className="mb-4 flex flex-wrap gap-2"
      >
        {ACTIVITY_TABS.map((card) => (
          <ActivityCard
            key={card.key}
            label={card.label}
            description={card.description}
            /*
             * A link card is never "active": it does not select a panel in
             * this tablist, so highlighting it would promise a swap that does
             * not happen. See `ActivityCard`'s header.
             */
            active={!card.href && tab === card.key}
            href={card.href}
            onClick={
              card.href ? undefined : () => setTab(card.key as ActivityPanelKey)
            }
          />
        ))}
      </div>

      {/* Only the cards that own one. A link card has no panel to hide. */}
      {ACTIVITY_TABS.filter((card) => !card.href).map((card) => (
        <div key={card.key} hidden={tab !== card.key}>
          {panels[card.key as ActivityPanelKey]}
        </div>
      ))}
    </>
  );
}
