import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { CATEGORIES, counts, page, summary, txn } from "../fixtures";
import { renderExpenses } from "../testing";
import { TRACKER_CATEGORIES, tracker } from "@/features/trackers/fixtures";

// jsdom lays nothing out: the toolbar's measured width is set here, wide.
vi.mock("@/shared/useElementWidth", async (original) => ({
  ...(await original<typeof import("@/shared/useElementWidth")>()),
  useElementWidth: () => [() => {}, 4000] as const,
}));

// Pottery stall counts nothing in Expenses; Cabin build counts its spending under Rent.
const POTTERY = tracker({ id: "tr-pottery", name: "Pottery stall" });
const CABIN = tracker({
  id: "tr-cabin",
  name: "Cabin build",
  sort_order: 1,
  spending_counted_in: "c-rent",
  account_ids: [],
});

function setup(rows: ReturnType<typeof txn>[]) {
  server.use(
    http.get("/api/v1/trackers", () => HttpResponse.json([POTTERY, CABIN])),
    http.get("/api/v1/categories", () =>
      HttpResponse.json([...CATEGORIES, ...TRACKER_CATEGORIES]),
    ),
    http.get("/api/v1/transactions", () => HttpResponse.json(page(rows))),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ all: rows.length })),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(summary({ booked: rows.length })),
    ),
  );
  return renderExpenses("/expenses?month=2026-09&view=all");
}

const sales = txn({
  id: "t-sales",
  description: "Market day",
  amount: "120.0000",
  classification: "categorised",
  category_id: "c-sales",
  tracker_id: "tr-pottery",
});
const timber = txn({
  id: "t-timber",
  description: "Sawmill",
  amount: "-80.0000",
  classification: "categorised",
  category_id: "c-timber",
  tracker_id: "tr-cabin",
});
const ownAccount = txn({
  id: "t-own",
  description: "Kiln hire",
  amount: "-35.0000",
  account_id: "a-pottery",
  account_name: "Pottery account",
  tracker_id: "tr-pottery",
});

test("a tracker's category reads with its tracker's name in front, and says where it counts", async () => {
  setup([timber]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const box = await within(grid).findByRole("combobox", {
    name: /Category for Sawmill/,
  });
  expect(box).toHaveTextContent(/^Cabin build ›\s*🪵\s*Timber$/);
  // The whole outcome in words, and the household category the side counts under.
  expect(
    within(box).getAllByTitle(/^Cabin build › Timber · counts under/),
  ).toBeTruthy();
});

test("the tracker's name gives way only when the chip runs out of room, and its › stays", async () => {
  setup([timber]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const box = await within(grid).findByRole("combobox", {
    name: /Category for Sawmill/,
  });
  const name = within(box).getByText("Cabin build");
  // A percentage cap on a chip sized to its content always cut the name; it shrinks first
  // instead, and only once the chip is out of room.
  expect(name.className).not.toMatch(/max-w-/);
  expect(name).toHaveClass("truncate", "shrink-[1000]");
  const separator = name.nextElementSibling!;
  expect(separator).toHaveTextContent("›");
  expect(separator).toHaveClass("shrink-0");
});

test("an entry whose side isn't counted wears a Not counted badge and no green", async () => {
  setup([sales, timber]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const sawmill = (await within(grid).findByText("Sawmill")).closest("tr")!;
  // Cabin build counts spending under Rent: counted, no badge.
  expect(within(sawmill).queryByText("Not counted")).not.toBeInTheDocument();
  const market = within(grid).getByText("Market day").closest("tr")!;
  // Pottery stall counts no income: the badge, and the amount isn't green.
  expect(within(market).getByText("Not counted")).toBeInTheDocument();
  expect(within(market).getByText(/120/)).not.toHaveClass("text-success");
  expect(within(market).getByTitle(/in Pottery stall only/)).toBeTruthy();
});

test("a household entry has no badge", async () => {
  setup([
    txn({
      id: "h",
      description: "EDP",
      classification: "categorised",
      category_id: "c-food",
    }),
  ]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  await within(grid).findByText("EDP");
  expect(within(grid).queryByText("Not counted")).not.toBeInTheDocument();
});

test("an uncategorised entry on a tracker's own account reads the tracker's name", async () => {
  setup([ownAccount]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  const box = await within(grid).findByRole("combobox", {
    name: /Category for Kiln hire/,
  });
  expect(box).toHaveTextContent("Pottery stall");
});

test("the picker groups tracker categories under their names, household first", async () => {
  const { user } = setup([txn({ id: "g", description: "Corner Grocer" })]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  await user.click(
    await within(grid).findByRole("combobox", { name: /Category for Corner/ }),
  );
  const list = await screen.findByRole("listbox");
  const groups = within(list).getAllByRole("group");
  expect(groups).toHaveLength(2);
  expect(groups[0]).toHaveAccessibleName("Pottery stall");
  expect(groups[1]).toHaveAccessibleName("Cabin build");
  expect(
    within(groups[0]!).getByRole("option", { name: /Sales/ }),
  ).toBeTruthy();
  expect(
    within(groups[1]!).getByRole("option", { name: /Timber, Cabin build/ }),
  ).toBeTruthy();
  // A household category stands outside every group.
  const food = within(list).getByRole("option", { name: /Food/ });
  expect(groups.some((g) => g.contains(food))).toBe(false);
});

test("an entry on a tracker's own account is offered that tracker's categories only", async () => {
  const { user } = setup([ownAccount]);
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  await user.click(
    await within(grid).findByRole("combobox", { name: /Category for Kiln/ }),
  );
  const list = await screen.findByRole("listbox");
  const names = within(list)
    .getAllByRole("option")
    .map((o) => o.textContent ?? "");
  expect(names.some((n) => n.includes("Food"))).toBe(false);
  expect(names.some((n) => n.includes("Timber"))).toBe(false);
  expect(names.some((n) => n.includes("Clay"))).toBe(true);
  expect(names.some((n) => n.includes("Internal transfer"))).toBe(true);
  expect(names.some((n) => n.includes("Exclude"))).toBe(true);
});
