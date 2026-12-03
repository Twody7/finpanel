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
import { CATEGORIES, page } from "@/features/expenses/fixtures";
import type { Txn, TxnPage } from "@/features/expenses/api";
import type { Tracker } from "./api";
import {
  CABIN_ACCOUNT,
  EVERYDAY_ACCOUNT,
  POTTERY_ACCOUNT,
  TRACKER_CATEGORIES,
  tracker as trackerFixture,
} from "./fixtures";
import { TrackerEntries } from "./TrackerEntries";

/**
 * A tracker's entries list on its own (the tracker page's list, in its tracker mode), with
 * `rows` as the one page the API answers. Every list request's query string is kept in
 * `requests`, newest last.
 */
export function renderTrackerEntries(
  rows: Txn[],
  o: { tracker?: Tracker; page?: Partial<TxnPage> } = {},
) {
  const tracker = o.tracker ?? trackerFixture();
  const requests: URLSearchParams[] = [];
  server.use(
    http.get("/api/v1/trackers", () => HttpResponse.json([tracker])),
    http.get("/api/v1/categories", () =>
      HttpResponse.json([...CATEGORIES, ...TRACKER_CATEGORIES]),
    ),
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([POTTERY_ACCOUNT, EVERYDAY_ACCOUNT, CABIN_ACCOUNT]),
    ),
    http.get("/api/v1/transactions", ({ request }) => {
      requests.push(new URL(request.url).searchParams);
      return HttpResponse.json(page(rows, o.page));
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
    path: "/trackers/{-$tab}",
    component: () => (
      <TrackerEntries
        tracker={tracker}
        period="all"
        onCategoryChange={() => {}}
        onShowYear={() => {}}
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([route]),
    history: createMemoryHistory({
      initialEntries: [`/trackers/${tracker.id}`],
    }),
  });
  render(<RouterProvider router={router} />);
  return { requests, user: userEvent.setup() };
}
