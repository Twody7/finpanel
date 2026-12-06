import { createElement } from "react";
import { Gem } from "lucide-react";
import { registerTour } from "@/app/tours/registry";

registerTour({
  id: "networth",
  icon: createElement(Gem),
  opening: true,
  matches: (p) => p === "/net-worth" || p.startsWith("/net-worth/"),
  steps: [
    { id: "intro", target: null, kind: "centred" },
    { id: "figures", target: "networth.figures", kind: "look" },
    { id: "items", target: "networth.items", kind: "look" },
  ],
});
