import { createElement } from "react";
import { Gauge } from "lucide-react";
import { registerTour } from "@/app/tours/registry";

registerTour({
  id: "utilities",
  icon: createElement(Gauge),
  opening: true,
  matches: (p) => p === "/utilities" || p.startsWith("/utilities/"),
  steps: [
    { id: "intro", target: null, kind: "centred" },
    {
      id: "categories",
      target: "utilities.categories",
      kind: "look",
      optional: true,
    },
    { id: "tabs", target: "utilities.tabs", kind: "look", optional: true },
    { id: "unit", target: "utilities.unit", kind: "look", optional: true },
    { id: "table", target: "utilities.table", kind: "look", optional: true },
    { id: "import", target: "utilities.import", kind: "look", optional: true },
  ],
});
