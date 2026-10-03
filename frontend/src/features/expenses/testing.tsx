import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { http, HttpResponse, server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import { SYNCED_ACCOUNT } from "./fixtures";
import { ExpensesPage } from "./ExpensesPage";
import { validateExpensesSearch } from "./search";

/** Renders the Expenses page at a URL, with real routing so tabs and search params work. */
export function renderExpenses(
  url = "/expenses?month=2026-09",
  opts: { accounts?: unknown[] } = {},
) {
  // Registered here, so a test that needs other accounts passes them in `opts`: a
  // `server.use` of its own would be shadowed by this later registration.
  server.use(
    http.get("/api/v1/accounts", () =>
      HttpResponse.json(opts.accounts ?? [SYNCED_ACCOUNT]),
    ),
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
    path: "/expenses/{-$tab}",
    validateSearch: validateExpensesSearch,
    component: ExpensesPage,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  render(<RouterProvider router={router} />);
  return { router, user: userEvent.setup() };
}
