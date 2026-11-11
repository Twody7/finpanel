import { overviewFixture } from "./fixtures";
import {
  SECTOR_ICON,
  SECTOR_KEYS,
  sectorSplit,
  sectorsPending,
  type SectorSlice,
} from "./sectors";

test("fourteen sectors, each with its icon", () => {
  expect(SECTOR_KEYS.map((key) => [key, SECTOR_ICON[key].displayName])).toEqual(
    [
      ["technology", "Cpu"],
      ["health_care", "HeartPulse"],
      ["financials", "Landmark"],
      ["consumer_discretionary", "ShoppingBag"],
      ["consumer_staples", "ShoppingBasket"],
      ["communication_services", "RadioTower"],
      ["industrials", "Factory"],
      ["energy", "Fuel"],
      ["materials", "Pickaxe"],
      ["utilities", "Zap"],
      ["real_estate", "House"],
      ["crypto", "Bitcoin"],
      ["bonds_cash", "Banknote"],
      // CircleHelp, by its current name.
      ["unknown", "CircleQuestionMark"],
    ],
  );
});

test("an overview with sector lookups off has none, and is not looking them up", () => {
  const overview = overviewFixture();
  expect(sectorSplit(overview)).toEqual([]);
  expect(sectorsPending(overview)).toBe(false);
});

test("the sectors the overview carries, and whether the first lookup runs", () => {
  const slices: SectorSlice[] = [
    {
      sector: "technology",
      value: "600.00",
      pct: "60.00",
      instrument_ids: ["i-1"],
    },
  ];
  const overview = {
    ...overviewFixture(),
    by_sector: slices,
    sectors_pending: true,
  };
  expect(sectorSplit(overview)).toEqual(slices);
  expect(sectorsPending(overview)).toBe(true);
});
