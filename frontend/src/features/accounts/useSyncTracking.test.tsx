import { StrictMode, useState, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@/shared/i18n";
import { server, http, HttpResponse } from "@/test/server";
import { useSyncTracking } from "./useSyncTracking";

// `ToastProvider` itself already collapses two toasts with the same kind/message into one,
// which would hide a purity bug in `useSyncTracking` behind that safety net at the UI layer.
// Mocking `useToast` bypasses that dedup so the assertions below are actually about how many
// times `useSyncTracking` *calls* `push`, not about how many toasts survive rendering.
const pushSpy = vi.fn();
vi.mock("@/shared/ui/Toast", () => ({ useToast: () => ({ push: pushSpy }) }));

function jobRun(overrides: Record<string, unknown> = {}) {
  return {
    id: "run1",
    job_name: "banking.sync_accounts",
    status: "failed",
    created_at: "2026-09-14T12:00:00Z",
    started_at: "2026-09-14T12:00:00Z",
    finished_at: "2026-09-14T12:00:05Z",
    error: "The bank could not be reached.",
    metadata: {},
    payload: { account_id: "a1" },
    ...overrides,
  };
}

function Wrapper({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      }),
  );
  return (
    <StrictMode>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </StrictMode>
  );
}

test("a batch pushes exactly one toast under StrictMode's double-invoked updaters", async () => {
  pushSpy.mockClear();
  server.use(
    http.get("/api/v1/jobs/runs/:id", ({ params }) =>
      HttpResponse.json(
        jobRun({ id: params.id, payload: { account_id: params.id } }),
      ),
    ),
  );
  const { result } = renderHook(() => useSyncTracking(), { wrapper: Wrapper });

  act(() => {
    result.current.start(
      [
        { accountId: "a1", runId: "a1", name: "Current account" },
        { accountId: "a2", runId: "a2", name: "Savings" },
      ],
      [],
    );
  });
  expect(result.current.busy).toBe(true);

  await waitFor(() => expect(pushSpy).toHaveBeenCalled());
  // `toast.push` used to run inside the `setRecords` updater, which StrictMode invokes
  // twice in development to detect impurity - so a single failed run fired the toast twice.
  // Two failed runs, one batch: one toast naming both.
  expect(pushSpy).toHaveBeenCalledTimes(1);
  expect(pushSpy.mock.calls[0]![0]).toMatchObject({ kind: "error" });
  expect(pushSpy.mock.calls[0]![0].message).toMatch(
    /Current account: .*Savings: /,
  );
  await waitFor(() => expect(result.current.busy).toBe(false));
});

test("a batch with nothing to wait for says at once what was left waiting", () => {
  pushSpy.mockClear();
  const { result } = renderHook(() => useSyncTracking(), { wrapper: Wrapper });
  act(() => {
    result.current.start([], [{ name: "Savings", reason: "reconnect" }]);
  });
  expect(pushSpy).toHaveBeenCalledTimes(1);
  expect(pushSpy.mock.calls[0]![0]).toMatchObject({
    kind: "info",
    message: expect.stringMatching(/^Skipped Savings: /),
  });
  expect(result.current.busy).toBe(false);
});
