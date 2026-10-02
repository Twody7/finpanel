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
import { TestProviders } from "@/test/providers";
import { ExpensesPage } from "./ExpensesPage";
import { validateExpensesSearch } from "./search";

/** Renders the Expenses page at a URL, with real routing so tabs and search params work. */
export function renderExpenses(url = "/expenses?month=2026-09") {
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
