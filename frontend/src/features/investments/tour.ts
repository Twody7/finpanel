import { createElement } from "react";
import { TrendingUp } from "lucide-react";
import { registerTour } from "@/app/tours/registry";

registerTour({
  id: "investments",
  icon: createElement(TrendingUp),
  opening: true,
  matches: (p) => p === "/investments" || p.startsWith("/investments/"),
  steps: [
    { id: "intro", target: null, kind: "centred" },
    { id: "trade", target: "investments.trade", kind: "look" },
    { id: "import", target: "investments.import", kind: "look" },
    {
      id: "kraken",
      target: "investments.kraken",
      kind: "look",
      optional: true,
    },
  ],
});
