import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { http, HttpResponse, problem, server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import type { Category } from "@/features/categories/useCategories";
import type { Tracker } from "../api";
import { tracker } from "../fixtures";
import { TrackersTab } from "./TrackersTab";

// Invented names and amounts only.

const cat = (o: Partial<Category> & Pick<Category, "id" | "name">) =>
  ({
    emoji: "🏷️",
    kind: "expense",
    is_utility: false,
    unit: null,
    sort_order: 0,
    archived_at: null,
    tracker_id: null,
    in_use: false,
    ...o,
  }) as Category;

const HOUSEHOLD: Category[] = [
  cat({ id: "c-home", name: "Home", emoji: "🏠" }),
  cat({ id: "c-crafts", name: "Crafts", emoji: "🎨" }),
  cat({ id: "c-power", name: "Power", emoji: "⚡", is_utility: true }),
  cat({ id: "c-gone", name: "Gone", archived_at: "2026-01-01T00:00:00Z" }),
  cat({ id: "c-freelance", name: "Freelance", emoji: "💼", kind: "income" }),
];

const account = (o: Record<string, unknown>) => ({
  id: "a-x",
  kind: "bank",
  connection_id: null,
  aspsp_name: null,
  connection_status: null,
  display_name: "Account",
  provider_name: null,
  product: null,
  iban_tail: null,
  currency: "EUR",
  manual_kind: null,
  in_expenses: true,
  tracker_id: null,
  owner_child_id: null,
  sync_interval_hours: 6,
  history_days: 90,
  last_synced_at: null,
  last_sync_status: null,
  last_sync_error: null,
  archived_at: null,
  transaction_count: 0,
  balance: null,
  ...o,
});

const POTTERY = account({
  id: "a-pottery",
  display_name: "Pottery account",
  iban_tail: "4821",
  transaction_count: 214,
});

type Setup = {
  trackers?: Tracker[];
  categories?: Category[];
  accounts?: unknown[];
};

/** Every write the tab sent, in order. */
let writes: { method: string; path: string; body: unknown }[];

function renderTab(url: string, s: Setup = {}) {
  writes = [];
  let trackers = s.trackers ?? [tracker({ account_ids: [], in_use: false })];
  const categories = s.categories ?? HOUSEHOLD;
  const record = async (request: Request) => {
    const u = new URL(request.url);
    const body = request.method === "GET" ? null : await request.text();
    writes.push({
      method: request.method,
      path: `${u.pathname.replace("/api/v1", "")}${u.search}`,
      body: body ? JSON.parse(body) : null,
    });
  };
  server.use(
    http.get("/api/v1/trackers", () => HttpResponse.json(trackers)),
    http.post("/api/v1/trackers", async ({ request }) => {
      await record(request);
      const made = tracker({
        ...(writes.at(-1)!.body as Partial<Tracker>),
        id: "tr-new",
        category_count: 0,
        account_ids: [],
        in_use: false,
      });
      trackers = [...trackers, made];
      return HttpResponse.json(made, { status: 201 });
    }),
    http.patch("/api/v1/trackers/:id", async ({ request, params }) => {
      await record(request);
      trackers = trackers.map((tr) =>
        tr.id === params.id
          ? { ...tr, ...(writes.at(-1)!.body as Partial<Tracker>) }
          : tr,
      );
      return HttpResponse.json(trackers.find((tr) => tr.id === params.id));
    }),
    http.delete("/api/v1/trackers/:id", async ({ request, params }) => {
      await record(request);
      trackers = trackers.filter((tr) => tr.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post("/api/v1/trackers/:id/archive", async ({ request, params }) => {
      await record(request);
      trackers = trackers.map((tr) =>
        tr.id === params.id
          ? { ...tr, archived_at: "2026-11-01T00:00:00Z" }
          : tr,
      );
      return HttpResponse.json(trackers.find((tr) => tr.id === params.id));
    }),
    http.get("/api/v1/categories", () => HttpResponse.json(categories)),
    http.get("/api/v1/accounts", () => HttpResponse.json(s.accounts ?? [])),
    http.get("/api/v1/trackers/:id/accounts/:account/preview", () =>
      HttpResponse.json({ to_clear: 38 }),
    ),
    http.post("/api/v1/trackers/:id/accounts", async ({ request }) => {
      await record(request);
      return HttpResponse.json(trackers[0]);
    }),
    http.delete(
      "/api/v1/trackers/:id/accounts/:account",
      async ({ request }) => {
        await record(request);
        return new HttpResponse(null, { status: 204 });
      },
    ),
    http.get("/api/v1/trackers/:id/bring-in/:category", () =>
      HttpResponse.json({ entries: 126, rules: 3 }),
    ),
    http.post("/api/v1/trackers/:id/bring-in", async ({ request }) => {
      await record(request);
      return HttpResponse.json(
        cat({ id: "c-new", name: "Crafts", emoji: "🎨", tracker_id: "x" }),
        { status: 201 },
      );
    }),
  );
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <Outlet />
      </TestProviders>
    ),
  });
  const route = createRoute({
    getParentRoute: () => rootRoute,
    path: "/admin/{-$tab}",
    validateSearch: (search: Record<string, unknown>) => ({
      tracker: typeof search.tracker === "string" ? search.tracker : undefined,
    }),
    component: () => <TrackersTab />,
  });
  const trackerPage = createRoute({
    getParentRoute: () => rootRoute,
    path: "/trackers/{-$tab}",
    component: () => <p>Tracker page</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([route, trackerPage]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  render(<RouterProvider router={router} />);
  return { router, user: userEvent.setup() };
}

const counting = () =>
  screen.getByRole("region", { name: "In household Expenses" });

test("creates a tracker, selects it and says so", async () => {
  const { router, user } = renderTab("/admin/trackers", { trackers: [] });
  expect(await screen.findByText("No trackers yet")).toBeInTheDocument();
  // One Add tracker while there are none: the empty state's.
  const add = screen.getAllByRole("button", { name: "Add tracker" });
  expect(add).toHaveLength(1);
  await user.click(add[0]!);

  const dialog = await screen.findByRole("dialog", { name: "Add a tracker" });
  await user.click(within(dialog).getByRole("button", { name: "Add tracker" }));
  expect(await within(dialog).findByText("Enter a name.")).toBeInTheDocument();
  expect(writes).toEqual([]);

  await user.type(within(dialog).getByLabelText("Name"), "Cabin build");
  const kinds = within(dialog).getByRole("radiogroup", {
    name: "Money it follows",
  });
  expect(within(kinds).getByRole("radio", { name: "Both" })).toBeChecked();
  await user.click(within(kinds).getByRole("radio", { name: "Money out" }));
  expect(
    within(dialog).getByText("Counts what it costs, like a build."),
  ).toBeInTheDocument();
  const follow = within(dialog).getByRole("radiogroup", {
    name: "Follow it by",
  });
  expect(
    within(follow).getByRole("radio", { name: "Over time" }),
  ).toBeChecked();
  expect(
    within(dialog).getByText(
      "Totals by year and a chart by month, like a side business.",
    ),
  ).toBeInTheDocument();
  await user.click(within(follow).getByRole("radio", { name: "Total so far" }));
  expect(
    within(dialog).getByText(
      "One running total and where it went, by category. Entries you add by hand can go without a date.",
    ),
  ).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Add tracker" }));

  await waitFor(() =>
    expect(writes).toEqual([
      {
        method: "POST",
        path: "/trackers",
        body: { name: "Cabin build", kind: "out", follow_by: "total" },
      },
    ]),
  );
  expect(await screen.findByText("Added Cabin build")).toBeInTheDocument();
  await waitFor(() =>
    expect(router.state.location.search).toEqual({ tracker: "tr-new" }),
  );
  expect(
    await screen.findByRole("heading", { name: "Cabin build" }),
  ).toBeInTheDocument();
  // Its next step is its first category.
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Add category" })).toHaveFocus(),
  );
});

test("a one-sided tracker's categories take its kind, never a utility", async () => {
  const { user } = renderTab("/admin/trackers", {
    trackers: [tracker({ kind: "in", account_ids: [], category_count: 0 })],
  });
  server.use(
    http.post("/api/v1/trackers/:id/categories", async ({ request }) => {
      const u = new URL(request.url);
      writes.push({
        method: "POST",
        path: u.pathname.replace("/api/v1", ""),
        body: await request.json(),
      });
      return HttpResponse.json(
        cat({ id: "c-sales", name: "Sales", kind: "income" }),
        { status: 201 },
      );
    }),
  );
  const card = await screen.findByRole("region", { name: "Categories" });
  expect(within(card).getByText("No categories yet")).toBeInTheDocument();
  expect(
    within(card).getByText(
      "Entries join Pottery stall when they're categorised into one of its categories.",
    ),
  ).toBeInTheDocument();
  await user.click(within(card).getByRole("button", { name: "Add category" }));
  await user.type(within(card).getByLabelText(/new category name/i), "Sales");
  await user.click(within(card).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        method: "POST",
        path: "/trackers/tr-pottery/categories",
        body: {
          name: "Sales",
          emoji: "🏷️",
          kind: "income",
          is_utility: false,
        },
      },
    ]),
  );
});

test("a duplicate name says which tracker has it", async () => {
  const { user } = renderTab("/admin/trackers", { trackers: [] });
  server.use(
    http.post("/api/v1/trackers", () =>
      problem(409, "conflict", "A tracker with that name already exists"),
    ),
  );
  await user.click(await screen.findByRole("button", { name: "Add tracker" }));
  const dialog = await screen.findByRole("dialog", { name: "Add a tracker" });
  await user.type(within(dialog).getByLabelText("Name"), "Cabin build");
  await user.click(within(dialog).getByRole("button", { name: "Add tracker" }));
  expect(
    await within(dialog).findByText(
      "There's already a tracker called “Cabin build”.",
    ),
  ).toBeInTheDocument();
});

test("?tracker= selects that tracker, and the list summarises each one", async () => {
  renderTab("/admin/trackers?tracker=tr-cabin", {
    trackers: [
      tracker({ category_count: 4, account_ids: ["a-pottery"] }),
      tracker({
        id: "tr-cabin",
        name: "Cabin build",
        kind: "out",
        sort_order: 1,
        category_count: 1,
        account_ids: [],
      }),
      tracker({
        id: "tr-old",
        name: "Old stall",
        archived_at: "2026-01-01T00:00:00Z",
      }),
    ],
  });
  expect(
    await screen.findByRole("heading", { level: 2, name: "Cabin build" }),
  ).toBeInTheDocument();
  const list = screen.getByRole("region", { name: "Trackers" });
  expect(
    within(list).getByText("Money in and out · 4 categories · 1 account"),
  ).toBeInTheDocument();
  // No own account: left out, not written.
  expect(within(list).getByText("Money out · 1 category")).toBeInTheDocument();
  expect(within(list).getByText("Archived (1)")).toBeInTheDocument();
  expect(
    within(list).getByRole("button", { name: "Reorder Cabin build" }),
  ).toBeInTheDocument();
});

test("the kind decides which sides Expenses can count, and changing it saves", async () => {
  const { user } = renderTab("/admin/trackers?tracker=tr-pottery", {
    trackers: [
      tracker({
        account_ids: [],
        in_use: false,
        spending_counted_in: "c-home",
      }),
    ],
  });
  expect(
    await screen.findByRole("switch", {
      name: "Count its income in household Expenses",
    }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("switch", {
      name: "Count its spending in household Expenses",
    }),
  ).toBeChecked();

  const kind = screen.getByRole("radiogroup", { name: "Money it follows" });
  await user.click(within(kind).getByRole("radio", { name: "Money in" }));
  // Dropping a side switches it off in the same save.
  await waitFor(() =>
    expect(writes).toEqual([
      {
        method: "PATCH",
        path: "/trackers/tr-pottery",
        body: { kind: "in", spending_counted_in: null },
      },
    ]),
  );
  await waitFor(() =>
    expect(
      within(counting()).queryByRole("switch", {
        name: "Count its spending in household Expenses",
      }),
    ).not.toBeInTheDocument(),
  );
  expect(
    within(counting()).getByRole("switch", {
      name: "Count its income in household Expenses",
    }),
  ).toBeInTheDocument();
});

test("a kind that would drop a side with categories is held, and says why", async () => {
  renderTab("/admin/trackers", {
    trackers: [tracker({ account_ids: [] })],
    categories: [
      ...HOUSEHOLD,
      cat({
        id: "c-sales",
        name: "Sales",
        kind: "income",
        tracker_id: "tr-pottery",
      }),
    ],
  });
  const kind = await screen.findByRole("radiogroup", {
    name: "Money it follows",
  });
  expect(
    within(kind).getByRole("radio", { name: "Money out" }),
  ).toHaveAttribute("aria-disabled", "true");
  expect(
    within(kind).getByRole("radio", { name: "Money in" }),
  ).not.toHaveAttribute("aria-disabled");
  expect(
    screen.getByText(
      /Money out only: it still has income categories, archived ones included\./,
    ),
  ).toBeInTheDocument();
});

test("an archived category holds the kind too, as the server does", async () => {
  const { user } = renderTab("/admin/trackers", {
    trackers: [tracker({ account_ids: [] })],
    categories: [
      ...HOUSEHOLD,
      cat({
        id: "c-clay",
        name: "Clay",
        kind: "expense",
        tracker_id: "tr-pottery",
        archived_at: "2026-02-01T00:00:00Z",
      }),
    ],
  });
  const kind = await screen.findByRole("radiogroup", {
    name: "Money it follows",
  });
  const moneyIn = within(kind).getByRole("radio", { name: "Money in" });
  expect(moneyIn).toHaveAttribute("aria-disabled", "true");
  expect(
    screen.getByText(
      /Money in only: it still has expense categories, archived ones included\./,
    ),
  ).toBeInTheDocument();
  await user.click(moneyIn);
  expect(writes).toEqual([]);
});

test("a refused archive says why and keeps the tracker selected", async () => {
  const { router, user } = renderTab("/admin/trackers?tracker=tr-pottery", {
    trackers: [
      tracker({ account_ids: [] }),
      tracker({ id: "tr-cabin", name: "Cabin build", sort_order: 1 }),
    ],
  });
  server.use(
    http.post("/api/v1/trackers/:id/archive", () =>
      problem(409, "conflict", "That tracker is busy"),
    ),
  );
  const details = await screen.findByRole("region", { name: "Pottery stall" });
  await user.click(within(details).getByRole("button", { name: "Archive" }));
  expect(
    await within(details).findByText("That tracker is busy"),
  ).toBeInTheDocument();
  expect(router.state.location.search).toEqual({ tracker: "tr-pottery" });
  expect(
    screen.getByRole("region", { name: "Pottery stall" }),
  ).toBeInTheDocument();
});

test("a refused reorder says why in the list", async () => {
  const { user } = renderTab("/admin/trackers", {
    trackers: [
      tracker({ account_ids: [] }),
      tracker({ id: "tr-cabin", name: "Cabin build", sort_order: 1 }),
    ],
  });
  server.use(
    http.put("/api/v1/trackers/order", () =>
      problem(409, "conflict", "The list changed"),
    ),
  );
  const handle = await screen.findByRole("button", {
    name: "Reorder Cabin build",
  });
  handle.focus();
  await user.keyboard("[Space]");
  await user.keyboard("[ArrowUp]");
  await user.keyboard("[Space]");
  const list = screen.getByRole("region", { name: "Trackers" });
  expect(await within(list).findByText("The list changed")).toBeInTheDocument();
});

test("switching a side on asks for the category it counts under before saving", async () => {
  const { user } = renderTab("/admin/trackers", {
    trackers: [tracker({ kind: "out", account_ids: [] })],
  });
  const sw = await screen.findByRole("switch", {
    name: "Count its spending in household Expenses",
  });
  expect(
    within(counting()).queryByRole("switch", {
      name: "Count its income in household Expenses",
    }),
  ).not.toBeInTheDocument();
  await user.click(sw);
  const under = within(counting()).getByLabelText("Under");
  expect(under).toHaveFocus();
  expect(writes).toEqual([]);
  // Household expense categories only: no utility, archived, income or tracker category.
  expect(
    within(under)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["Choose…", "🏠 Home", "🎨 Crafts"]);

  await user.tab();
  expect(
    await within(counting()).findByText(
      "Choose a category, or switch this off.",
    ),
  ).toBeInTheDocument();
  expect(writes).toEqual([]);

  await user.selectOptions(under, "c-crafts");
  await waitFor(() =>
    expect(writes).toEqual([
      {
        method: "PATCH",
        path: "/trackers/tr-pottery",
        body: { spending_counted_in: "c-crafts" },
      },
    ]),
  );
  expect(await within(counting()).findByText("Saved")).toBeInTheDocument();

  await user.click(sw);
  await waitFor(() =>
    expect(writes.at(-1)).toEqual({
      method: "PATCH",
      path: "/trackers/tr-pottery",
      body: { spending_counted_in: null },
    }),
  );
});

test("adding an account shows what it changes before it is added", async () => {
  const { user } = renderTab("/admin/trackers", {
    trackers: [tracker({ account_ids: [] })],
    accounts: [
      POTTERY,
      account({
        id: "a-broker",
        kind: "manual",
        manual_kind: "broker_cash",
        display_name: "Broker cash",
      }),
      account({
        id: "a-kid",
        display_name: "Kid savings",
        owner_child_id: "k1",
      }),
      account({
        id: "a-cabin",
        display_name: "Cabin fund",
        tracker_id: "tr-cabin",
      }),
      account({ id: "a-kraken", kind: "exchange", display_name: "Kraken" }),
    ],
  });
  const own = await screen.findByRole("region", { name: "Own accounts" });
  expect(
    within(own).getByText(
      "None. Its entries come from categorising them anywhere.",
    ),
  ).toBeInTheDocument();
  const pick = within(own).getByLabelText("Add an account");
  expect(
    within(pick)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["Choose…", "Pottery account"]);
  const add = within(own).getByRole("button", { name: "Add" });
  expect(add).toBeDisabled();
  await user.selectOptions(pick, "a-pottery");
  await user.click(add);

  const dialog = await screen.findByRole("dialog", {
    name: "Add Pottery account to Pottery stall?",
  });
  expect(
    within(dialog).getByText("Its 214 entries become Pottery stall's."),
  ).toBeInTheDocument();
  expect(within(dialog).getByText(/^38 entries .* lose/)).toBeInTheDocument();
  expect(
    within(dialog).getByText("It stops showing in Expenses."),
  ).toBeInTheDocument();
  expect(writes).toEqual([]);
  await user.click(within(dialog).getByRole("button", { name: "Add account" }));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        method: "POST",
        path: "/trackers/tr-pottery/accounts",
        body: { account_id: "a-pottery" },
      },
    ]),
  );
  expect(
    await screen.findByText("Pottery account added to Pottery stall"),
  ).toBeInTheDocument();
});

test("removing an account asks whether to show it in Expenses again", async () => {
  const { user } = renderTab("/admin/trackers", {
    trackers: [tracker({ account_ids: ["a-pottery"] })],
    accounts: [{ ...POTTERY, tracker_id: "tr-pottery", in_expenses: false }],
  });
  await user.click(
    await screen.findByRole("button", {
      name: "Remove Pottery account from Pottery stall",
    }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Remove Pottery account from Pottery stall?",
  });
  const again = within(dialog).getByRole("checkbox", {
    name: "Show it in Expenses again",
  });
  expect(again).toBeChecked();
  await user.click(again);
  await user.click(within(dialog).getByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        method: "DELETE",
        path: "/trackers/tr-pottery/accounts/a-pottery?show_in_expenses=false",
        body: null,
      },
    ]),
  );
});

test("a refused removal keeps the dialog open with the message and a link to the tracker", async () => {
  const { user, router } = renderTab("/admin/trackers", {
    trackers: [tracker({ account_ids: ["a-pottery"] })],
    accounts: [{ ...POTTERY, tracker_id: "tr-pottery", in_expenses: false }],
  });
  server.use(
    http.delete("/api/v1/trackers/:id/accounts/:account", () =>
      problem(
        409,
        "conflict",
        "Pottery account holds 4 entries without a date that are in none of Pottery stall's categories.",
      ),
    ),
  );
  await user.click(
    await screen.findByRole("button", {
      name: "Remove Pottery account from Pottery stall",
    }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Remove Pottery account from Pottery stall?",
  });
  await user.click(within(dialog).getByRole("button", { name: "Remove" }));
  expect(
    await within(dialog).findByText(/holds 4 entries without a date/),
  ).toBeInTheDocument();
  await user.click(
    within(dialog).getByRole("link", { name: "Open Pottery stall" }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/trackers/tr-pottery"),
  );
});

test("bringing in a household category shows what moves and sends the choice", async () => {
  const { user } = renderTab("/admin/trackers", {
    trackers: [
      tracker({ account_ids: [] }),
      tracker({
        id: "tr-cabin",
        name: "Cabin build",
        kind: "out",
        sort_order: 1,
        spending_counted_in: "c-home",
      }),
    ],
  });
  await user.click(
    await screen.findByRole("button", { name: "Bring in from household" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Bring in a household category",
  });
  const pick = within(dialog).getByLabelText("Household category");
  const options = within(pick).getAllByRole("option") as HTMLOptionElement[];
  expect(options.map((o) => [o.textContent, o.disabled])).toEqual([
    ["Choose…", false],
    ["🏠 Home · counted in Cabin build", true],
    ["🎨 Crafts", false],
    ["⚡ Power · utility", true],
    ["💼 Freelance", false],
  ]);
  const submit = within(dialog).getByRole("button", { name: "Bring in" });
  expect(submit).toBeDisabled();
  await user.selectOptions(pick, "c-crafts");
  expect(
    await within(dialog).findByText(
      "Moves 126 entries and 3 rules to Pottery stall.",
    ),
  ).toBeInTheDocument();
  const keep = within(dialog).getByRole("checkbox", {
    name: "Keep counting it in Expenses",
  });
  expect(keep).toBeChecked();
  await user.click(keep);
  expect(
    within(dialog).getByText(
      "Its entries leave Expenses' totals. 🎨 Crafts stays, empty, for you to archive.",
    ),
  ).toBeInTheDocument();
  await user.click(submit);
  await waitFor(() =>
    expect(writes).toEqual([
      {
        method: "POST",
        path: "/trackers/tr-pottery/bring-in",
        body: { category_id: "c-crafts", keep_counting: false },
      },
    ]),
  );
  expect(
    await screen.findByText("Brought in 🎨 Crafts: 126 entries, 3 rules"),
  ).toBeInTheDocument();
});

describe("Keep counting it in Expenses says what will count", () => {
  async function openOn(s: Setup, category: string) {
    const { user } = renderTab("/admin/trackers", s);
    await user.click(
      await screen.findByRole("button", { name: "Bring in from household" }),
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Bring in a household category",
    });
    await user.selectOptions(
      within(dialog).getByLabelText("Household category"),
      category,
    );
    await within(dialog).findByText(/^Moves 126 entries/);
    return within(dialog).getByRole("checkbox", {
      name: "Keep counting it in Expenses",
    });
  }

  test("with nothing else on that side, Expenses' figures don't change", async () => {
    const keep = await openOn(
      { trackers: [tracker({ account_ids: [] })] },
      "c-crafts",
    );
    expect(keep).toHaveAccessibleDescription(
      "This tracker's spending will count under 🎨 Crafts in Expenses. It has no other spending yet, so Expenses' figures don't change.",
    );
  });

  test("with another category of that side in use, all its spending counts there, no promise", async () => {
    const keep = await openOn(
      {
        trackers: [tracker({ account_ids: [] })],
        categories: [
          ...HOUSEHOLD,
          cat({
            id: "c-clay",
            name: "Clay",
            tracker_id: "tr-pottery",
            in_use: true,
          }),
        ],
      },
      "c-crafts",
    );
    expect(keep).toHaveAccessibleDescription(
      "All of this tracker's spending will count under 🎨 Crafts in Expenses, not just these entries.",
    );
  });

  test("a category of the other side in use changes nothing on this one", async () => {
    const keep = await openOn(
      {
        trackers: [tracker({ account_ids: [] })],
        categories: [
          ...HOUSEHOLD,
          cat({
            id: "c-sales",
            name: "Sales",
            kind: "income",
            tracker_id: "tr-pottery",
            in_use: true,
          }),
        ],
      },
      "c-crafts",
    );
    expect(keep).toHaveAccessibleDescription(/no other spending yet/);
  });

  test("with an own account, whose entries count too, all its income counts there", async () => {
    const keep = await openOn(
      { trackers: [tracker({ account_ids: ["a-pottery"] })] },
      "c-freelance",
    );
    expect(keep).toHaveAccessibleDescription(
      "All of this tracker's income will count under 💼 Freelance in Expenses, not just these entries.",
    );
  });
});

test("Delete is offered only while nothing uses the tracker", async () => {
  const { user } = renderTab("/admin/trackers", {
    trackers: [
      tracker({ in_use: true, account_ids: [] }),
      tracker({
        id: "tr-cabin",
        name: "Cabin build",
        sort_order: 1,
        in_use: false,
        account_ids: [],
      }),
    ],
  });
  const details = await screen.findByRole("region", { name: "Pottery stall" });
  expect(
    within(details).queryByRole("button", { name: /delete/i }),
  ).not.toBeInTheDocument();
  expect(
    within(details).getByText("In use, so it can be archived, not deleted."),
  ).toBeInTheDocument();
  expect(
    within(details).getByRole("button", { name: "Archive" }),
  ).toBeInTheDocument();

  await user.click(screen.getByRole("link", { name: /Cabin build/ }));
  const cabin = await screen.findByRole("region", { name: "Cabin build" });
  await user.click(within(cabin).getByRole("button", { name: "Delete" }));
  const confirm = await screen.findByRole("dialog", {
    name: "Delete Cabin build?",
  });
  await user.click(within(confirm).getByRole("button", { name: "Delete" }));
  await waitFor(() =>
    expect(writes).toEqual([
      {
        method: "DELETE",
        path: "/trackers/tr-cabin?show_in_expenses=true",
        body: null,
      },
    ]),
  );
});

describe("on a narrow page", () => {
  beforeEach(() => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (q: string) =>
        ({
          matches: false,
          media: q,
          addEventListener() {},
          removeEventListener() {},
        }) as never,
    );
  });
  afterEach(() => vi.restoreAllMocks());

  test("the list stands alone until a tracker is picked, and All trackers goes back", async () => {
    const { router, user } = renderTab("/admin/trackers", {
      trackers: [
        tracker({ account_ids: [] }),
        tracker({ id: "tr-cabin", name: "Cabin build", sort_order: 1 }),
      ],
    });
    const list = await screen.findByRole("region", { name: "Trackers" });
    expect(
      screen.queryByRole("region", { name: "Pottery stall" }),
    ).not.toBeInTheDocument();
    // No row is marked current while no editor stands beside the list.
    expect(
      within(list).getByRole("link", { name: /Cabin build/ }),
    ).not.toHaveAttribute("aria-current");

    await user.click(within(list).getByRole("link", { name: /Cabin build/ }));
    expect(
      await screen.findByRole("region", { name: "Cabin build" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Trackers" }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All trackers" }));
    expect(
      await screen.findByRole("region", { name: "Trackers" }),
    ).toBeInTheDocument();
    expect(router.state.location.search).toEqual({});
  });
});

describe("Follow it by", () => {
  test("is sent as time by default", async () => {
    const { user } = renderTab("/admin/trackers", { trackers: [] });
    await user.click(
      (await screen.findAllByRole("button", { name: "Add tracker" }))[0]!,
    );
    const dialog = await screen.findByRole("dialog", { name: "Add a tracker" });
    await user.type(within(dialog).getByLabelText("Name"), "Cabin build");
    await user.click(
      within(dialog).getByRole("button", { name: "Add tracker" }),
    );
    await waitFor(() =>
      expect(writes[0]!.body).toEqual({
        name: "Cabin build",
        kind: "both",
        follow_by: "time",
      }),
    );
  });

  test("Details saves on change and says so", async () => {
    const { user } = renderTab("/admin/trackers?tracker=tr-pottery", {
      trackers: [tracker({ account_ids: [], in_use: false })],
    });
    const group = await screen.findByRole("radiogroup", {
      name: "Follow it by",
    });
    expect(
      within(group).getByRole("radio", { name: "Over time" }),
    ).toBeChecked();
    await user.click(
      within(group).getByRole("radio", { name: "Total so far" }),
    );
    await waitFor(() =>
      expect(writes).toEqual([
        {
          method: "PATCH",
          path: "/trackers/tr-pottery",
          body: { follow_by: "total" },
        },
      ]),
    );
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(
          screen.getByRole("radiogroup", { name: "Follow it by" }),
        ).getByRole("radio", { name: "Total so far" }),
      ).toBeChecked(),
    );
  });

  test("a failed save puts the old value back with an alert", async () => {
    const { user } = renderTab("/admin/trackers?tracker=tr-pottery", {
      trackers: [tracker({ account_ids: [], in_use: false })],
    });
    const group = await screen.findByRole("radiogroup", {
      name: "Follow it by",
    });
    server.use(
      http.patch("/api/v1/trackers/:id", () =>
        problem(409, "conflict", "That tracker is busy"),
      ),
    );
    await user.click(
      within(group).getByRole("radio", { name: "Total so far" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "That tracker is busy",
    );
    expect(
      within(group).getByRole("radio", { name: "Over time" }),
    ).toBeChecked();
  });

  test("Over time says where entries without a date stay", async () => {
    const { user } = renderTab("/admin/trackers?tracker=tr-pottery", {
      trackers: [
        tracker({
          account_ids: [],
          in_use: false,
          follow_by: "total",
          undated: 4,
        }),
      ],
    });
    const group = await screen.findByRole("radiogroup", {
      name: "Follow it by",
    });
    expect(screen.queryByText(/without a date/)).not.toHaveTextContent(
      "stay in All time",
    );
    await user.click(within(group).getByRole("radio", { name: "Over time" }));
    expect(
      await screen.findByText(
        /Its 4 entries without a date stay in All time, under No date\./,
      ),
    ).toBeInTheDocument();
  });

  test("an archived tracker lists it, and a list row names Total so far only", async () => {
    renderTab("/admin/trackers?tracker=tr-old", {
      trackers: [
        tracker({
          id: "tr-cabin",
          name: "Cabin build",
          kind: "out",
          follow_by: "total",
          category_count: 1,
          account_ids: [],
        }),
        tracker({
          id: "tr-old",
          name: "Old stall",
          sort_order: 1,
          archived_at: "2026-01-01T00:00:00Z",
          follow_by: "total",
        }),
        tracker({
          id: "tr-pottery",
          sort_order: 2,
          kind: "out",
          category_count: 2,
          account_ids: [],
        }),
      ],
    });
    const details = await screen.findByRole("region", { name: "Old stall" });
    expect(within(details).getByText("Follow it by")).toBeInTheDocument();
    expect(within(details).getByText("Total so far")).toBeInTheDocument();
    const list = screen.getByRole("region", { name: "Trackers" });
    expect(
      within(list).getByText("Money out · total so far · 1 category"),
    ).toBeInTheDocument();
    expect(
      within(list).getByText("Money out · 2 categories"),
    ).toBeInTheDocument();
  });
});
