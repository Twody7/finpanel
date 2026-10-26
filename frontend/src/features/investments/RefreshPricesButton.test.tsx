import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, problem, server } from "@/test/server";
import type { components } from "@/shared/api/schema";
import type { Overview } from "./api";
import { overviewFixture } from "./fixtures";
import { InvestmentsPage } from "./InvestmentsPage";
import { followPricesRun } from "./useRefreshPrices";

type JobRun = components["schemas"]["JobRunOut"];

// Local wall-clock times, so every "at 10:04" holds whatever zone the suite runs in.
const at = (day: number, hour: number, minute: number) =>
  new Date(2026, 9, day, hour, minute).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 24, 10, 0) });
});
afterEach(() => vi.useRealTimers());

const REFRESH = "/api/v1/investments/prices/refresh";

const run = (
  status: JobRun["status"],
  metadata: Record<string, unknown> = {},
  error: string | null = null,
): JobRun => ({
  id: "run-1",
  job_name: "investments.refresh_prices",
  status,
  created_at: at(24, 10, 0),
  started_at: status === "queued" ? null : at(24, 10, 0),
  finished_at:
    status === "success" || status === "failed" ? at(24, 10, 0) : null,
  error,
  metadata,
  payload: { household_id: "h-1", force: true },
});

/** The page over `first`, then `after` once the run has finished. Counts each request. */
function serve(first: Overview, finished: JobRun, after: Overview = first) {
  const calls = { overview: 0, refresh: 0, run: 0 };
  let done = false;
  server.use(
    http.get("/api/v1/investments/overview", () => {
      calls.overview += 1;
      return HttpResponse.json(done ? after : first);
    }),
    http.post(REFRESH, () => {
      calls.refresh += 1;
      return HttpResponse.json(run("queued"), { status: 202 });
    }),
    http.get("/api/v1/jobs/runs/:id", () => {
      calls.run += 1;
      // Running at the first poll, finished at the next.
      if (calls.run < 2) return HttpResponse.json(run("running"));
      done = true;
      return HttpResponse.json(finished);
    }),
  );
  render(<InvestmentsPage />, { wrapper: TestProviders });
  return { calls, user: userEvent.setup() };
}

const button = () => screen.findByRole("button", { name: "Refresh prices" });

test("sits after the Updated at time and spins until the run has finished and the figures are read again", async () => {
  const { calls, user } = serve(
    overviewFixture({ prices_as_of: at(24, 9, 10) }),
    run("success", { status: "ok", refreshed: 3, failed: 0 }),
    overviewFixture({
      prices_as_of: at(24, 10, 0),
      next_refresh_allowed_at: at(24, 10, 5),
    }),
  );
  const refresh = await button();
  // In the header line, right after the time.
  expect(refresh.closest("span")?.textContent).toContain("Updated at 09:10");
  expect(refresh).toHaveAttribute("title", "Refresh prices");

  await user.click(refresh);
  await waitFor(() => expect(refresh).toHaveAttribute("aria-busy", "true"));
  expect(screen.getByText("Refreshing prices")).toHaveAttribute(
    "role",
    "status",
  );
  // The request has answered, and the run is still going: still spinning.
  await waitFor(() => expect(calls.run).toBe(1));
  expect(refresh).toHaveAttribute("aria-busy", "true");
  expect(refresh).toHaveAttribute("title", "Refreshing prices");
  expect(calls.overview).toBe(1);

  await waitFor(() => expect(refresh).not.toHaveAttribute("aria-busy"), {
    timeout: 5000,
  });
  // The overview was read again before it stopped: the new time is there already.
  expect(calls.overview).toBe(2);
  expect(screen.getByText(/Updated at/).textContent).toBe("Updated at 10:00");
  // No toast when every price came back.
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  // Then it waits five minutes, saying until when.
  expect(refresh).toHaveAttribute("aria-disabled", "true");
  expect(refresh).toHaveAttribute(
    "title",
    "Refreshed recently: try again at 10:05",
  );
  expect(calls.refresh).toBe(1);
});

test("waits, dimmed and saying until when, while the overview says a refresh was just made", async () => {
  const { calls, user } = serve(
    overviewFixture({ next_refresh_allowed_at: at(24, 10, 4) }),
    run("success"),
  );
  const refresh = await button();
  expect(refresh).toHaveAttribute("aria-disabled", "true");
  expect(refresh).toHaveAttribute(
    "title",
    "Refreshed recently: try again at 10:04",
  );
  expect(refresh).toHaveAccessibleDescription(
    "Refreshed recently: try again at 10:04",
  );
  await user.click(refresh);
  expect(calls.refresh).toBe(0);
  expect(refresh).not.toHaveAttribute("aria-busy");
});

test("a wait that is over leaves the button free", async () => {
  serve(
    overviewFixture({ next_refresh_allowed_at: at(24, 9, 58) }),
    run("success"),
  );
  const refresh = await button();
  expect(refresh).not.toHaveAttribute("aria-disabled");
  expect(refresh).toHaveAttribute("title", "Refresh prices");
});

test("a 429 says when to try again and reads the overview for its wait", async () => {
  const { calls, user } = serve(overviewFixture(), run("success"));
  server.use(
    http.post(REFRESH, () =>
      HttpResponse.json(
        {
          type: "https://finpanel.dev/problems/rate-limited",
          title: "Too many requests",
          status: 429,
          detail: "Prices were refreshed less than five minutes ago.",
          retry_at: at(24, 10, 4),
        },
        { status: 429, headers: { "Retry-After": "240" } },
      ),
    ),
  );
  await user.click(await button());
  expect(
    await screen.findByText(
      "Prices were refreshed a moment ago. Try again at 10:04.",
    ),
  ).toBeInTheDocument();
  await waitFor(() => expect(calls.overview).toBe(2));
  expect(calls.run).toBe(0);
  expect(await button()).not.toHaveAttribute("aria-busy");
});

test("a request that fails says so and what to do", async () => {
  const { user } = serve(overviewFixture(), run("success"));
  server.use(http.post(REFRESH, () => problem(500, "server-error", "Boom")));
  await user.click(await button());
  expect(
    await screen.findByText(
      "Prices couldn’t be refreshed: Boom. Try again in a moment.",
    ),
  ).toBeInTheDocument();
});

test("a run that fails ends in a toast without the developer's message", async () => {
  const { user } = serve(
    overviewFixture(),
    run("failed", {}, "RuntimeError: worker lost"),
  );
  await user.click(await button());
  expect(
    await screen.findByText(
      "Couldn’t refresh prices: try again in a few minutes.",
      undefined,
      { timeout: 5000 },
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(/worker lost/)).not.toBeInTheDocument();
});

test("no toast when some prices came, even with a source that missed or a listing never priced", async () => {
  const { user } = serve(
    overviewFixture(),
    run("success", { status: "ok", refreshed: 2, failed: 1, unpriced: 1 }),
  );
  const refresh = await button();
  await user.click(refresh);
  await waitFor(() => expect(refresh).not.toHaveAttribute("aria-busy"), {
    timeout: 5000,
  });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(
    screen.queryByText(/Prices refreshed, except/),
  ).not.toBeInTheDocument();
});

test("no toast when the only listings asked were never priced", async () => {
  const { user } = serve(
    overviewFixture(),
    run("success", { status: "ok", refreshed: 0, failed: 0, unpriced: 2 }),
  );
  const refresh = await button();
  await user.click(refresh);
  await waitFor(() => expect(refresh).not.toHaveAttribute("aria-busy"), {
    timeout: 5000,
  });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("an error toast when nothing could be priced and a listing was asked", async () => {
  const { user } = serve(
    overviewFixture(),
    run("success", { status: "ok", refreshed: 0, failed: 1, unpriced: 1 }),
  );
  await user.click(await button());
  expect(
    await screen.findByText(
      "No price came back: the source didn’t answer. finpanel asks again at its next refresh.",
      undefined,
      { timeout: 5000 },
    ),
  ).toBeInTheDocument();
});

test("a run that can't be followed settles the spinner with an error toast", async () => {
  const { user } = serve(overviewFixture(), run("success"));
  server.use(
    http.get("/api/v1/jobs/runs/:id", () =>
      problem(404, "not-found", "No such run"),
    ),
  );
  const refresh = await button();
  await user.click(refresh);
  expect(
    await screen.findByText(/Prices couldn’t be refreshed/, undefined, {
      timeout: 5000,
    }),
  ).toBeInTheDocument();
  await waitFor(() => expect(refresh).not.toHaveAttribute("aria-busy"));
});

test("follows a refresh queued elsewhere (the import's), spinning until it ends and the figures are read again", async () => {
  const calls = { overview: 0, refresh: 0, run: 0 };
  let done = false;
  server.use(
    http.get("/api/v1/investments/overview", () => {
      calls.overview += 1;
      return HttpResponse.json(
        overviewFixture({
          prices_as_of: done ? at(24, 10, 0) : at(24, 9, 10),
        }),
      );
    }),
    http.post(REFRESH, () => {
      calls.refresh += 1;
      return HttpResponse.json(run("queued"), { status: 202 });
    }),
    http.get("/api/v1/jobs/runs/:id", () => {
      calls.run += 1;
      if (calls.run < 2) return HttpResponse.json(run("running"));
      done = true;
      return HttpResponse.json(run("success", { refreshed: 2, failed: 0 }));
    }),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(<InvestmentsPage />, {
    wrapper: ({ children }) => (
      <TestProviders queryClient={queryClient}>{children}</TestProviders>
    ),
  });
  const refresh = await button();
  expect(refresh).not.toHaveAttribute("aria-busy");
  // The import's commit queued a refresh, after its dialog had closed.
  act(() => followPricesRun(queryClient, run("queued")));
  await waitFor(() => expect(refresh).toHaveAttribute("aria-busy", "true"));
  await waitFor(() => expect(refresh).not.toHaveAttribute("aria-busy"), {
    timeout: 5000,
  });
  expect(screen.getByText(/Updated at/).textContent).toBe("Updated at 10:00");
  // Followed, never asked for again.
  expect(calls.refresh).toBe(0);
});
