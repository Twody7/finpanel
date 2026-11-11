import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { JobsTab } from "./JobsTab";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";

test("shows jobs with last run and enqueues a run", async () => {
  let enqueued = false;
  server.use(
    http.get("/api/v1/jobs", () =>
      HttpResponse.json([
        {
          name: "maintenance.prune_sessions",
          description: "Delete expired sessions",
          trigger: { trigger: "interval", hours: 1 },
          last_run: {
            id: "r1",
            job_name: "maintenance.prune_sessions",
            status: "success",
            created_at: "2026-09-07T03:00:00Z",
            started_at: "2026-09-07T03:00:00Z",
            finished_at: "2026-09-07T03:00:01Z",
            error: null,
            metadata: { deleted_sessions: 2 },
          },
        },
      ]),
    ),
    http.post("/api/v1/jobs/:name/run", () => {
      enqueued = true;
      return HttpResponse.json(
        {
          id: "r2",
          job_name: "maintenance.prune_sessions",
          status: "queued",
          created_at: "",
          started_at: null,
          finished_at: null,
          error: null,
          metadata: {},
        },
        { status: 202 },
      );
    }),
    http.get("/api/v1/jobs/:name/runs", () => HttpResponse.json([])),
  );
  render(
    <TestProviders>
      <JobsTab />
    </TestProviders>,
  );
  expect(
    await screen.findByText("Delete expired sessions"),
  ).toBeInTheDocument();
  expect(screen.getByText(/success/i)).toBeInTheDocument();
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: /run now/i }));
  await vi.waitFor(() => expect(enqueued).toBe(true));
});

test("run history opens from a real button, not a row click", async () => {
  server.use(
    http.get("/api/v1/jobs", () =>
      HttpResponse.json([
        {
          name: "maintenance.prune_sessions",
          description: "Delete expired sessions",
          trigger: { trigger: "interval", hours: 1 },
          last_run: null,
        },
      ]),
    ),
    http.get("/api/v1/jobs/:name/runs", () =>
      HttpResponse.json([
        {
          id: "r1",
          job_name: "maintenance.prune_sessions",
          status: "success",
          created_at: "2026-09-07T03:00:00Z",
          started_at: "2026-09-07T03:00:00Z",
          finished_at: "2026-09-07T03:00:01Z",
          error: null,
          metadata: { deleted_sessions: 2 },
        },
      ]),
    ),
  );
  render(
    <TestProviders>
      <JobsTab />
    </TestProviders>,
  );
  const history = await screen.findByRole("button", { name: /history/i });
  // Reachable by keyboard: the dialog used to open only from a <tr onClick>.
  history.focus();
  await userEvent.setup().keyboard("{Enter}");
  expect(await screen.findByRole("dialog")).toBeInTheDocument();
});

// jsdom computes no geometry, so this only asserts structure: the old layout put the
// table directly on the page background in a bare `flex flex-col` wrapper, with no
// heading and no intro line. The new layout wraps it in the same card chrome every other
// tab uses, with a heading and one explanatory line above the table.
test("table sits inside a card with a heading and an intro line above it, matching every other tab's chrome", async () => {
  server.use(
    http.get("/api/v1/jobs", () =>
      HttpResponse.json([
        {
          name: "maintenance.prune_sessions",
          description: "Delete expired sessions",
          trigger: { trigger: "interval", hours: 1 },
          last_run: null,
        },
      ]),
    ),
  );
  render(
    <TestProviders>
      <JobsTab />
    </TestProviders>,
  );
  const heading = await screen.findByRole("heading", {
    name: /scheduled jobs/i,
  });
  const card = screen.getByRole("region", { name: /scheduled jobs/i });
  expect(card).toContainElement(heading);
  expect(card).toHaveClass("rounded-lg", "border", "bg-surface");
  const table = within(card).getByRole("table");
  expect(table).toBeInTheDocument();
  expect(within(card).getByText(/run now.*queues a run/i)).toBeInTheDocument();
});

// The governing rule is a grid of cards even when a tab has only one - AuditTab kept the
// grid wrapper around its cards, this tab had dropped it, so the same rule was applied two
// different ways in the same batch. The card must span both columns of its own grid.
test("the card sits in the same card row every other tab uses: cards stretch, never items-start", async () => {
  server.use(http.get("/api/v1/jobs", () => HttpResponse.json([])));
  const { container } = render(
    <TestProviders>
      <JobsTab />
    </TestProviders>,
  );
  const root = container.firstElementChild as HTMLElement;
  expect(root.className).toContain("grid");
  expect(root.className).toContain("xl:grid-cols-2");
  // Cards in a row stretch to the tallest: the shared CardRow rule.
  expect(root.className).not.toContain("items-start");
  await screen.findByRole("heading", { name: /scheduled jobs/i });
  const card = screen.getByRole("region", { name: /scheduled jobs/i });
  expect(card.className).toContain("xl:col-span-2");
  expect(card.parentElement).toBe(root);
});

const run = (status: string, extra: Record<string, unknown> = {}) => ({
  id: `run-${status}`,
  job_name: "maintenance.prune_sessions",
  status,
  created_at: new Date().toISOString(),
  started_at: status === "running" ? new Date().toISOString() : null,
  finished_at: null,
  error: null,
  metadata: {},
  payload: {},
  ...extra,
});

const job = (active_run: unknown, last_run: unknown = null) => ({
  name: "maintenance.prune_sessions",
  description: "Delete expired sessions",
  trigger: { trigger: "interval", hours: 1 },
  last_run,
  active_run,
});

test("nothing active, no Running now card", async () => {
  server.use(http.get("/api/v1/jobs", () => HttpResponse.json([job(null)])));
  render(
    <TestProviders>
      <JobsTab />
    </TestProviders>,
  );
  await screen.findByText("Delete expired sessions");
  expect(screen.queryByRole("region", { name: "Running now" })).toBeNull();
});

test("Run now shows the queued run at once, then follows it until it is done", async () => {
  let state: "idle" | "queued" | "running" | "done" = "idle";
  server.use(
    http.get("/api/v1/jobs", () =>
      HttpResponse.json([
        state === "done"
          ? job(null, run("success", { finished_at: new Date().toISOString() }))
          : job(state === "idle" ? null : run(state)),
      ]),
    ),
    http.post("/api/v1/jobs/:name/run", () =>
      HttpResponse.json(run("queued"), { status: 202 }),
    ),
  );
  render(
    <TestProviders>
      <JobsTab />
    </TestProviders>,
  );
  const runNow = await screen.findByRole("button", { name: /run now/i });
  state = "queued";
  await userEvent.setup().click(runNow);
  const card = await screen.findByRole("region", { name: "Running now" });
  expect(card).toHaveTextContent("Delete expired sessions");
  expect(card).toHaveTextContent("Queued");
  // A second press would only queue a duplicate.
  expect(screen.getByRole("button", { name: /run now/i })).toBeDisabled();
});

test("a running job shows a spinner and its start; the live region says what changed", async () => {
  let state: "running" | "done" = "running";
  server.use(
    http.get("/api/v1/jobs", () =>
      HttpResponse.json([
        state === "running"
          ? job(run("running"))
          : job(
              null,
              run("success", { finished_at: new Date().toISOString() }),
            ),
      ]),
    ),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <TestProviders queryClient={queryClient}>
      <JobsTab />
    </TestProviders>,
  );
  const card = await screen.findByRole("region", { name: "Running now" });
  expect(card.querySelector("svg.animate-spin")).not.toBeNull();
  expect(card).toHaveTextContent(/started/i);
  state = "done";
  await queryClient.invalidateQueries({ queryKey: ["jobs"] });
  await vi.waitFor(() =>
    expect(screen.queryByRole("region", { name: "Running now" })).toBeNull(),
  );
  expect(
    screen.getByText("Delete expired sessions finished: Success."),
  ).toHaveAttribute("role", "status");
  expect(screen.getByRole("button", { name: /run now/i })).toBeEnabled();
});

test("schedules read in words, in UTC, including a weekly and a switched-off one", async () => {
  const job = (name: string, trigger: Record<string, unknown>) => ({
    name,
    description: name,
    trigger,
    last_run: null,
    active_run: null,
  });
  server.use(
    http.get("/api/v1/jobs", () =>
      HttpResponse.json([
        job("a.daily", { trigger: "cron", hour: 3, minute: 30 }),
        job("b.weekly", {
          trigger: "cron",
          hour: 22,
          minute: 15,
          day_of_week: "sun",
        }),
        job("c.off", { trigger: "off" }),
        // A minute alone: every hour, at that minute (the price refresh).
        job("c.hourly", { trigger: "cron", minute: 10 }),
        // A range is not one weekday: shown as it is rather than guessed at.
        job("d.range", {
          trigger: "cron",
          hour: 6,
          minute: 0,
          day_of_week: "mon-fri",
        }),
        // A day of the month: the sector lookups' sweep.
        job("e.monthly", { trigger: "cron", day: 1, hour: 5, minute: 40 }),
      ]),
    ),
  );
  render(
    <TestProviders>
      <JobsTab />
    </TestProviders>,
  );
  expect(await screen.findByText("Daily at 03:30 UTC")).toBeInTheDocument();
  expect(screen.getByText("Every Sunday at 22:15 UTC")).toBeInTheDocument();
  expect(screen.getByText("Off")).toBeInTheDocument();
  expect(screen.getByText("Every hour at :10")).toBeInTheDocument();
  expect(
    screen.getByText("Monthly, on day 1 at 05:40 UTC"),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      JSON.stringify({
        trigger: "cron",
        hour: 6,
        minute: 0,
        day_of_week: "mon-fri",
      }),
    ),
  ).toBeInTheDocument();
  expect(screen.queryByText(/Monday/)).toBeNull();
});

test("a one-off retry reads as its date and time in UTC, in the household's format", async () => {
  server.use(
    http.get("/api/v1/jobs", () =>
      HttpResponse.json([
        {
          name: "backup.drive_retry",
          description:
            "Try again to send a backup that didn't reach Google Drive",
          trigger: { trigger: "date", run_date: "2026-10-19T03:10:00+00:00" },
          last_run: null,
          active_run: null,
        },
      ]),
    ),
    http.get("/api/v1/jobs/:name/runs", () => HttpResponse.json([])),
  );
  render(
    <TestProviders>
      <JobsTab />
    </TestProviders>,
  );
  expect(
    await screen.findByText("Once, 19/10/2026, 03:10 UTC"),
  ).toBeInTheDocument();
});

test("a one-off with a date that isn't one is shown as it is", async () => {
  const trigger = { trigger: "date", run_date: "not a date" };
  server.use(
    http.get("/api/v1/jobs", () =>
      HttpResponse.json([
        {
          name: "x.once",
          description: "x.once",
          trigger,
          last_run: null,
          active_run: null,
        },
      ]),
    ),
  );
  render(
    <TestProviders>
      <JobsTab />
    </TestProviders>,
  );
  expect(await screen.findByText(JSON.stringify(trigger))).toBeInTheDocument();
});

test("the Drive retry with nothing to retry reads as waiting for a failure, not Off", async () => {
  const job = (name: string) => ({
    name,
    description: name,
    trigger: { trigger: "off" },
    last_run: null,
    active_run: null,
  });
  server.use(
    http.get("/api/v1/jobs", () =>
      HttpResponse.json([job("backup.drive_retry"), job("backup.run")]),
    ),
  );
  render(
    <TestProviders>
      <JobsTab />
    </TestProviders>,
  );
  expect(
    await screen.findByText("Only after a failed upload"),
  ).toBeInTheDocument();
  // Another settings-driven job switched off still reads Off.
  expect(screen.getByText("Off")).toBeInTheDocument();
});

test("the logo fetch, queued when a listing is added, says so instead of Off", async () => {
  server.use(
    http.get("/api/v1/jobs", () =>
      HttpResponse.json([
        {
          name: "investments.logos",
          description: "Fetch the logos of listings just added",
          trigger: { trigger: "off" },
          last_run: null,
          active_run: null,
        },
      ]),
    ),
  );
  render(
    <TestProviders>
      <JobsTab />
    </TestProviders>,
  );
  expect(
    await screen.findByText("When a listing is added"),
  ).toBeInTheDocument();
  expect(screen.queryByText("Off")).not.toBeInTheDocument();
});
