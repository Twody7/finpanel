import { createElement } from "react";
import { PAGE_ICONS } from "@/app/navigation";
import { registerTour } from "@/app/tours/registry";

/** The Dashboard tour: a replay only (the welcome is the Dashboard's first-visit tour). */
registerTour({
  id: "dashboard",
  icon: createElement(PAGE_ICONS.home, { "aria-hidden": true }),
  opening: false,
  matches: (pathname) => pathname === "/",
  steps: [
    { id: "start", target: "dashboard.start", kind: "look", optional: true },
    { id: "months", target: "dashboard.months", kind: "look", optional: true },
    {
      id: "categories",
      target: "dashboard.categories",
      kind: "look",
      optional: true,
    },
  ],
});
