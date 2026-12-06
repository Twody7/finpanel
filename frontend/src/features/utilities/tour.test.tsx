import { render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, server } from "@/test/server";
import { clickTargetsAreNavigation, missingSteps } from "@/test/tourTargets";
import { TOURS, tourForPath } from "@/app/tours/registry";
import type { UtilitiesOut } from "./api";
import { powerWithFigures, utilitiesFixture, utilityFixture } from "./fixtures";
import { validateUtilitiesSearch } from "./search";
import { UtilitiesPage } from "./UtilitiesPage";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 24, 10, 0) });
});
afterEach(() => vi.useRealTimers());

function show(data: UtilitiesOut) {
  server.use(http.get("/api/v1/utilities", () => HttpResponse.json(data)));
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <UtilitiesPage />
      </TestProviders>
    ),
  });
  const utilities = createRoute({
    getParentRoute: () => rootRoute,
    path: "/utilities/{-$tab}",
    validateSearch: validateUtilitiesSearch,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([utilities]),
    history: createMemoryHistory({ initialEntries: ["/utilities"] }),
  });
  render(<RouterProvider router={router} />);
}

test("with no utility only the categories step has a target", async () => {
  show(utilitiesFixture({ utilities: [] }));
  await screen.findByRole("link", { name: "Go to Categories" });
  const missing = missingSteps("utilities");
  expect(missing).toEqual(["tabs", "unit", "table", "import"]);
  expect(clickTargetsAreNavigation("utilities")).toBe(true);
});

test("with a utility the tabs, table and import are shown; unit only when it has none", async () => {
  show(utilitiesFixture({ utilities: [powerWithFigures()] }));
  await screen.findByRole("tablist", { name: "Utilities" });
  expect(missingSteps("utilities")).toEqual(["categories", "unit"]);
  // Utilities' cells save on edit: no step is a click.
  expect(
    TOURS.get("utilities")!.steps.filter((s) => s.kind === "click"),
  ).toEqual([]);
});

test("a utility with no unit shows the Add a unit step", async () => {
  show(
    utilitiesFixture({
      utilities: [utilityFixture({ unit: null })],
    }),
  );
  await screen.findByRole("tablist", { name: "Utilities" });
  expect(missingSteps("utilities")).toEqual(["categories"]);
});

test("the tour belongs to /utilities", () => {
  expect(TOURS.get("utilities")!.steps[0]).toMatchObject({
    id: "intro",
    kind: "centred",
  });
  expect(tourForPath("/utilities/abc")).toBe("utilities");
});
