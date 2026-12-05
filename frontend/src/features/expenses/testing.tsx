import { render } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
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
import type { NavigateFn } from "@/app/navigate";
import { TestProviders } from "@/test/providers";
import { SYNCED_ACCOUNT } from "./fixtures";
import { ExpensesPage } from "./ExpensesPage";
import { validateExpensesSearch } from "./search";

/** The settings schema with the two search settings: an engine, and whether a Brave key is set. */
export const searchSchema = (o: { engine?: string; brave?: boolean } = {}) =>
  http.get("/api/v1/settings/schema", () =>
    HttpResponse.json([
      {
        key: "expenses.search_engine",
        type: "string",
        is_secret: false,
        group: "search",
        label_key: "settings.search.engine",
        is_set: !!o.engine,
        hint: null,
        value: o.engine ?? "google",
        choices: ["google", "duckduckgo", "bing"],
      },
      {
        key: "search.brave_api_key",
        type: "string",
        is_secret: true,
        group: "search",
        label_key: "settings.search.brave_api_key",
        is_set: !!o.brave,
        hint: o.brave ? "0001" : null,
        value: null,
        choices: null,
      },
    ]),
  );

/** Renders the Expenses page at a URL, with real routing so tabs and search params work. */
export function renderExpenses(
  url = "/expenses?month=2026-09",
  opts: {
    accounts?: unknown[];
    /** Catches the navigation that toasts and dialogs do through `useNavigateFn`. */
    navigate?: NavigateFn;
    /** A client the test holds, to make the page read again as another tab's change would. */
    queryClient?: QueryClient;
  } = {},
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
      <TestProviders navigate={opts.navigate} queryClient={opts.queryClient}>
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
