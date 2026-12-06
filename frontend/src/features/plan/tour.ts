import { createElement } from "react";
import { PAGE_ICONS } from "@/app/navigation";
import { registerTour } from "@/app/tours/registry";

registerTour({
  id: "plan",
  icon: createElement(PAGE_ICONS.plan, { "aria-hidden": true }),
  opening: true,
  matches: (pathname) => pathname === "/plan" || pathname.startsWith("/plan/"),
  steps: [
    { id: "intro", target: null, kind: "centred", route: "/plan" },
    { id: "month", target: "plan.month", kind: "look", route: "/plan" },
    {
      id: "roles",
      target: "plan.roles",
      kind: "look",
      route: "/plan",
      optional: true,
    },
    { id: "how", target: null, kind: "centred", route: "/plan" },
  ],
});
