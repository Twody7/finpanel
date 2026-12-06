import { createElement } from "react";
import { PiggyBank } from "lucide-react";
import { registerTour } from "@/app/tours/registry";

registerTour({
  id: "children",
  icon: createElement(PiggyBank),
  opening: true,
  matches: (p) => p === "/children" || p.startsWith("/children/"),
  steps: [
    { id: "intro", target: null, kind: "centred" },
    { id: "child", target: "children.child", kind: "look", optional: true },
    { id: "trade", target: "children.trade", kind: "look", optional: true },
    {
      id: "accounts",
      target: "children.accounts",
      kind: "look",
      optional: true,
    },
  ],
});
