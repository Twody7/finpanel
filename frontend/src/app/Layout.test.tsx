import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { Layout } from "./Layout";

function show(queryClient: QueryClient) {
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders queryClient={queryClient}>
        <Layout>
          <p>content</p>
        </Layout>
      </TestProviders>
    ),
  });
  const router = createRouter({ routeTree: rootRoute });
  render(<RouterProvider router={router} />);
}

test("the month header reads in English for a pt-PT household, not Portuguese", async () => {
  // The UI is English-only; a long month name is vocabulary and must follow the UI
  // language, not the household's locale. Before the fix this rendered "setembro de 2026".
  //
  // useLocale() falls back to "en-GB" before the household query settles, which is itself
  // English — so a naive findByText("September 2026") would pass on the very first,
  // pre-fetch render even with the bug still present. Waiting on the household query's own
  // "success" status makes sure the assertion runs against the settled, locale-driven render.
  // Pin the clock: the header shows the current month, and this test names one.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 8, 15) });
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "pt-PT",
        number_format: "auto",
        setup_completed: true,
        setup_progress: {},
      }),
    ),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  show(queryClient);
  await waitFor(() =>
    expect(queryClient.getQueryState(["household"])?.status).toBe("success"),
  );
  expect(await screen.findByText("September 2026")).toBeInTheDocument();
  expect(screen.queryByText(/setembro/i)).not.toBeInTheDocument();
  vi.useRealTimers();
});

test("a page that owns a month switcher hides the header month and stays current in the nav", async () => {
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <Layout>
          <p>content</p>
        </Layout>
      </TestProviders>
    ),
  });
  const expenses = createRoute({
    getParentRoute: () => rootRoute,
    path: "/expenses/{-$tab}",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([expenses]),
    history: createMemoryHistory({ initialEntries: ["/expenses/rules"] }),
  });
  render(<RouterProvider router={router} />);
  const link = await screen.findByRole("link", { name: "Expenses" });
  expect(link).toHaveAttribute("aria-current", "page");
  expect(screen.queryByText(/^[A-Z][a-z]+ \d{4}$/)).not.toBeInTheDocument();
  await waitFor(() => expect(document.title).toMatch(/^Expenses/));
});

function showAt(path: string) {
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <Layout>
          <p>content</p>
        </Layout>
      </TestProviders>
    ),
  });
  const expenses = createRoute({
    getParentRoute: () => rootRoute,
    path: "/expenses/{-$tab}",
  });
  const admin = createRoute({
    getParentRoute: () => rootRoute,
    path: "/admin/{-$tab}",
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([expenses, admin]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(<RouterProvider router={router} />);
}

test.each(["/expenses/import", "/admin/accounts"])(
  "the nav links do not inherit the current tab on %s",
  async (path) => {
    showAt(path);
    const expenses = await screen.findByRole("link", { name: "Expenses" });
    expect(expenses).toHaveAttribute("href", "/expenses");
    expect(screen.getByRole("link", { name: "Admin" })).toHaveAttribute(
      "href",
      "/admin",
    );
  },
);

test("the section link stays active on one of its tabs", async () => {
  showAt("/expenses/import");
  const link = await screen.findByRole("link", { name: "Expenses" });
  expect(link).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Admin" })).not.toHaveAttribute(
    "aria-current",
  );
});
