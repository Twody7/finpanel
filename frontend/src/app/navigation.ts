import {
  CalendarCheck,
  Gauge,
  Gem,
  Layers,
  LayoutDashboard,
  PiggyBank,
  ReceiptText,
  TrendingUp,
  type LucideIcon,
} from "lucide-react";

export const PAGES = [
  { key: "home", path: "/", labelKey: "nav.home" },
  { key: "expenses", path: "/expenses/{-$tab}", labelKey: "nav.expenses" },
  { key: "plan", path: "/plan", labelKey: "nav.plan" },
  { key: "investments", path: "/investments", labelKey: "nav.investments" },
  { key: "networth", path: "/net-worth", labelKey: "nav.networth" },
  // Its tab is a utility's category id.
  { key: "utilities", path: "/utilities/{-$tab}", labelKey: "nav.utilities" },
  // Its tab is a child's id. Only Admin → General's Children's savings switch turns it on.
  { key: "children", path: "/children/{-$tab}", labelKey: "nav.children" },
  // Its tab is a tracker's id. The entry shows only while an active tracker exists.
  { key: "trackers", path: "/trackers/{-$tab}", labelKey: "nav.trackers" },
] as const;

export type PageKey = (typeof PAGES)[number]["key"];

/** What `navigation.enabled_pages` holds when unset: Children is switched on in Admin. */
export const DEFAULT_PAGES: PageKey[] = [
  "home",
  "expenses",
  "plan",
  "investments",
  "networth",
  "utilities",
  "trackers",
];

/** Each page's icon: the sidebar's, and the one beside its switch in Admin's Menu entries. */
export const PAGE_ICONS: Record<PageKey, LucideIcon> = {
  home: LayoutDashboard,
  expenses: ReceiptText,
  plan: CalendarCheck,
  investments: TrendingUp,
  networth: Gem,
  utilities: Gauge,
  children: PiggyBank,
  trackers: Layers,
};
