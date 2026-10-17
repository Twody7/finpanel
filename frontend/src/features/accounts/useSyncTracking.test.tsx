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

/** A QueryClient the test can watch, inside StrictMode like the app. */
function watched() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidated: unknown[][] = [];
  const original = client.invalidateQueries.bind(client);
  client.invalidateQueries = ((filters?: { queryKey?: unknown[] }) => {
    invalidated.push(filters?.queryKey ?? []);
    return original(filters);
  }) as typeof client.invalidateQueries;
  function Wrap({ children }: { children: ReactNode }) {
    return (
      <StrictMode>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </StrictMode>
    );
  }
  return { client, invalidated, Wrap };
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("once a done run's 20s window has passed, the tracker settles instead of re-rendering for ever", async () => {
  pushSpy.mockClear();
  const runs: Record<string, Record<string, unknown>> = {
    a1: {
      status: "success",
      error: null,
      metadata: { status: "ok", synced: 1, created: 1, failures: [] },
    },
    a2: { status: "running", error: null, finished_at: null },
  };
  server.use(
    http.get("/api/v1/jobs/runs/:id", ({ params }) =>
      HttpResponse.json(
        jobRun({
          id: params.id,
          payload: { account_id: params.id },
          ...runs[String(params.id)],
        }),
      ),
    ),
  );
  const { Wrap } = watched();
  let renders = 0;
  const { result } = renderHook(
    () => {
      renders += 1;
      return useSyncTracking();
    },
    { wrapper: Wrap },
  );
  act(() =>
    result.current.start(
      [{ accountId: "a1", runId: "a1", name: "Current account" }],
      [],
    ),
  );
  await waitFor(() => expect(result.current.busy).toBe(false));

  // The window lapses; then any later change of the records (another sync) re-runs the
  // timers' effect with a run whose window is long past.
  const real = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => real + 21_000);
  try {
    act(() =>
      result.current.start(
        [{ accountId: "a2", runId: "a2", name: "Savings" }],
        [],
      ),
    );
    await pause(50);
    const before = renders;
    await pause(1000);
    // A poll tick or two at most, never a timer loop (hundreds a second).
    expect(renders - before).toBeLessThan(10);
  } finally {
    clock.mockRestore();
  }
});

test("a finished run refreshes the accounts only; a run turning slow refreshes nothing", async () => {
  pushSpy.mockClear();
  let status = "running";
  server.use(
    http.get("/api/v1/jobs/runs/:id", ({ params }) =>
      HttpResponse.json(
        jobRun({
          id: params.id,
          payload: { account_id: params.id },
          status,
          error: null,
          metadata:
            status === "success"
              ? { status: "ok", synced: 1, created: 0, failures: [] }
              : {},
        }),
      ),
    ),
  );
  const { invalidated, Wrap } = watched();
  const { result } = renderHook(() => useSyncTracking(), { wrapper: Wrap });
  act(() =>
    result.current.start(
      [{ accountId: "a1", runId: "a1", name: "Current account" }],
      [],
    ),
  );
  // Past the 90s mark: the run turns "taking longer" at the next poll.
  const real = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => real + 91_000);
  try {
    await waitFor(() => expect(result.current.busy).toBe(false), {
      timeout: 4000,
    });
    expect(result.current.state("a1")).toEqual({ phase: "timeout" });
    expect(invalidated).toEqual([]);
  } finally {
    clock.mockRestore();
  }
  status = "success";
  await waitFor(() => expect(invalidated).toEqual([["accounts"]]), {
    timeout: 12_000,
  });
}, 20_000);
