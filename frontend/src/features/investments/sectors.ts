import {
  Banknote,
  Bitcoin,
  CircleHelp,
  Cpu,
  Factory,
  Fuel,
  HeartPulse,
  House,
  Landmark,
  Pickaxe,
  RadioTower,
  ShoppingBag,
  ShoppingBasket,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { Overview } from "./api";

/**
 * The sectors the By sector donut names: the eleven GICS sectors, then Crypto (every coin),
 * Bonds and cash (the non-equity part of a fund) and Unknown (no data yet).
 */
export const SECTOR_KEYS = [
  "technology",
  "health_care",
  "financials",
  "consumer_discretionary",
  "consumer_staples",
  "communication_services",
  "industrials",
  "energy",
  "materials",
  "utilities",
  "real_estate",
  "crypto",
  "bonds_cash",
  "unknown",
] as const;

export type SectorKey = (typeof SECTOR_KEYS)[number];

/** Each sector's icon, in its badge in the legend and the donut's centre. */
export const SECTOR_ICON: Record<SectorKey, LucideIcon> = {
  technology: Cpu,
  health_care: HeartPulse,
  financials: Landmark,
  consumer_discretionary: ShoppingBag,
  consumer_staples: ShoppingBasket,
  communication_services: RadioTower,
  industrials: Factory,
  energy: Fuel,
  materials: Pickaxe,
  utilities: Zap,
  real_estate: House,
  crypto: Bitcoin,
  bonds_cash: Banknote,
  unknown: CircleHelp,
};

/**
 * One sector's part of the worth, as the overview sends it: its value in the base currency,
 * its share in percent units, and the holdings that make it up, largest first.
 */
export type SectorSlice = {
  sector: SectorKey;
  value: string;
  pct: string;
  instrument_ids: string[];
};

// The backend round adds `by_sector` and `sectors_pending` to OverviewOut; these two
// accessors then give way to the generated type.
type WithSectors = Overview & {
  by_sector?: SectorSlice[];
  sectors_pending?: boolean;
};

/** How the worth splits by sector: none until the overview carries it. */
export const sectorSplit = (o: Overview): SectorSlice[] =>
  (o as WithSectors).by_sector ?? [];

/** Whether the first sector lookup is still running. */
export const sectorsPending = (o: Overview): boolean =>
  (o as WithSectors).sectors_pending ?? false;
