import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts, page, txn } from "../fixtures";
import { renderExpenses } from "../testing";

beforeEach(() => {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({ id: "t1", description: "Corner Grocer" }),
          txn({
            id: "t2",
            description: "Farmácia Silva",
            shortlist: ["c-health", "c-child"],
          }),
          txn({ id: "t3", description: "Café Central", status: "pending" }),
        ]),
      ),
    ),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        counts({ triage: 3, all: 3, latest_unsorted_month: "2026-09" }),
      ),
    ),
  );
});
afterEach(() => {
  // restore the desktop default from setup.ts
  window.matchMedia = ((q: string) => ({
    matches: /min-width/.test(q),
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
});

test("rows are tappable and open a bottom sheet with search", async () => {
  let body: unknown;
  server.use(
    http.put("/api/v1/transactions/t1/triage", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ previous: [], rule: null, applied: 0 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  expect(screen.queryByRole("grid")).not.toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: /Corner Grocer/ }));
  const sheet = await screen.findByRole("dialog", { name: "Corner Grocer" });
  await user.type(screen.getByRole("searchbox"), "foo");
  await user.click(screen.getByRole("button", { name: /Food/ }));
  await waitFor(() =>
    expect(body).toEqual({
      outcome: { kind: "category", category_id: "c-food" },
    }),
  );
  expect(sheet).not.toBeVisible();
});

test("shortlist options are one tap away on the row", async () => {
  let body: unknown;
  server.use(
    http.put("/api/v1/transactions/t2/triage", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ previous: [], rule: null, applied: 0 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(
    await screen.findByRole("button", { name: "🩺 Child health" }),
  );
  await waitFor(() =>
    expect(body).toEqual({
      outcome: { kind: "category", category_id: "c-child" },
    }),
  );
});

test("a pending row is plain text, not a button", async () => {
  renderExpenses("/expenses?month=2026-09&view=triage");
  await screen.findByRole("button", { name: /Corner Grocer/ });
  expect(screen.getByText("Café Central")).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /Café Central/ }),
  ).not.toBeInTheDocument();
});

test("filters sit behind a disclosure and the hint line is gone", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await screen.findByRole("button", { name: /Corner Grocer/ });
  expect(screen.queryByText(/assign & remember/)).not.toBeInTheDocument();
  expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Filters (0)" }));
  await user.type(screen.getByRole("searchbox"), "corner");
  expect(
    await screen.findByRole("button", { name: "Filters (1)" }),
  ).toBeInTheDocument();
});

test("select mode taps toggle rows and the bulk bar assigns them", async () => {
  let body: unknown;
  server.use(
    http.post("/api/v1/transactions/triage", async ({ request }) => {
      body = await request.json();
      return HttpResponse.json({ previous: [], rule: null, applied: 2 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(await screen.findByRole("button", { name: "Select" }));
  await user.click(screen.getByRole("checkbox", { name: /Corner Grocer/ }));
  await user.click(screen.getByRole("checkbox", { name: /Farmácia Silva/ }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  const dock = screen.getByTestId("bulk-dock");
  const list = screen.getAllByRole("list")[0]!;
  expect(
    list.compareDocumentPosition(dock) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(dock).toHaveClass("sticky", "bottom-0");
  expect(within(dock).getByRole("toolbar")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Exclude" }));
  await waitFor(() =>
    expect(body).toEqual({ ids: ["t1", "t2"], outcome: { kind: "excluded" } }),
  );
});

test("the remember switch opens the rule dialog after picking", async () => {
  server.use(
    http.put("/api/v1/transactions/t1/triage", () =>
      HttpResponse.json({ previous: [], rule: null, applied: 0 }),
    ),
    http.get("/api/v1/rules", () => HttpResponse.json([])),
    http.get("/api/v1/rules/preview", () =>
      HttpResponse.json({ matches: 0, sample: [], conflicts: [] }),
    ),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(await screen.findByRole("button", { name: /Corner Grocer/ }));
  await user.click(
    await screen.findByRole("switch", { name: "Remember for similar entries" }),
  );
  await user.click(screen.getByRole("button", { name: /Food/ }));
  expect(
    await screen.findByRole("dialog", {
      name: "Remember for similar entries",
    }),
  ).toBeInTheDocument();
});

test("the sheet keeps search and Remember fixed; only the options scroll", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await user.click(await screen.findByRole("button", { name: /Corner Grocer/ }));
  const sheet = await screen.findByRole("dialog", { name: "Corner Grocer" });
  expect(sheet).toHaveClass("open:flex", "open:flex-col");
  const search = within(sheet).getByRole("searchbox");
  const remember = within(sheet).getByRole("switch");
  const scroller = within(sheet)
    .getByRole("button", { name: /Food/ })
    .closest("ul")!;
  expect(scroller).toHaveClass("overflow-y-auto", "min-h-0", "flex-1");
  expect(scroller).not.toContainElement(search);
  expect(scroller).not.toContainElement(remember);
});

test("a sorted row's sheet can clear the outcome", async () => {
  let called = false;
  server.use(
    http.get("/api/v1/transactions", () =>
      HttpResponse.json(
        page([
          txn({
            id: "t9",
            description: "EDP",
            classification: "categorised",
            category_id: "c-food",
            triage_source: "manual",
          }),
        ]),
      ),
    ),
    http.delete("/api/v1/transactions/t9/triage", () => {
      called = true;
      return HttpResponse.json({ previous: [], rule: null, applied: 0 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=all");
  await user.click(await screen.findByRole("button", { name: /EDP/ }));
  await user.click(await screen.findByRole("button", { name: "Clear" }));
  await waitFor(() => expect(called).toBe(true));
});
