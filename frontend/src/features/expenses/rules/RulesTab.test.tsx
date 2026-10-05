import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts } from "../fixtures";
import { renderExpenses } from "../testing";

const rule = (o: Record<string, unknown> = {}) => ({
  id: "r1",
  pattern: "corner grocer",
  action: "categorise",
  category_ids: ["c-food"],
  month_shift: { months_earlier: 0, next_month_from_day: null },
  is_recurring: false,
  enabled: true,
  paused: false,
  matched_this_year: 23,
  last_match: "2026-09-27",
  created_at: "2026-01-01T00:00:00Z",
  ...o,
});

test("lists rules with outcome, usage and state; disabling never re-applies", async () => {
  let patch: unknown;
  server.use(
    http.get("/api/v1/rules", () =>
      HttpResponse.json([
        rule(),
        rule({
          id: "r2",
          pattern: "edp",
          action: "categorise",
          category_ids: ["c-old"],
          paused: true,
          is_recurring: true,
        }),
      ]),
    ),
    http.patch("/api/v1/rules/r1", async ({ request }) => {
      patch = await request.json();
      return HttpResponse.json({ rule: rule({ enabled: false }), applied: 0 });
    }),
  );
  const { user } = renderExpenses("/expenses/rules?month=2026-09");
  const table = await screen.findByRole("table", { name: "Rules" });
  await screen.findAllByText("🍽️ Food");
  const rows = within(table).getAllByRole("row");
  const edp = rows[1]!;
  const corner = rows[2]!;
  expect(within(corner).getByText("🍽️ Food")).toBeInTheDocument();
  expect(within(corner).getByRole("link", { name: "23" })).toHaveAttribute(
    "href",
    expect.stringContaining("rule=r1"),
  );
  expect(
    within(edp).getByText("Paused: category archived"),
  ).toBeInTheDocument();
  expect(within(edp).getByText("Recurring")).toBeInTheDocument();
  await user.click(within(corner).getByRole("switch"));
  await waitFor(() => expect(patch).toEqual({ enabled: false, apply: false }));
});

test("deleting asks first and explains what happens to sorted entries", async () => {
  let deleted = false;
  server.use(
    http.get("/api/v1/rules", () => HttpResponse.json([rule()])),
    http.delete("/api/v1/rules/r1", () => {
      deleted = true;
      return new HttpResponse(null, { status: 204 });
    }),
  );
  const { user } = renderExpenses("/expenses/rules?month=2026-09");
  await user.click(
    await screen.findByRole("button", { name: "More actions for corner grocer" }),
  );
  await user.click(screen.getByRole("menuitem", { name: "Delete" }));
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent(
    "Entries this rule categorised keep their category.",
  );
  await user.click(within(dialog).getByRole("button", { name: "Delete rule" }));
  await waitFor(() => expect(deleted).toBe(true));
});

test("no rules yet explains how to make one", async () => {
  renderExpenses("/expenses/rules?month=2026-09");
  expect(
    await screen.findByRole("heading", { name: "No rules yet" }),
  ).toBeInTheDocument();
});

test("enabling a rule applies it; search filters by pattern; the filter chip clears", async () => {
  let patch: unknown;
  server.use(
    http.get("/api/v1/rules", () =>
      HttpResponse.json([
        rule({ enabled: false }),
        rule({ id: "r2", pattern: "edp" }),
      ]),
    ),
    http.patch("/api/v1/rules/r1", async ({ request }) => {
      patch = await request.json();
      return HttpResponse.json({ rule: rule(), applied: 2 });
    }),
  );
  const { user } = renderExpenses("/expenses/rules?month=2026-09");
  const table = await screen.findByRole("table", { name: "Rules" });
  await user.click((await within(table).findAllByRole("switch"))[1]!);
  await waitFor(() => expect(patch).toEqual({ enabled: true, apply: true }));
  await user.type(
    screen.getByRole("searchbox", { name: "Search rules" }),
    "edp",
  );
  expect(within(table).queryByText("corner grocer")).not.toBeInTheDocument();
  expect(within(table).getByText("edp")).toBeInTheDocument();
});

test("a rule filter in the URL shows a removable chip on the entries", async () => {
  server.use(
    http.get("/api/v1/rules", () => HttpResponse.json([rule()])),
    http.get("/api/v1/transactions/counts", () =>
      HttpResponse.json(counts({ all: 1, rule: 1 })),
    ),
  );
  const { user, router } = renderExpenses(
    "/expenses?month=2026-09&view=all&rule=r1",
  );
  expect(await screen.findByText("Rule: “corner grocer”")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Show all entries" }));
  await waitFor(() =>
    expect(router.state.location.search).not.toHaveProperty("rule"),
  );
});

test("the Counts in column shows the month shift of each rule", async () => {
  server.use(
    http.get("/api/v1/rules", () =>
      HttpResponse.json([
        rule({
          id: "a",
          pattern: "aaa",
          month_shift: { months_earlier: 2, next_month_from_day: null },
        }),
        rule({
          id: "b",
          pattern: "bbb",
          month_shift: { months_earlier: 1, next_month_from_day: null },
        }),
        rule({
          id: "c",
          pattern: "ccc",
          month_shift: { months_earlier: 0, next_month_from_day: 25 },
        }),
        rule({ id: "d", pattern: "ddd" }),
        rule({
          id: "e",
          pattern: "eee",
          enabled: false,
          month_shift: { months_earlier: 3, next_month_from_day: null },
        }),
      ]),
    ),
  );
  renderExpenses("/expenses/rules?month=2026-09");
  const table = await screen.findByRole("table", { name: "Rules" });
  expect(
    within(table).getByRole("columnheader", { name: "Counts in" }),
  ).toBeInTheDocument();
  await within(table).findByText("aaa");
  const rowOf = (p: string) =>
    within(table)
      .getAllByRole("row")
      .find((r) => within(r).queryByText(p))!;
  expect(
    within(rowOf("aaa")).getByText("2 months earlier"),
  ).toBeInTheDocument();
  expect(within(rowOf("bbb")).getByText("1 month earlier")).toBeInTheDocument();
  expect(
    within(rowOf("ccc")).getByText("Next month from day 25"),
  ).toBeInTheDocument();
  expect(within(rowOf("ddd")).queryByText(/earlier|Next month/)).toBeNull();
  const badge = within(rowOf("eee")).getByText("3 months earlier");
  expect(badge.parentElement).toHaveClass("text-text-muted");
});
