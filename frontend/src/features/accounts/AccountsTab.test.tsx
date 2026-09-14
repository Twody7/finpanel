import { render, screen } from "@testing-library/react";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { AccountsTab } from "./AccountsTab";

const configured = [
  { key: "enable_banking.app_id", is_set: true, value: "app-123" },
];

function show() {
  render(
    <TestProviders>
      <AccountsTab />
    </TestProviders>,
  );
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
