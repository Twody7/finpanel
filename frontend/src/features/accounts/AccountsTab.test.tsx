import { render, screen } from "@testing-library/react";
import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { AccountsTab } from "./AccountsTab";

const configured = [
  { key: "enable_banking.app_id", is_set: true, value: "app-123" },
];

// AccountsTab now reads and strips ?connected=/?banking_error= via useReturnFromBank, which
// calls TanStack Router's useSearch/useNavigate directly (mirroring AdminPage's own use of
// the real hooks). Those throw outside a router, so this single-route router stands in for
// the app's real one — TestProviders alone has no router context.
function show() {
  const rootRoute = createRootRoute({
    component: () => (
      <TestProviders>
        <AccountsTab />
      </TestProviders>
    ),
  });
  const router = createRouter({ routeTree: rootRoute });
  render(<RouterProvider router={router} />);
}

test("tells the operator to set up Enable Banking before anything else", async () => {
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json([])),
    http.get("/api/v1/accounts", () => HttpResponse.json([])),
    http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
  );
  show();
  expect(
    await screen.findByRole("heading", { name: /connect your bank accounts/i }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /set up enable banking/i }),
  ).toBeInTheDocument();
  // Offering a bank picker that cannot work is worse than not offering it.
  expect(
    screen.queryByRole("button", { name: /^connect a bank$/i }),
  ).not.toBeInTheDocument();
});

test("offers connecting once Enable Banking is configured", async () => {
  server.use(
    http.get("/api/v1/settings/schema", () => HttpResponse.json(configured)),
    http.get("/api/v1/accounts", () => HttpResponse.json([])),
    http.get("/api/v1/banking/connections", () => HttpResponse.json([])),
  );
  show();
  expect(
    await screen.findByRole("button", { name: /connect a bank/i }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: /add manually/i }),
  ).toBeInTheDocument();
});
