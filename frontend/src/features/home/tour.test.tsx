import { render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse, server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import { TOURS, tourForPath } from "@/app/tours/registry";
import en from "@/shared/i18n/en.json";
import { HomePage } from "./HomePage";

const dashboard = () => TOURS.get("dashboard")!;

test("the Dashboard tour is a replay with no opening card, all steps optional", () => {
  expect(dashboard().opening).toBe(false);
  expect(dashboard().steps.map((s) => s.id)).toEqual([
    "start",
    "months",
    "categories",
  ]);
  expect(dashboard().steps.every((s) => s.optional && s.kind === "look")).toBe(
    true,
  );
  expect(tourForPath("/", { replay: true })).toBe("dashboard");
  for (const s of dashboard().steps) {
    const c = (
      en.tours.dashboard as unknown as Record<string, { title: string }>
    )[s.id];
    expect(c?.title).toBeTruthy();
  }
});

test("an empty household shows the start hook on its Go to Accounts link", async () => {
  const { container } = render(
    <TestProviders>
      <HomePage />
    </TestProviders>,
  );
  await screen.findByRole("link", { name: /go to accounts/i });
  const start = container.querySelector('[data-tour="dashboard.start"]');
  expect(start?.tagName).toBe("A");
  expect(start).toHaveAttribute("href");
  expect(container.querySelector('[data-tour="dashboard.months"]')).toBeNull();
});

test("with accounts, the months and categories hooks are present", async () => {
  server.use(
    http.get("/api/v1/accounts", () =>
      HttpResponse.json([
        {
          id: "a1",
          kind: "bank",
          connection_id: "c1",
          aspsp_name: "Mock ASPSP",
          display_name: "Current account",
          provider_name: null,
          product: null,
          iban_tail: "4821",
          currency: "EUR",
          manual_kind: null,
          in_expenses: true,
          sync_interval_hours: 6,
          history_days: 90,
          last_synced_at: new Date().toISOString(),
          last_sync_status: "ok",
          last_sync_error: null,
          archived_at: null,
          transaction_count: 12,
          balance: null,
        },
      ]),
    ),
  );
  const { container } = render(
    <TestProviders>
      <HomePage />
    </TestProviders>,
  );
  await waitFor(() =>
    expect(
      container.querySelector('[data-tour="dashboard.months"]'),
    ).not.toBeNull(),
  );
  expect(
    container.querySelector('[data-tour="dashboard.categories"]'),
  ).not.toBeNull();
  expect(container.querySelector('[data-tour="dashboard.start"]')).toBeNull();
});
