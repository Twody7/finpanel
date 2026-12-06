import { createElement } from "react";
import { Settings } from "lucide-react";
import { registerTour } from "@/app/tours/registry";

registerTour({
  id: "admin",
  icon: createElement(Settings),
  opening: true,
  matches: (p) =>
    (p === "/admin" || p.startsWith("/admin/")) && p !== "/admin/accounts",
  steps: [
    { id: "intro", target: null, kind: "centred" },
    { id: "household", target: "admin.household", kind: "look" },
    { id: "accounts", target: "admin.accounts", kind: "look" },
    { id: "categories", target: "admin.categories", kind: "look" },
    { id: "system", target: "admin.system", kind: "look" },
  ],
});
