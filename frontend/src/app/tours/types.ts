export type TourId =
  | "welcome"
  | "dashboard"
  | "expenses"
  | "plan"
  | "investments"
  | "networth"
  | "utilities"
  | "children"
  | "trackers"
  | "admin"
  | "accounts";

export type ToursState = { seen: TourId[]; off: boolean };
