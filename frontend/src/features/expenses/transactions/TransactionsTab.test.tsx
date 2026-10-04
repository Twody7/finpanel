import { screen, waitFor } from "@testing-library/react";
import { delay, http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts, page, summary, txn } from "../fixtures";
import { renderExpenses } from "../testing";

const account = (o: Record<string, unknown> = {}) => ({
  id: "a1",
  kind: "bank",
  display_name: "CGD",
  last_synced_at: "2026-09-30T07:00:00Z",
  archived_at: null,
  ...o,
});

test("no accounts points at Accounts and at the import", async () => {
  renderExpenses("/expenses?month=2026-09", { accounts: [] });
  expect(
    await screen.findByRole("heading", {
      name: "Connect a bank to see your transactions",
    }),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Connect a bank" })).toHaveAttribute(
    "href",
    "/admin/accounts",
  );
  expect(
    screen.getByRole("link", { name: "or import past months" }),
  ).toHaveAttribute("href", "/expenses/import");
});

test("waiting for the first sync is not 'no transactions'", async () => {
  renderExpenses("/expenses?month=2026-09", {
    accounts: [account({ last_synced_at: null })],
  });
  expect(
    await screen.findByRole("heading", { name: "Waiting for the first sync" }),
  ).toBeInTheDocument();
});

test("an empty month says so and when the bank last synced", async () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  renderExpenses("/expenses?month=2026-09", {
    accounts: [account({ last_synced_at: twoHoursAgo })],
  });
  expect(
    await screen.findByRole("heading", { name: "No entries in September" }),
  ).toBeInTheDocument();
  expect(screen.getByText("Last synced 2 hours ago")).toBeInTheDocument();
});

test("no categories points at Categories", async () => {
  server.use(http.get("/api/v1/categories", () => HttpResponse.json([])));
  renderExpenses("/expenses?month=2026-09");
  expect(
    await screen.findByRole("heading", {
      name: "Add categories to start categorising",
    }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("link", { name: "Manage categories" }),
  ).toHaveAttribute("href", "/admin/categories");
});

test("a fully sorted month celebrates quietly and points at the next one", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        counts({ triage: 0, all: 58, latest_unsorted_month: "2026-08" }),
      ),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json(
        summary({ spent: "1842.3000", booked: 58, sorted: 58 }),
      ),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=triage");
  expect(
    await screen.findByText(
      "September is fully categorised ✓ — 58 entries, €1,842.30 spent",
    ),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "See overview" })).toHaveAttribute(
    "href",
    expect.stringContaining("/expenses/overview"),
  );
  expect(
    screen.getByRole("link", { name: /Next month to categorise: August/ }),
  ).toBeInTheDocument();
});

test("hide sorted refetches the page", async () => {
  let calls = 0;
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        counts({ triage: 1, all: 2, latest_unsorted_month: "2026-09" }),
      ),
    ),
    http.get("/api/v1/transactions", () => {
      calls++;
      return HttpResponse.json(
        page([
          txn({ id: "t1" }),
          txn({
            id: "t2",
            classification: "excluded",
            triage_source: "manual",
          }),
        ]),
      );
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(
    await screen.findByRole("button", { name: "Hide categorised (1)" }),
  );
  await waitFor(() => expect(calls).toBeGreaterThanOrEqual(2));
});

test("archived-only accounts with entries still show the table", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ triage: 1, all: 1 })),
    ),
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(page([txn({ id: "t1" })])),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=triage", {
    accounts: [account({ archived_at: "2026-01-01T00:00:00Z" })],
  });
  expect(await screen.findByRole("grid")).toBeInTheDocument();
});

test("no categories with entries still show the table", async () => {
  server.use(
    http.get("/api/v1/categories", () => HttpResponse.json([])),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ triage: 1, all: 1 })),
    ),
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(page([txn({ id: "t1" })])),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=triage");
  expect(await screen.findByRole("grid")).toBeInTheDocument();
});

test("the sorted card shows without the spent figure while the summary fails", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ triage: 0, all: 1 })),
    ),
    http.get("/api/v1/expenses/summary", () =>
      HttpResponse.json({}, { status: 500 }),
    ),
  );
  renderExpenses("/expenses?month=2026-09&view=triage");
  expect(
    await screen.findByText("September is fully categorised ✓ — 1 entry"),
  ).toBeInTheDocument();
});

test("cards show placeholders after a beat while the month loads, not a blank page", async () => {
  server.use(
    http.get("/api/v1/expenses/summary", async () => {
      await delay("infinite");
      return HttpResponse.json(summary());
    }),
    http.get("/api/v1/transactions/counts", async () => {
      await delay("infinite");
      return HttpResponse.json(counts());
    }),
  );
  renderExpenses("/expenses?month=2026-09");
  await screen.findByRole("tablist");
  // Nothing flashes for a fast answer…
  expect(screen.queryByTestId("summary-skeleton")).not.toBeInTheDocument();
  expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  // …but a slow one gets card-shaped placeholders.
  expect(await screen.findByTestId("summary-skeleton")).toHaveClass(
    "h-36",
    "animate-pulse",
  );
  expect(screen.getByText("Loading…")).toBeInTheDocument();
});

test("the table body shows a placeholder while its first page loads", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ triage: 1, all: 1 })),
    ),
    http.get("/api/v1/transactions", async () => {
      await delay("infinite");
      return HttpResponse.json(page([]));
    }),
  );
  renderExpenses("/expenses?month=2026-09");
  await screen.findByRole("grid", { name: "Transactions" });
  expect(await screen.findByText("Loading…")).toBeInTheDocument();
});

describe("on a phone", () => {
  beforeEach(() => {
    window.matchMedia = ((q: string) => ({
      matches: false,
      media: q,
      addEventListener() {},
      removeEventListener() {},
    })) as never;
  });

  test("a fully sorted month shows the same card", async () => {
    server.use(
      http.get("/api/v1/transactions/counts", () =>
        HttpResponse.json(counts({ triage: 0, all: 58 })),
      ),
      http.get("/api/v1/expenses/summary", () =>
        HttpResponse.json(summary({ spent: "1842.3000" })),
      ),
    );
    renderExpenses("/expenses?month=2026-09&view=triage");
    expect(
      await screen.findByText(/September is fully categorised ✓ — 58 entries/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "See overview" }),
    ).toBeInTheDocument();
  });

  test("hide sorted refetches the page", async () => {
    let calls = 0;
    server.use(
      http.get("/api/v1/transactions/counts", () =>
        HttpResponse.json(counts({ triage: 1, all: 2 })),
      ),
      http.get("/api/v1/transactions", () => {
        calls++;
        return HttpResponse.json(
          page([
            txn({ id: "t1" }),
            txn({
              id: "t2",
              classification: "excluded",
              triage_source: "manual",
            }),
          ]),
        );
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    await user.click(
      await screen.findByRole("button", { name: "Hide categorised (1)" }),
    );
    await waitFor(() => expect(calls).toBeGreaterThanOrEqual(2));
  });
});

test("a failed counts request shows an error instead of a blank body", async () => {
  server.use(
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        { title: "Boom", detail: "Counts unavailable" },
        { status: 500 },
      ),
    ),
  );
  renderExpenses("/expenses?month=2026-09");
  expect(await screen.findByRole("alert")).toBeInTheDocument();
});
