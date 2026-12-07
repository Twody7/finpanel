import { createElement } from "react";
import { Landmark } from "lucide-react";
import { registerTour } from "@/app/tours/registry";

registerTour({
  id: "accounts",
  icon: createElement(Landmark),
  opening: true,
  matches: (p) => p === "/admin/accounts",
  steps: [
    { id: "intro", target: null, kind: "centred" },
    { id: "setup", target: "accounts.setup", kind: "look", optional: true },
    { id: "connect", target: "accounts.connect", kind: "look", optional: true },
    { id: "manual", target: "accounts.manual", kind: "look" },
    { id: "later", target: null, kind: "centred" },
  ],
});
