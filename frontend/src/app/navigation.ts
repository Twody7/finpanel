export const PAGES = [
  { key: "home", path: "/", labelKey: "nav.home" },
  { key: "expenses", path: "/expenses/{-$tab}", labelKey: "nav.expenses" },
  { key: "plan", path: "/plan", labelKey: "nav.plan" },
  { key: "investments", path: "/investments", labelKey: "nav.investments" },
] as const;

export type PageKey = (typeof PAGES)[number]["key"];
