import { render, screen } from "@testing-library/react";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { clickTargetsAreNavigation, missingSteps } from "@/test/tourTargets";
import { TOURS, tourForPath } from "@/app/tours/registry";
import { AccountsTab } from "./AccountsTab";

function show(configured: boolean) {
  server.use(
    http.get("/api/v1/settings/schema", () =>
      HttpResponse.json(
        configured
          ? [{ key: "enable_banking.app_id", is_set: true, value: "app-123" }]
          : [],
      ),
    ),
    http.get("/api/v1/accounts", () => HttpResponse.json([])),
    http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
  );
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <AccountsTab />
      </TestProviders>
    ),
  });
  render(<RouterProvider router={createRouter({ routeTree: rootRoute })} />);
}

test("without Enable Banking the setup step shows, not connect", async () => {
  show(false);
  await screen.findByRole("link", { name: /set up enable banking/i });
  expect(missingSteps("accounts")).toEqual(["connect"]);
  expect(clickTargetsAreNavigation("accounts")).toBe(true);
});

test("with Enable Banking the connect step shows, not setup", async () => {
  show(true);
  await screen.findByRole("button", { name: /connect a bank/i });
  expect(missingSteps("accounts")).toEqual(["setup"]);
});

test("the opening and closing cards are centred, and the tour is /admin/accounts's", () => {
  const steps = TOURS.get("accounts")!.steps;
  expect(steps[0]).toMatchObject({ id: "intro", kind: "centred" });
  expect(steps.at(-1)).toMatchObject({ id: "later", kind: "centred" });
  expect(tourForPath("/admin/accounts")).toBe("accounts");
});
