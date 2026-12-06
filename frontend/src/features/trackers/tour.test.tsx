import { render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import { clickTargetsAreNavigation, missingSteps } from "@/test/tourTargets";
import { TOURS, tourForPath } from "@/app/tours/registry";
import { CATEGORIES, page } from "@/features/expenses/fixtures";
import { figures, tracker, TRACKER_CATEGORIES } from "./fixtures";
import { validateTrackersSearch } from "./search";
import { TrackersPage } from "./TrackersPage";
import type { Tracker } from "./api";

function show(url: string, trackers: Tracker[]) {
  server.use(
    http.get("/api/v1/trackers", () => HttpResponse.json(trackers)),
    http.get("/api/v1/trackers/:id/figures", () =>
      HttpResponse.json(figures({ period: "all" })),
    ),
    http.get("/api/v1/transactions", () => HttpResponse.json(page([]))),
    http.get("/api/v1/categories", () =>
      HttpResponse.json([...CATEGORIES, ...TRACKER_CATEGORIES]),
    ),
    http.get("/api/v1/accounts", () => HttpResponse.json([])),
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
    validateSearch: validateTrackersSearch,
    component: TrackersPage,
  });
  const admin = createRoute({
    getParentRoute: () => rootRoute,
    path: "/admin/{-$tab}",
  });
  render(
    <RouterProvider
      router={createRouter({
        routeTree: rootRoute.addChildren([route, admin]),
        history: createMemoryHistory({ initialEntries: [url] }),
      })}
    />,
  );
}

beforeEach(() => localStorage.clear());

test("a tracker's page shows the tracker and figures steps", async () => {
  show("/trackers/tr-pottery", [tracker()]);
  await screen.findByRole("heading", { level: 1 });
  await vi.waitFor(() => expect(missingSteps("trackers")).toEqual([]));
  expect(clickTargetsAreNavigation("trackers")).toBe(true);
});

test("with no tracker the page has no highlight but the tour still opens", async () => {
  show("/trackers", []);
  await screen.findByRole("heading", { level: 1, name: "Trackers" });
  expect(missingSteps("trackers")).toEqual(["tracker", "figures"]);
});

test("Set it up in Admin is a centred card, and the tour belongs to /trackers", () => {
  const steps = TOURS.get("trackers")!.steps;
  expect(steps.at(-1)).toMatchObject({ id: "admin", kind: "centred" });
  expect(steps[0]).toMatchObject({ id: "intro", kind: "centred" });
  expect(tourForPath("/trackers/tr-pottery")).toBe("trackers");
});
