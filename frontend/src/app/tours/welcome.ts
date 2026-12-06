import { createElement } from "react";
import { Logo } from "@/shared/ui/Logo";
import { registerTour } from "./registry";
import type { TourStep } from "./types";

/** A rail or drawer entry: look only, the card to its right, 4px cut-out padding. */
const entry = (id: string, optional = false): TourStep => ({
  id,
  target: `welcome.${id}`,
  kind: "look",
  side: "right",
  pad: 4,
  ...(optional ? { optional: true } : {}),
});

/**
 * The welcome tour. One list serves both devices: on a phone the bell comes first (it sits
 * outside the drawer, which turns everything outside it inert once open), then Menu (click:
 * Next opens the drawer), then the entries; on desktop the bell follows the entries, in the
 * rail's own order. `notificationsPhone` is the phone's copy of the bell step.
 */
registerTour({
  id: "welcome",
  icon: createElement(Logo, { variant: "mark", className: "h-6", alt: "" }),
  opening: true,
  holdsRail: true,
  matches: (pathname) => pathname === "/",
  steps: [
    { id: "intro", target: null, kind: "centred" },
    {
      ...entry("notificationsPhone"),
      target: "welcome.notifications",
      device: "phone",
    },
    {
      id: "menu",
      target: "welcome.menu",
      kind: "click",
      device: "phone",
    },
    entry("home"),
    entry("expenses"),
    entry("plan"),
    entry("investments", true),
    entry("networth", true),
    entry("utilities", true),
    { ...entry("children", true), titleFromTarget: true },
    entry("trackers", true),
    { ...entry("notifications"), device: "desktop" },
    {
      ...entry("admin"),
      extra: { to: "/admin/accounts", labelKey: "tours.welcome.goToAccounts" },
    },
  ],
});
