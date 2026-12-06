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
import { AdminPage } from "./AdminPage";

function show(path: string) {
  server.use(
    http.get("/api/v1/jobs", () => HttpResponse.json([])),
    http.get("/api/v1/audit", () => HttpResponse.json({ items: [], total: 0 })),
  );
  const rootRoute = createRootRoute();
  const admin = createRoute({
    getParentRoute: () => rootRoute,
    path: "/admin/{-$tab}",
    component: () => (
      <TestProviders>
        <AdminPage />
      </TestProviders>
    ),
  });
  render(
    <RouterProvider
      router={createRouter({
        routeTree: rootRoute.addChildren([admin]),
        history: createMemoryHistory({ initialEntries: [path] }),
      })}
    />,
  );
}

test("the section strip carries every step's hook", async () => {
  show("/admin");
  await screen.findByRole("heading", { level: 1, name: "Admin" });
  expect(missingSteps("admin")).toEqual([]);
  expect(clickTargetsAreNavigation("admin")).toBe(true);
  const nav = screen.getByRole("navigation", { name: /admin sections/i });
  expect(nav.querySelector('a[href="/admin/accounts"]')).toHaveAttribute(
    "data-tour",
    "admin.accounts",
  );
  expect(nav.querySelector('a[href="/admin/categories"]')).toHaveAttribute(
    "data-tour",
    "admin.categories",
  );
  // The groups: Household holds General to Trackers, System the rest.
  expect(nav.querySelector('[data-tour="admin.household"]')).toHaveTextContent(
    "Trackers",
  );
  expect(nav.querySelector('[data-tour="admin.system"]')).toHaveTextContent(
    "Audit",
  );
});

test("Admin's tour leaves /admin/accounts to the Accounts tour", () => {
  expect(TOURS.get("admin")!.steps[0]).toMatchObject({ kind: "centred" });
  expect(tourForPath("/admin")).toBe("admin");
  expect(tourForPath("/admin/security")).toBe("admin");
  expect(tourForPath("/admin/categories")).toBe("admin");
  expect(tourForPath("/admin/accounts")).toBe("accounts");
});
