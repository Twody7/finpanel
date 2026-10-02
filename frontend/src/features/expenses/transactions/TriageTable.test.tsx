import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts, page, summary, txn } from "../fixtures";
import { renderExpenses } from "../testing";

const rows = [
  txn({ id: "t1", description: "Corner Grocer", amount: "-42.1000" }),
  txn({
    id: "t2",
    description: "Farmácia Silva",
    amount: "-12.4000",
    shortlist: ["c-health", "c-child"],
  }),
  txn({
    id: "t3",
    description: "EDP",
    amount: "-61.0200",
    classification: "categorised",
    category_id: "c-food",
    triage_source: "rule",
    rule: { id: "r1", pattern: "edp" },
  }),
  txn({
    id: "t4",
    description: "Card purchase",
    status: "pending",
    booking_date: null,
  }),
];

beforeEach(() => {
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(page(rows, { total: 4 })),
    ),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        counts({
          triage: 2,
          rule: 1,
          all: 4,
          latest_unsorted_month: "2026-09",
        }),
      ),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(summary({ booked: 3, sorted: 1, unsorted: 2 })),
    ),
  );
});

test("presets show counts and the rows render with their outcome", async () => {
  renderExpenses("/expenses?month=2026-09&view=all");
  const grid = await screen.findByRole("grid", { name: "Transactions" });
  expect(screen.getByRole("button", { name: "To sort 2" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect(screen.getByRole("button", { name: "All 4" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(within(grid).getByText("by rule")).toBeInTheDocument();
  expect(within(grid).getByText("Sort once booked")).toBeInTheDocument();
  expect(within(grid).getByText("1–4 of 4")).toBeInTheDocument();
});

test("typing filters the picker and Enter assigns, keeps the row and moves on", async () => {
  let body: unknown;
  server.use(
    http.put("/api/v1/transactions/t1/triage", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({
        previous: [
          {
            id: "t1",
            classification: null,
            category_id: null,
            triage_source: null,
            rule_id: null,
            suggested_rule_id: null,
            transfer_peer_id: null,
          },
        ],
        rule: null,
        applied: 0,
      });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  const first = await screen.findByRole("combobox", {
    name: /Category for Corner Grocer/,
  });
  first.focus();
  await user.keyboard("fo{Enter}");
  await waitFor(() =>
    expect(body).toEqual({
      outcome: { kind: "category", category_id: "c-food" },
    }),
  );
  expect(screen.getByText("Corner Grocer")).toBeInTheDocument(); // stays in place
  expect(
    screen.getByRole("combobox", { name: /Category for Farmácia Silva/ }),
  ).toHaveFocus();
});

test("number keys pick from a shortlist", async () => {
  let body: unknown;
  server.use(
    http.put("/api/v1/transactions/t2/triage", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ previous: [], rule: null, applied: 0 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (
    await screen.findByRole("combobox", { name: /Category for Farmácia Silva/ })
  ).focus();
  await user.keyboard("2");
  await waitFor(() =>
    expect(body).toEqual({
      outcome: { kind: "category", category_id: "c-child" },
    }),
  );
});

test("switching preset writes the view to the URL", async () => {
  const { router, user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(await screen.findByRole("button", { name: "By rule 1" }));
  expect(router.state.location.search).toMatchObject({
    view: "rule",
    month: "2026-09",
  });
});

test("next page uses the cursor", async () => {
  const seen: (string | null)[] = [];
  server.use(
    http.get("/api/v1/transactions", ({ request }) => {
      const cursor = new URL(request.url).searchParams.get("cursor");
      seen.push(cursor);
      return HttpResponse.json(
        cursor
          ? page([txn({ id: "t9" })], {
              total: 101,
              start_index: 100,
              prev_cursor: "p",
            })
          : page(rows, { total: 101, next_cursor: "n" }),
      );
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(await screen.findByRole("button", { name: "Next" }));
  expect(await screen.findByText("101–101 of 101")).toBeInTheDocument();
  expect(seen).toContain("n");
});
