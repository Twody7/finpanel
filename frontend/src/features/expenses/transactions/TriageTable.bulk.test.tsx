import { screen, waitFor, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { counts, page, SYNCED_ACCOUNT, txn } from "../fixtures";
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
  await user.keyboard(" {ArrowDown} ");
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
  await user.keyboard("{Enter}food{Enter}");
  expect(await screen.findByText("Food assigned. 2 left.")).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(restored).toHaveLength(1));
  screen.getByRole("combobox", { name: /Category for One/ }).focus(); // the toast button took focus
  await user.keyboard("{Enter}food{Enter}");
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
  await user.keyboard("{Enter}food{Enter}");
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

const liveRegion = () =>
  screen.getAllByRole("status").find((el) => el.classList.contains("sr-only"));

test("the header box selects every row on the page, then clears them", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  await screen.findByRole("combobox", { name: /Category for One/ });
  const all = screen.getByRole("checkbox", { name: "Select all on this page" });
  await user.click(all);
  expect(screen.getByRole("toolbar")).toHaveTextContent("3 selected");
  expect(all).toBeChecked();
  // The bulk bar shows the count; assistive tech hears it too.
  expect(liveRegion()).toHaveTextContent("3 selected");
  await user.click(all);
  expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
  expect(liveRegion()).toHaveTextContent("Selection cleared");
});

test("part of the page selected: the header box is mixed, and a click selects the rest", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (await screen.findByRole("combobox", { name: /Category for One/ })).focus();
  await user.keyboard(" ");
  const all = screen.getByRole("checkbox", { name: "Select all on this page" });
  expect(all).toHaveAttribute("aria-checked", "mixed");
  expect((all as HTMLInputElement).indeterminate).toBe(true);
  await user.click(all);
  expect(screen.getByRole("toolbar")).toHaveTextContent("3 selected");
});

test("Esc that drops a selection says so", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (await screen.findByRole("combobox", { name: /Category for One/ })).focus();
  await user.keyboard(" {Escape}");
  expect(screen.queryByRole("toolbar")).not.toBeInTheDocument();
  expect(liveRegion()).toHaveTextContent("Selection cleared");
});

describe("row menu keyboard", () => {
  const sortedRows = [
    txn({
      id: "t1",
      description: "One",
      classification: "excluded",
      triage_source: "manual",
    }),
    txn({ id: "t2", description: "Two" }),
  ];
  beforeEach(() => {
    server.use(
      http.get("/api/v1/transactions", () =>
        HttpResponse.json(page(sortedRows)),
      ),
    );
  });
  const trigger = () =>
    screen.getByRole("button", { name: /More actions for One/ });

  test("Tab reaches the active row's trigger", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    (await screen.findByRole("combobox", { name: /Category for One/ })).focus();
    await user.tab();
    expect(trigger()).toHaveFocus();
  });

  test("the trigger opens the menu on its first item; arrows and Enter activate Clear", async () => {
    let cleared = false;
    server.use(
      http.delete("/api/v1/transactions/:id/triage", () => {
        cleared = true;
        return HttpResponse.json({
          previous: [snapshot("t1")],
          rule: null,
          applied: 0,
        });
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    (await screen.findByRole("combobox", { name: /Category for One/ })).focus();
    await user.tab();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("menuitem", {
        name: "Create rule",
      }),
    ).toHaveFocus();
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    await waitFor(() => expect(cleared).toBe(true));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  test("Esc closes the menu and returns focus to the trigger", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    (await screen.findByRole("combobox", { name: /Category for One/ })).focus();
    await user.tab();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });
});

test.each([
  { set: "one account", accounts: undefined, rem: 83 },
  {
    set: "two accounts",
    accounts: [
      { ...SYNCED_ACCOUNT, id: "a1" },
      { ...SYNCED_ACCOUNT, id: "a2", display_name: "Revolut" },
    ],
    rem: 95,
  },
])(
  "$set: selecting rows swaps the toolbar's row for the bulk bar; clearing brings the filters back with their values",
  async ({ accounts, rem }) => {
    const at = (cls: string) => `[@container(min-width:${rem}rem)]:${cls}`;
    const asked: URLSearchParams[] = [];
    server.use(
      http.get("/api/v1/transactions", ({ request }) => {
        asked.push(new URL(request.url).searchParams);
        return HttpResponse.json(page(rows));
      }),
    );
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage", {
      accounts,
    });
    const slot = await screen.findByTestId("table-toolbar");
    await user.type(
      within(slot).getByRole("searchbox", { name: "Search" }),
      "On",
    );
    await user.selectOptions(
      within(slot).getByRole("combobox", { name: "Category" }),
      "c-food",
    );
    if (accounts)
      await user.selectOptions(
        within(slot).getByRole("combobox", { name: "Account" }),
        "a2",
      );
    await waitFor(() =>
      expect(
        asked.some(
          (q) =>
            q.get("q") === "On" &&
            q.get("category_id") === "c-food" &&
            q.get("account_id") === (accounts ? "a2" : null),
        ),
      ).toBe(true),
    );
    const [left, , right] = Array.from(slot.children);
    expect(left).toHaveClass(at("flex"));

    (await screen.findByRole("combobox", { name: /Category for One/ })).focus();
    await user.keyboard(" ");
    expect(screen.getByTestId("table-toolbar")).toBe(slot);
    const bar = within(slot).getByRole("toolbar");
    expect(bar).toHaveTextContent("1 selected");
    // One row: the bar takes all of it, in the same 40px slot, Add transaction included.
    const cell = bar.parentElement!;
    expect(cell).toHaveClass(
      "col-span-full",
      "row-start-1",
      "min-h-10",
      "px-4",
    );
    expect(within(slot).queryByRole("group")).not.toBeInTheDocument();
    expect(
      within(slot).queryByRole("button", { name: "Add transaction" }),
    ).not.toBeInTheDocument();
    // The filters stay applied: out of the one row, still under the bar on two.
    for (const filters of [left, right]) {
      expect(filters).toHaveClass("contents", at("hidden"));
      expect(filters).not.toHaveClass(at("flex"));
    }
    // One line: the assign select is labelled for assistive tech only.
    expect(
      within(bar).getByRole("combobox", { name: "Assign" }),
    ).toBeInTheDocument();
    expect(slot.querySelector("label")).toBeNull();

    await user.click(
      within(bar).getByRole("button", { name: "Clear selection" }),
    );
    expect(within(slot).queryByRole("toolbar")).not.toBeInTheDocument();
    expect(
      within(slot).getByRole("group", { name: "Show" }),
    ).toBeInTheDocument();
    expect(
      await within(slot).findByRole("button", { name: "Add transaction" }),
    ).toBeInTheDocument();
    expect(left).toHaveClass(at("flex"));
    expect(right).toHaveClass(at("flex"));
    expect(within(slot).getByRole("searchbox", { name: "Search" })).toHaveValue(
      "On",
    );
    expect(
      within(slot).getByRole("combobox", { name: "Category" }),
    ).toHaveValue("c-food");
    if (accounts)
      expect(
        within(slot).getByRole("combobox", { name: "Account" }),
      ).toHaveValue("a2");
  },
);

describe("date order", () => {
  test("the Date header flips newest first to oldest first, in the URL and the request", async () => {
    const orders: (string | null)[] = [];
    server.use(
      http.get("/api/v1/transactions", ({ request }) => {
        orders.push(new URL(request.url).searchParams.get("order"));
        return HttpResponse.json(page(rows));
      }),
    );
    const { router, user } = renderExpenses(
      "/expenses?month=2026-09&view=triage",
    );
    await screen.findByRole("combobox", { name: /Category for One/ });
    const header = screen.getByRole("columnheader", { name: /Date/ });
    expect(header).toHaveAttribute("aria-sort", "descending");
    const button = within(header).getByRole("button", {
      name: "Date, newest first",
    });
    await user.click(button);
    await waitFor(() =>
      expect(router.state.location.search).toMatchObject({ order: "asc" }),
    );
    await waitFor(() => expect(orders.at(-1)).toBe("asc"));
    expect(header).toHaveAttribute("aria-sort", "ascending");
    expect(button).toHaveAccessibleName("Date, oldest first");
    // The click keeps focus on the header, and says what changed.
    expect(button).toHaveFocus();
    expect(liveRegion()).toHaveTextContent("Showing oldest first");
    await user.click(button);
    await waitFor(() =>
      expect(router.state.location.search).not.toHaveProperty("order"),
    );
    // Newest first again (that page may come from the cache, without a request).
    expect(header).toHaveAttribute("aria-sort", "descending");
  });

  test("keys on the header's controls stay theirs: Enter and Space never reach the rows", async () => {
    const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
    await screen.findByRole("combobox", { name: /Category for One/ });
    const all = screen.getByRole("checkbox", {
      name: "Select all on this page",
    });
    all.focus();
    await user.keyboard(" ");
    expect(screen.getByRole("toolbar")).toHaveTextContent("3 selected");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    screen.getByRole("button", { name: "Date, newest first" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Date, oldest first" }),
    ).toHaveFocus();
  });

  test("an oldest-first link opens oldest first", async () => {
    renderExpenses("/expenses?month=2026-09&view=triage&order=asc");
    await screen.findByRole("combobox", { name: /Category for One/ });
    expect(screen.getByRole("columnheader", { name: /Date/ })).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
  });
});

test("the bulk bar's Clear selection looks like a button, as every action there does", async () => {
  const { user } = renderExpenses("/expenses?month=2026-09&view=triage");
  (await screen.findByRole("combobox", { name: /Category for One/ })).focus();
  await user.keyboard(" ");
  const clear = screen.getByRole("button", { name: "Clear selection" });
  expect(clear).toHaveClass("border-border-strong");
  await user.click(clear);
  expect(screen.queryByText("1 selected")).not.toBeInTheDocument();
});
