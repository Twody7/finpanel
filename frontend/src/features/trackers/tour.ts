import { createElement } from "react";
import { Layers } from "lucide-react";
import { registerTour } from "@/app/tours/registry";

registerTour({
  id: "trackers",
  icon: createElement(Layers),
  opening: true,
  matches: (p) => p === "/trackers" || p.startsWith("/trackers/"),
  steps: [
    { id: "intro", target: null, kind: "centred" },
    { id: "tracker", target: "trackers.tracker", kind: "look", optional: true },
    { id: "figures", target: "trackers.figures", kind: "look", optional: true },
    { id: "admin", target: null, kind: "centred" },
  ],
});
