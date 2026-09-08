import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
