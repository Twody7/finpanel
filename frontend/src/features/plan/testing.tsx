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

/**
 * The day the plan tests live in: their fixtures are October 2026's plan, and the page treats
 * the running month differently (Waiting, no Close card), so the clock must stay in October.
 * Only `Date` is faked; timers stay real for user-event and TanStack Query.
 */
export const PLAN_TODAY = new Date("2026-10-15T12:00:00Z");

// Set before each test, not in renderPlan: a test may work out "next month" before rendering.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: PLAN_TODAY });
});

afterEach(() => {
  vi.useRealTimers();
});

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
