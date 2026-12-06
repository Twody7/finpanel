import { createElement } from "react";
import { PAGE_ICONS } from "@/app/navigation";
import { registerTour } from "@/app/tours/registry";

const TABS = "/expenses";

registerTour({
  id: "expenses",
  icon: createElement(PAGE_ICONS.expenses, { "aria-hidden": true }),
  opening: true,
  matches: (pathname) => pathname === TABS || pathname.startsWith(`${TABS}/`),
  steps: [
    { id: "intro", target: null, kind: "centred", route: TABS },
    { id: "month", target: "expenses.month", kind: "look", route: TABS },
    {
      id: "empty",
      target: "expenses.empty",
      kind: "look",
      route: TABS,
      optional: true,
    },
    {
      id: "overview",
      target: "expenses.overview",
      kind: "click",
      route: TABS,
      to: `${TABS}/overview`,
    },
    {
      id: "rules",
      target: "expenses.rules",
      kind: "click",
      route: `${TABS}/overview`,
      to: `${TABS}/rules`,
    },
    {
      id: "import",
      target: "expenses.import",
      kind: "click",
      route: `${TABS}/rules`,
      to: `${TABS}/import`,
    },
    {
      id: "startImport",
      target: "expenses.startImport",
      kind: "look",
      route: `${TABS}/import`,
    },
  ],
});
