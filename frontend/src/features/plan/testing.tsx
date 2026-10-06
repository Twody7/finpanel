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
import { PlanPage } from "./PlanPage";
import { validatePlanSearch } from "./search";

/** Renders the Monthly plan page at a URL, with real routing so the month search param works. */
export function renderPlan(url = "/plan?month=2026-10") {
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <Outlet />
      </TestProviders>
    ),
  });
  const route = createRoute({
    getParentRoute: () => rootRoute,
    path: "/plan",
    validateSearch: validatePlanSearch,
    component: PlanPage,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([route]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  render(<RouterProvider router={router} />);
  return { router, user: userEvent.setup() };
}
