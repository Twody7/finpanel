import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  type RouterHistory,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import type { Overview } from "@/features/investments/api";
import {
  accountFixture,
  coinLine,
  lineFixture,
  overviewFixture,
} from "@/features/investments/fixtures";
import type { Child } from "./api";
import { ChildrenPage } from "./ChildrenPage";

// Invented names and figures only.
const teo: Child = { id: "c-1", name: "Teo", holdings: 1, accounts: 1 };
const maria: Child = { id: "c-2", name: "Maria", holdings: 1, accounts: 0 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 24, 10, 0) });
});
afterEach(() => vi.useRealTimers());

const teoOverview = overviewFixture({
  worth: "1200.00",
  split: [{ kind: "etf", value: "1200.00", pct: "100.00" }],
  groups: [{ kind: "etf", value: "1200.00", lines: [lineFixture()] }],
  accounts: [{ account_id: "a-broker", value: "1200.00" }],
  owned_accounts: [
    {
      account_id: "a-junior",
      display_name: "Junior savings",
      cash: { amount: "2000.00", currency: "EUR" },
      holdings_value: "0.00",
    },
  ],
});
const mariaOverview = overviewFixture({
  worth: "500.00",
  split: [{ kind: "crypto", value: "500.00", pct: "100.00" }],
  groups: [{ kind: "crypto", value: "500.00", lines: [coinLine()] }],
  owned_accounts: [],
});

/** The server: children's savings on (or off), these children, and each one's overview. */
function serve(opts: {
  enabled?: boolean;
  children?: Child[];
  overviews?: Record<string, Overview>;
}) {
  const asked: string[] = [];
  const enabled = opts.enabled ?? true;
  server.use(
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json([
        {
          key: "navigation.enabled_pages",
          type: "json",
          is_secret: false,
          group: "general",
          label_key: "settings.navigation.pages",
          is_set: true,
          hint: null,
          value: enabled
            ? ["home", "expenses", "plan", "investments", "children"]
            : ["home", "expenses", "plan", "investments"],
        },
      ]),
    ),
    http.get("/api/v1/household/children", () =>
      HttpResponse.json({ enabled, children: opts.children ?? [] }),
    ),
    http.get("/api/v1/investments/overview", ({ request }) => {
      const owner = new URL(request.url).searchParams.get("owner") ?? "";
      asked.push(owner);
      return HttpResponse.json(
        opts.overviews?.[owner] ?? overviewFixture({ groups: [], split: [] }),
      );
    }),
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([
        accountFixture(),
        accountFixture({
          id: "a-junior",
          display_name: "Junior savings",
          kind: "manual",
          manual_kind: "cash",
          owner_child_id: "c-1",
        }),
      ]),
    ),
  );
  return asked;
}

function showAt(path: string, opts: Parameters<typeof serve>[0]) {
  const asked = serve(opts);
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <ChildrenPageRoute />
      </TestProviders>
    ),
  });
  const children = createRoute({
    getParentRoute: () => rootRoute,
    path: "/children/{-$tab}",
  });
  const admin = createRoute({
    getParentRoute: () => rootRoute,
    path: "/admin/{-$tab}",
  });
  const history: RouterHistory = createMemoryHistory({
    initialEntries: [path],
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([children, admin]),
    history,
  });
  render(<RouterProvider router={router} />);
  return { asked, history, user: userEvent.setup() };
}

/** The page under the root route, so it reads the URL's tab like it does in the app. */
function ChildrenPageRoute() {
  return <ChildrenPage />;
}

test("switched off, it says so and reads nothing", async () => {
  const { asked } = showAt("/children", { enabled: false, children: [teo] });
  expect(
    await screen.findByRole("heading", { name: "Children's savings is off" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Switch it on in Admin → General."),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open Admin" })).toHaveAttribute(
    "href",
    "/admin#children",
  );
  expect(asked).toEqual([]);
});

test("on with no children, it points to Admin to add one", async () => {
  showAt("/children", { children: [] });
  expect(
    await screen.findByRole("heading", { name: "No children yet" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("heading", { level: 1, name: "Children" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Add a child" })).toHaveAttribute(
    "href",
    "/admin#children",
  );
});

test("one child: the name is the heading, with no tabs, and the URL names them", async () => {
  const { asked, history } = showAt("/children", {
    children: [teo],
    overviews: { "c-1": teoOverview },
  });
  expect(
    await screen.findByRole("heading", { level: 1, name: "Teo" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  await waitFor(() => expect(history.location.pathname).toBe("/children/c-1"));
  await waitFor(() => expect(document.title).toMatch(/^Teo · Child — /));
  expect(asked).toContain("c-1");
  expect(asked).not.toContain("");
});

test("each child has a tab with worth, since January and holdings by kind", async () => {
  const { asked, history, user } = showAt("/children/c-2", {
    children: [teo, maria],
    overviews: { "c-1": teoOverview, "c-2": mariaOverview },
  });
  expect(
    await screen.findByRole("heading", { level: 1, name: "Children" }),
  ).toBeInTheDocument();
  const strip = await screen.findByRole("tablist", { name: "Children" });
  const tabs = within(strip).getAllByRole("tab");
  expect(tabs.map((t) => t.textContent)).toEqual(["TTeo", "MMaria"]);
  // The URL picks the tab.
  expect(within(strip).getByRole("tab", { name: "Maria" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const panel = await screen.findByRole("tabpanel", { name: "Maria" });
  const glance = within(
    await within(panel).findByRole("region", {
      name: "Maria's investments at a glance",
    }),
  );
  expect(glance.getByText("Worth today")).toBeInTheDocument();
  expect(glance.getByText("Since January")).toBeInTheDocument();
  expect(glance.getAllByText("€500.00").length).toBeGreaterThan(0);
  const table = within(panel).getByRole("table", { name: "Holdings" });
  expect(
    within(table).getByRole("heading", { name: "Crypto" }),
  ).toBeInTheDocument();
  expect(within(table).getByText("Example Coin")).toBeInTheDocument();

  await user.click(within(strip).getByRole("tab", { name: "Teo" }));
  await waitFor(() => expect(history.location.pathname).toBe("/children/c-1"));
  const teoPanel = await screen.findByRole("tabpanel", { name: "Teo" });
  expect(
    await within(teoPanel).findByText("Global Index Fund"),
  ).toBeInTheDocument();
  expect(asked).toEqual(expect.arrayContaining(["c-1", "c-2"]));
  // The household's own figures are never read here.
  expect(asked).not.toContain("");
});

test("a child's tab lists the accounts in their name, or says how to give them one", async () => {
  const { user } = showAt("/children/c-1", {
    children: [teo, maria],
    overviews: { "c-1": teoOverview, "c-2": mariaOverview },
  });
  const card = within(
    await screen.findByRole("region", { name: "Accounts in their name" }),
  );
  const row = card.getByRole("listitem");
  expect(row).toHaveTextContent("Junior savings");
  // What it is, once the accounts are read: the Accounts tab's words.
  await waitFor(() => expect(row).toHaveTextContent("Physical cash"));
  expect(row).toHaveTextContent("€2,000.00");

  await user.click(screen.getByRole("tab", { name: "Maria" }));
  const empty = within(
    await screen.findByRole("region", { name: "Accounts in their name" }),
  );
  await waitFor(() =>
    expect(
      empty.getByText(/None yet\. Give one from its Manage account on/),
    ).toBeInTheDocument(),
  );
  expect(empty.getByRole("link", { name: "Admin → Accounts" })).toHaveAttribute(
    "href",
    "/admin/accounts",
  );
});

test("an unknown child's address shows the first child instead", async () => {
  const { history } = showAt("/children/gone", {
    children: [teo, maria],
    overviews: { "c-1": teoOverview, "c-2": mariaOverview },
  });
  await waitFor(() => expect(history.location.pathname).toBe("/children/c-1"));
  expect(
    await screen.findByRole("tab", { name: "Teo", selected: true }),
  ).toBeInTheDocument();
});

test("nothing for a child yet: Trade for them, or give them an account", async () => {
  showAt("/children/c-1", {
    children: [{ ...teo, holdings: 0, accounts: 0 }],
    overviews: {
      "c-1": overviewFixture({ groups: [], split: [], owned_accounts: [] }),
    },
  });
  expect(
    await screen.findByRole("heading", {
      level: 2,
      name: "Nothing for Teo yet",
    }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Trade for Teo, or give Teo one of your accounts."),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Trade" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open Accounts" })).toHaveAttribute(
    "href",
    "/admin/accounts",
  );
  expect(
    screen.queryByRole("region", { name: "Accounts in their name" }),
  ).not.toBeInTheDocument();
});

test("accounts but no holdings: start their holdings, the accounts below", async () => {
  showAt("/children/c-1", {
    children: [{ ...teo, holdings: 0 }],
    overviews: {
      "c-1": overviewFixture({
        groups: [],
        split: [],
        owned_accounts: teoOverview.owned_accounts,
      }),
    },
  });
  expect(
    await screen.findByRole("heading", { name: "No holdings for Teo yet" }),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Add what Teo holds. Prices update on their own."),
  ).toBeInTheDocument();
  expect(
    await screen.findByRole("region", { name: "Accounts in their name" }),
  ).toBeInTheDocument();
});

test("Trade from a child's page opens for that child", async () => {
  const { user } = showAt("/children/c-1", {
    children: [{ ...teo, holdings: 0, accounts: 0 }],
    overviews: {
      "c-1": overviewFixture({ groups: [], split: [], owned_accounts: [] }),
    },
  });
  await user.click(await screen.findByRole("button", { name: "Trade" }));
  expect(
    await screen.findByRole("dialog", { name: "Trade · Teo" }),
  ).toBeInTheDocument();
});
