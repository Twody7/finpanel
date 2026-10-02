import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts, page, txn } from "../fixtures";
import { renderExpenses } from "../testing";

const rows = [
  txn({ id: "t1", description: "One" }),
  txn({ id: "t2", description: "Two" }),
  txn({ id: "t3", description: "Three" }),
];
const snapshot = (id: string) => ({
  id,
  classification: null,
  category_id: null,
  triage_source: null,
  rule_id: null,
  suggested_rule_id: null,
  transfer_peer_id: null,
});

beforeEach(() => {
  server.use(
    http.get("/api/v1/transactions", () => HttpResponse.json(page(rows))),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(
        counts({ triage: 3, all: 3, latest_unsorted_month: "2026-09" }),
      ),
    ),
  );
});

test("selecting rows shows the bulk bar and assigns them together", async () => {
  let body: { ids: string[] } | undefined;
  server.use(
    http.post("/api/v1/transactions/triage", async ({ request }) => {
      body = (await request.json()) as { ids: string[] };
      return HttpResponse.json({
        previous: body.ids.map(snapshot),
        rule: null,
        applied: 0,
      });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (await screen.findByRole("combobox", { name: /Category for One/ })).focus();
  await user.keyboard(" {Shift>}{ArrowDown}{/Shift}");
  expect(screen.getByText("2 selected")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Exclude" }));
  await waitFor(() => expect(body?.ids).toEqual(["t1", "t2"]));
});

test("undo restores the previous state, from the toast and from the keyboard", async () => {
  const restored: unknown[] = [];
  server.use(
    http.put("/api/v1/transactions/:id/triage", ({ params }) =>
      HttpResponse.json({
        previous: [snapshot(String(params.id))],
        rule: null,
        applied: 0,
      }),
    ),
    http.post("/api/v1/transactions/triage/restore", async ({ request }) => {
      restored.push(await request.json());
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (await screen.findByRole("combobox", { name: /Category for One/ })).focus();
  await user.keyboard("food{Enter}");
  expect(await screen.findByText("Food assigned. 2 left.")).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(restored).toHaveLength(1));
  screen.getByRole("combobox", { name: /Category for One/ }).focus(); // the toast button took focus
  await user.keyboard("food{Enter}");
  await user.keyboard("{Meta>}z{/Meta}");
  await waitFor(() => expect(restored).toHaveLength(2));
});

test("a failed undo shows an error and keeps the entry for another try", async () => {
  let fail = true;
  const restored: unknown[] = [];
  server.use(
    http.put("/api/v1/transactions/:id/triage", ({ params }) =>
      HttpResponse.json({
        previous: [snapshot(String(params.id))],
        rule: null,
        applied: 0,
      }),
    ),
    http.post("/api/v1/transactions/triage/restore", async ({ request }) => {
      if (fail)
        return HttpResponse.json(
          { error: { code: "not_found", message: "gone" } },
          { status: 404 },
        );
      restored.push(await request.json());
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (await screen.findByRole("combobox", { name: /Category for One/ })).focus();
  await user.keyboard("food{Enter}");
  await user.keyboard("{Meta>}z{/Meta}");
  await waitFor(() =>
    expect(document.querySelector("[aria-live=assertive]")).toHaveTextContent(
      /\S/,
    ),
  );
  fail = false;
  screen.getByRole("combobox", { name: /Category for One/ }).focus();
  await user.keyboard("{Meta>}z{/Meta}");
  await waitFor(() => expect(restored).toHaveLength(1));
});

test("? opens the list of every shortcut", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (await screen.findByRole("combobox", { name: /Category for One/ })).focus();
  await user.keyboard("?");
  expect(
    await screen.findByRole("dialog", { name: "Keyboard shortcuts" }),
  ).toBeInTheDocument();
});
