import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { useNotifications } from "./useNotifications";

const DAY = 24 * 3600 * 1000;
const connection = (over: Record<string, unknown>) => ({
  id: "c1",
  aspsp_name: "Revolut",
  aspsp_country: "PT",
  status: "active",
  valid_until: new Date(Date.now() + 90 * DAY).toISOString(),
  authorized_at: "2026-09-01T10:00:00Z",
  account_count: 1,
  last_error: null,
  ...over,
});
const account = {
  id: "a1",
  kind: "bank",
  connection_id: "c1",
  aspsp_name: "Revolut",
  display_name: "Current",
  currency: "EUR",
  include_in_totals: true,
  in_expenses: true,
  last_synced_at: new Date().toISOString(),
  last_sync_status: "ok",
  archived_at: null,
  balance: null,
};

function setup(
  connections: unknown[],
  progress: Record<string, string> = {},
  accounts: unknown[] = [account],
) {
  server.use(
    http.get("/api/v1/banking/connections", () =>
      HttpResponse.json(connections),
    ),
    http.get("/api/v1/accounts", () => HttpResponse.json(accounts)),
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "Home",
        base_currency: "EUR",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: true,
        setup_progress: progress,
      }),
    ),
  );
  const wrapper = ({ children }: { children: ReactNode }) => (
    <TestProviders>{children}</TestProviders>
  );
  return renderHook(() => useNotifications(), { wrapper });
}

afterEach(() => localStorage.removeItem("finpanel.notifications.dismissed.v1"));

test("an expired consent is critical and cannot be dismissed", async () => {
  const { result } = setup([connection({ status: "expired" })]);
  await waitFor(() => expect(result.current.critical).toHaveLength(1));
  expect(result.current.critical[0]).toMatchObject({ dismissable: false });
  act(() => result.current.dismissAll());
  expect(result.current.critical).toHaveLength(1);
});

test("a dismissed expiry warning stays hidden until it reaches its next stage", async () => {
  const nine = setup([
    connection({ valid_until: new Date(Date.now() + 9 * DAY).toISOString() }),
  ]);
  await waitFor(() =>
    expect(nine.result.current.notifications).toHaveLength(1),
  );
  const warning = nine.result.current.notifications[0]!;
  expect(warning.tone).toBe("warning");
  act(() => nine.result.current.dismiss(warning.key));
  expect(nine.result.current.notifications).toHaveLength(0);
  nine.unmount();

  // Two days left is a new stage: the warning comes back.
  const two = setup([
    connection({ valid_until: new Date(Date.now() + 2 * DAY).toISOString() }),
  ]);
  await waitFor(() => expect(two.result.current.notifications).toHaveLength(1));
});

test("a step skipped during setup becomes a dismissable reminder", async () => {
  const { result } = setup([], { integrations: "skipped" });
  await waitFor(() =>
    expect(result.current.notifications.map((n) => n.tone)).toEqual(["setup"]),
  );
  expect(result.current.notifications[0]).toMatchObject({
    dismissable: true,
    to: "/admin/integrations",
  });
});

test("a disconnected account raises no sync notification, whatever its last sync said", async () => {
  const { result } = setup([connection({ status: "revoked" })], {}, [
    {
      ...account,
      connection_status: "revoked",
      last_sync_status: "consent_expired",
    },
    // A genuinely failing account on a live connection still does, and marks that the
    // queries have settled before the count is checked.
    { ...account, id: "a2", display_name: "Other", last_sync_status: "error" },
  ]);
  await waitFor(() =>
    expect(result.current.critical.length).toBeGreaterThan(0),
  );
  expect(result.current.critical).toHaveLength(1);
  expect(result.current.critical[0]?.title).toMatch(/Other/);
});
