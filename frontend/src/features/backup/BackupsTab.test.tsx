import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";
import type { BackupStatus } from "./useBackup";
import { backupKeys } from "./useBackup";
import { BackupsTab } from "./BackupsTab";
import { backupRun, backupStatus } from "./fixtures";

const SECOND = 1000;
const HOUR = 3600 * SECOND;
const DAY = 24 * HOUR;
// Relative phrases are read against the real clock, so the times here are too.
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const ahead = (ms: number) => new Date(Date.now() + ms).toISOString();

const serve = (status: BackupStatus | (() => BackupStatus)) =>
  server.use(
    http.get("/api/v1/backup/status", () =>
      HttpResponse.json(typeof status === "function" ? status() : status),
    ),
  );

function show(status?: BackupStatus | (() => BackupStatus)) {
  if (status) serve(status);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <TestProviders queryClient={queryClient}>
      <BackupsTab />
    </TestProviders>,
  );
  return queryClient;
}

/** Writes to the settings endpoint, by key; any DELETE is recorded so a test can refuse it. */
function recordSettings(
  onPut?: (key: string, value: unknown) => Response | void,
) {
  const puts: { key: string; value: unknown }[] = [];
  const deletes: string[] = [];
  server.use(
    http.put("/api/v1/settings/:key", async ({ params, request }) => {
      const { value } = (await request.json()) as { value: unknown };
      const key = params.key as string;
      puts.push({ key, value });
      return onPut?.(key, value) ?? HttpResponse.json({});
    }),
    http.delete("/api/v1/settings/:key", ({ params }) => {
      deletes.push(params.key as string);
      return HttpResponse.json({});
    }),
  );
  return { puts, deletes };
}

const queuedRun = (over: Record<string, unknown> = {}) => ({
  id: "r1",
  job_name: "backup.run",
  status: "queued",
  created_at: new Date().toISOString(),
  started_at: null,
  finished_at: null,
  error: null,
  metadata: {},
  payload: {},
  ...over,
});

const serveJobs = (activeRun: Record<string, unknown> | null) =>
  server.use(
    http.get("/api/v1/jobs", () =>
      HttpResponse.json([
        {
          name: "backup.run",
          description: "Back up the database",
          trigger: { trigger: "cron", hour: 3, minute: 0 },
          last_run: null,
          active_run: activeRun,
        },
      ]),
    ),
  );

/** One Stat (label, value, note) by its label. */
const stat = (label: string) =>
  within(screen.getByText(label, { selector: "dt" }).parentElement!);

// Automatic backups' Save: the Google Drive card has its own.
const saveButton = () =>
  within(screen.getByRole("region", { name: "Automatic backups" })).getByRole(
    "button",
    { name: "Save" },
  );

/** A connected Drive, with what the test changes. */
const withDrive = (
  over: Partial<BackupStatus["drive"]> = {},
  status: Partial<BackupStatus> = {},
): BackupStatus =>
  backupStatus({
    ...status,
    drive: {
      ...backupStatus().drive,
      connected: true,
      folder_name: "Invented backups",
      folder_url: "https://drive.google.com/drive/folders/f1",
      ...over,
    },
  });

describe("layout", () => {
  test("Latest backup comes first, then Automatic backups, Google Drive and Restore from a backup", async () => {
    show(backupStatus({ last_success: backupRun() }));
    await screen.findByText("Last successful backup");
    expect(
      screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent),
    ).toEqual([
      "Latest backup",
      "Automatic backups",
      "Google Drive",
      "Restore from a backup",
    ]);
    expect(screen.getByRole("region", { name: "Google Drive" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Latest backup" })).toBeVisible();
    expect(
      screen.getByRole("region", { name: "Automatic backups" }),
    ).toBeVisible();
  });

  test("the Restore card sits beside Google Drive, in the second row, with Drive not connected", async () => {
    show(backupStatus());
    const restore = await screen.findByRole("region", {
      name: "Restore from a backup",
    });
    const drive = screen.getByRole("region", { name: "Google Drive" });
    expect(backupStatus().drive.connected).toBe(false);
    // Peers of one CardRow: the row holds exactly these two cards.
    expect(restore.parentElement).toBe(drive.parentElement);
    expect(restore.parentElement!.children).toHaveLength(2);
    expect(
      screen.getByRole("region", { name: "Latest backup" }).parentElement,
    ).not.toBe(restore.parentElement);
    expect(
      within(restore).getByText(
        "You need the backup's two files, as finpanel saved them, and the encryption key finpanel used when it made them.",
      ),
    ).toBeInTheDocument();
  });

  test("Restore from a backup opens the dialog, and closing it puts focus back on the button", async () => {
    show(backupStatus());
    const restore = await screen.findByRole("region", {
      name: "Restore from a backup",
    });
    const open = within(restore).getByRole("button", {
      name: "Restore from a backup",
    });
    const user = userEvent.setup();
    await user.click(open);
    const dialog = screen.getByRole("dialog", {
      name: "Restore from a backup",
    });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(open).toHaveFocus();
  });

  test("nothing offers to reset or clear the backup settings", async () => {
    show();
    await screen.findByLabelText("Schedule");
    expect(
      screen.queryByRole("button", { name: /reset|default|clear/i }),
    ).toBeNull();
  });

  test("while loading, the region is busy, then it shows skeletons", async () => {
    server.use(
      http.get("/api/v1/backup/status", () => new Promise<Response>(() => {})),
    );
    show();
    const loading = screen.getByText("Loading…");
    const region = loading.closest("[aria-busy='true']");
    expect(region).not.toBeNull();
    // Skeletons wait out a fast answer (Delayed), then take the cards' shape.
    await waitFor(() =>
      expect(region!.querySelectorAll(".animate-pulse").length).toBeGreaterThan(
        0,
      ),
    );
  });

  test("a status that fails to load says so and can be retried", async () => {
    let fail = true;
    server.use(
      http.get("/api/v1/backup/status", () =>
        fail
          ? problem(500, "internal", "Invented outage.")
          : HttpResponse.json(backupStatus()),
      ),
    );
    show();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load the backup status");
    expect(alert).toHaveTextContent("Invented outage.");
    fail = false;
    await userEvent
      .setup()
      .click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Latest backup")).toBeInTheDocument();
  });

  test("a background read that fails says so above the cards, which stay, and can be retried", async () => {
    let fail = false;
    server.use(
      http.get("/api/v1/backup/status", () =>
        fail
          ? problem(500, "internal", "Invented outage.")
          : HttpResponse.json(backupStatus({ running: true })),
      ),
    );
    serveJobs(queuedRun({ status: "running", started_at: ago(SECOND) }));
    const qc = show();
    const user = userEvent.setup();
    const keep = await screen.findByLabelText("Automatic backups to keep");
    await user.clear(keep);
    await user.type(keep, "7");
    fail = true;
    await act(() => qc.invalidateQueries({ queryKey: backupKeys.status }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load the backup status");
    expect(alert).toHaveTextContent("Invented outage.");
    // The cards, the run under way and the unsaved draft are all still there.
    const latest = screen.getByRole("region", { name: "Latest backup" });
    expect(
      within(latest).getByRole("button", { name: "Backing up" }),
    ).toBeVisible();
    expect(screen.getByLabelText("Automatic backups to keep")).toHaveValue(7);
    expect(
      alert.compareDocumentPosition(latest) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fail = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByLabelText("Automatic backups to keep")).toHaveValue(7);
  });
});

describe("Latest backup", () => {
  test("the last backup is shown relative, then in UTC with the device's time, file and size", async () => {
    show(
      backupStatus({
        last_success: backupRun({ finished_at: ago(DAY + HOUR) }),
        next_run_at: ahead(9 * HOUR),
      }),
    );
    await screen.findByText("Last successful backup");
    const last = stat("Last successful backup");
    expect(last.getByText("yesterday")).toBeInTheDocument();
    expect(last.getByText(/UTC · .+ on this device$/)).toBeInTheDocument();
    expect(
      last.getByText("finpanel-auto-20261013-030000.sql.enc"),
    ).toBeInTheDocument();
    expect(last.getByText(/· 48\.2 kB$/)).toBeInTheDocument();
    const next = stat("Next backup");
    expect(next.getByText("in 9 hours")).toBeInTheDocument();
    expect(next.getByText(/UTC · .+ on this device$/)).toBeInTheDocument();
  });

  test("before the first backup it says when that will be", async () => {
    show(backupStatus({ next_run_at: ahead(9 * HOUR) }));
    await screen.findByText("Last successful backup");
    const last = stat("Last successful backup");
    expect(last.getByText("None yet")).toBeInTheDocument();
    expect(
      last.getByText(/^No automatic backup yet\. The first one is due in /),
    ).toBeInTheDocument();
  });

  test("Off with no backup yet points to Back up now, and Next backup reads Off", async () => {
    show(backupStatus({ schedule: "off", next_run_at: null }));
    await screen.findByText("Last successful backup");
    expect(stat("Last successful backup").getByText("None yet")).toBeVisible();
    expect(
      screen.getByText("No automatic backup yet. Back up now makes one."),
    ).toBeVisible();
    const next = stat("Next backup");
    expect(next.getByText("Off")).toBeVisible();
    expect(
      next.getByText(
        "Choose a schedule under Automatic backups to back up on its own.",
      ),
    ).toBeVisible();
  });

  test("a failed backup shows the reason and what to do next", async () => {
    show(
      backupStatus({
        alert: "failed",
        last_success: backupRun({ finished_at: ago(2 * DAY) }),
        last_run: backupRun({
          status: "failed",
          finished_at: ago(HOUR),
          error: "The worker can't write to the backups folder.",
          file: null,
          size: null,
          // A failed run's warning stays out of sight: the failure is the news.
          warning: "Invented warning.",
        }),
      }),
    );
    expect(
      await screen.findByText("The worker can't write to the backups folder."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("The last backup failed 1 hour ago"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Once it's fixed, press Back up now to check."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Invented warning.")).toBeNull();
    expect(
      screen.queryByText("The last backup worked, with a problem"),
    ).toBeNull();
  });

  test("a failed Back up now shows while the schedule is Off, with no alert from the server", async () => {
    show(
      backupStatus({
        schedule: "off",
        next_run_at: null,
        alert: null,
        last_run: backupRun({
          status: "failed",
          finished_at: ago(HOUR),
          error: "Invented reason.",
          file: null,
          size: null,
        }),
      }),
    );
    expect(await screen.findByText("Invented reason.")).toBeInTheDocument();
    expect(
      screen.getByText("The last backup failed 1 hour ago"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Once it's fixed, press Back up now to check."),
    ).toBeInTheDocument();
  });

  test("a failed backup with no recorded reason says where to look", async () => {
    show(
      backupStatus({
        alert: "failed",
        last_run: backupRun({ status: "failed", error: null, file: null }),
      }),
    );
    expect(
      await screen.findByText(
        "No reason was recorded. Admin → Jobs → History has the run's details.",
      ),
    ).toBeInTheDocument();
  });

  test("a stale status says how long ago the last automatic backup was", async () => {
    show(
      backupStatus({
        alert: "stale",
        last_success: backupRun({ finished_at: ago(3 * DAY) }),
      }),
    );
    expect(
      await screen.findByText("Last automatic backup was 3 days ago"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Backups aren't running on schedule. Check that the worker is running (docker compose ps).",
      ),
    ).toBeInTheDocument();
  });

  test("a backup that worked with a problem shows the problem", async () => {
    const run = backupRun({
      finished_at: ago(HOUR),
      warning: "Old automatic backups couldn't be deleted: invented reason.",
    });
    show(backupStatus({ last_run: run, last_success: run }));
    expect(
      await screen.findByText("The last backup worked, with a problem"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Old automatic backups couldn't be deleted: invented reason.",
      ),
    ).toBeInTheDocument();
  });

  test("the off-site reminder is there while Google Drive isn't connected, and points to it", async () => {
    show();
    expect(
      await screen.findByText(
        "These backups are on this machine. Copy the backups folder somewhere else too, or connect Google Drive in Admin → Integrations, and keep your encryption key apart from it: no backup can be restored without it.",
      ),
    ).toBeInTheDocument();
  });

  test("with Google Drive connected, the reminder says backups go there", async () => {
    show(withDrive());
    expect(
      await screen.findByText(
        "Each backup also goes to Google Drive. Keep your encryption key somewhere apart from your backups: no backup can be restored without it.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Copy the backups folder somewhere else too/),
    ).toBeNull();
  });
});

describe("Back up now", () => {
  test("stays busy, with focus, until the run has finished, then says so once", async () => {
    const before = backupRun({ finished_at: ago(DAY) });
    const after = backupRun({ finished_at: ago(0) });
    let phase: "idle" | "queued" | "done" = "idle";
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let heldHit = false;
    const posts: string[] = [];
    server.use(
      http.get("/api/v1/backup/status", async () => {
        if (phase === "queued") {
          // The first read after the POST is slow to answer: the button must not flicker
          // back to "Back up now" while it is on its way.
          heldHit = true;
          await held;
          phase = "done";
          return HttpResponse.json(
            backupStatus({
              running: true,
              last_run: before,
              last_success: before,
            }),
          );
        }
        const run = phase === "done" ? after : before;
        return HttpResponse.json(
          backupStatus({ last_run: run, last_success: run }),
        );
      }),
      http.post("/api/v1/jobs/:name/run", ({ params }) => {
        posts.push(params.name as string);
        phase = "queued";
        return HttpResponse.json(queuedRun(), { status: 202 });
      }),
    );
    serveJobs(queuedRun());
    show();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Back up now" }),
    );
    const busy = await screen.findByRole("button", { name: "Backing up" });
    expect(posts).toEqual(["backup.run"]);
    expect(busy).toHaveAttribute("aria-busy", "true");
    expect(busy).toHaveAttribute("aria-disabled", "true");
    expect(busy).toHaveFocus();
    // Every label the button shows from here on, however briefly.
    const labels: string[] = [];
    const watch = new MutationObserver(() =>
      labels.push(busy.textContent ?? ""),
    );
    watch.observe(busy, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    await waitFor(() => expect(heldHit).toBe(true));
    // The POST has resolved and the refetch is still out.
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.getByRole("button", { name: "Backing up" })).toBe(busy);
    expect(labels).not.toContain("Back up now");
    expect(await screen.findByText(/^Queued .+/)).toBeInTheDocument();
    // A second press while it runs does nothing.
    await user.click(busy);
    expect(posts).toHaveLength(1);
    release();
    // The status polls every 3s while a run is under way.
    expect(
      await screen.findByRole(
        "button",
        { name: "Back up now" },
        { timeout: 5000 },
      ),
    ).toBe(busy);
    watch.disconnect();
    expect(busy).toHaveFocus();
    expect(busy).not.toHaveAttribute("aria-disabled", "true");
    expect(await screen.findAllByText("Backup finished")).toHaveLength(1);
  }, 10_000);

  test("two presses in one tick queue one run", async () => {
    const posts: string[] = [];
    serve(() => backupStatus({ running: posts.length > 0 }));
    server.use(
      http.post("/api/v1/jobs/:name/run", () => {
        posts.push("run");
        return HttpResponse.json(queuedRun(), { status: 202 });
      }),
    );
    serveJobs(queuedRun());
    show();
    const button = await screen.findByRole("button", { name: "Back up now" });
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await screen.findByRole("button", { name: "Backing up" });
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(posts).toEqual(["run"]);
  });

  test("a run that fails is announced with its reason, and no toast", async () => {
    let phase: "idle" | "running" | "failed" = "idle";
    const failed = backupRun({
      status: "failed",
      finished_at: ago(0),
      error: "Invented reason.",
      file: null,
      size: null,
    });
    serve(() =>
      phase === "failed"
        ? backupStatus({ alert: "failed", last_run: failed })
        : backupStatus({ running: phase === "running" }),
    );
    server.use(
      http.post("/api/v1/jobs/:name/run", () => {
        phase = "running";
        return HttpResponse.json(queuedRun(), { status: 202 });
      }),
    );
    serveJobs(queuedRun({ status: "running", started_at: ago(SECOND) }));
    const qc = show();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Back up now" }),
    );
    await screen.findByRole("button", { name: "Backing up" });
    await waitFor(() =>
      expect(qc.getQueryData<BackupStatus>(backupKeys.status)?.running).toBe(
        true,
      ),
    );
    expect(await screen.findByText("Backing up.")).toBeInTheDocument();
    phase = "failed";
    await act(() => qc.invalidateQueries({ queryKey: backupKeys.status }));
    expect(
      await screen.findByText("Backup failed: Invented reason."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back up now" })).toBeVisible();
    expect(screen.queryByText("Backup finished")).toBeNull();
  });

  test("a run started elsewhere shows here too, and its end is announced without a toast", async () => {
    let done = false;
    const after = backupRun({ finished_at: ago(0) });
    serve(() =>
      done
        ? backupStatus({ last_run: after, last_success: after })
        : backupStatus({ running: true }),
    );
    serveJobs(queuedRun({ status: "running", started_at: ago(12 * SECOND) }));
    const qc = show();
    expect(
      await screen.findByRole("button", { name: "Backing up" }),
    ).toHaveAttribute("aria-busy", "true");
    expect(await screen.findByText(/^Started \d+ seconds ago$/)).toBeVisible();
    done = true;
    await act(() => qc.invalidateQueries({ queryKey: backupKeys.status }));
    expect(await screen.findByText("Backup finished.")).toBeInTheDocument();
    expect(screen.queryByText("Backup finished")).toBeNull();
  });

  test("a refused request says why, below the button", async () => {
    server.use(
      http.post("/api/v1/jobs/:name/run", () =>
        problem(409, "conflict", "Invented refusal."),
      ),
    );
    serveJobs(null);
    show();
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Back up now" });
    await user.click(button);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Invented refusal.");
    expect(
      button.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back up now" })).toBe(button);
    expect(screen.queryByText("Backup finished")).toBeNull();
  });

  test("is held while Keep has an unsaved change, and says why", async () => {
    const posts: string[] = [];
    server.use(
      http.post("/api/v1/jobs/:name/run", () => {
        posts.push("run");
        return HttpResponse.json(queuedRun(), { status: 202 });
      }),
    );
    show();
    const user = userEvent.setup();
    const keep = await screen.findByLabelText("Automatic backups to keep");
    const button = screen.getByRole("button", { name: "Back up now" });
    expect(button).not.toHaveAttribute("aria-disabled", "true");
    await user.clear(keep);
    await user.type(keep, "3");
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription(
      "Save the new Keep first: Back up now deletes old backups by the saved one.",
    );
    await user.click(button);
    expect(posts).toEqual([]);
  });

  test("is held while the number kept on Google Drive has an unsaved change", async () => {
    const posts: string[] = [];
    server.use(
      http.post("/api/v1/jobs/:name/run", () => {
        posts.push("run");
        return HttpResponse.json(queuedRun(), { status: 202 });
      }),
    );
    show(withDrive({ keep: 2 }));
    const user = userEvent.setup();
    const keep = await screen.findByLabelText("Backups kept on Google Drive");
    const button = screen.getByRole("button", { name: "Back up now" });
    await user.clear(keep);
    await user.type(keep, "5");
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription(
      "Save the new number kept on Google Drive first: Back up now deletes old backups there by the saved one.",
    );
    await user.click(button);
    expect(posts).toEqual([]);
    // Both edited: the local Keep's hint, which is the one Back up now waits on first.
    const local = screen.getByLabelText("Automatic backups to keep");
    await user.clear(local);
    await user.type(local, "3");
    expect(button).toHaveAccessibleDescription(
      "Save the new Keep first: Back up now deletes old backups by the saved one.",
    );
  });

  test("a run that finished here but missed Google Drive says so, not Backup finished", async () => {
    const before = backupRun({ finished_at: ago(DAY) });
    const finished = new Date().toISOString();
    const after = backupRun({ finished_at: finished });
    let phase: "idle" | "running" | "done" = "idle";
    serve(() =>
      phase === "done"
        ? withDrive(
            {
              error: "quota_full",
              error_during: "upload",
              error_at: finished,
            },
            { last_run: after, last_success: after },
          )
        : withDrive(
            {},
            {
              running: phase === "running",
              last_run: before,
              last_success: before,
            },
          ),
    );
    server.use(
      http.post("/api/v1/jobs/:name/run", () => {
        phase = "running";
        return HttpResponse.json(queuedRun(), { status: 202 });
      }),
    );
    serveJobs(queuedRun({ status: "running", started_at: ago(SECOND) }));
    const qc = show();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "Back up now" }),
    );
    await screen.findByRole("button", { name: "Backing up" });
    await waitFor(() =>
      expect(qc.getQueryData<BackupStatus>(backupKeys.status)?.running).toBe(
        true,
      ),
    );
    phase = "done";
    await act(() => qc.invalidateQueries({ queryKey: backupKeys.status }));
    expect(
      await screen.findByText(
        "Backup finished on this machine, but it didn't reach Google Drive. The Google Drive section says why.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Backup finished")).toBeNull();
  });

  test("a run started elsewhere that missed Google Drive is announced so", async () => {
    let done = false;
    const finished = new Date().toISOString();
    const after = backupRun({ finished_at: finished });
    serve(() =>
      done
        ? withDrive(
            { error: "gave_up", error_during: "upload", error_at: finished },
            { last_run: after, last_success: after },
          )
        : withDrive({}, { running: true }),
    );
    serveJobs(queuedRun({ status: "running", started_at: ago(SECOND) }));
    const qc = show();
    await screen.findByRole("button", { name: "Backing up" });
    done = true;
    await act(() => qc.invalidateQueries({ queryKey: backupKeys.status }));
    expect(
      await screen.findByText(
        "Backup finished on this machine, but it didn't reach Google Drive. The Google Drive section says why.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Backup finished.")).toBeNull();
  });
});

describe("paused after a restore", () => {
  test("says how to finish the restore, and holds Back up now", async () => {
    const posts: string[] = [];
    server.use(
      http.post("/api/v1/jobs/:name/run", () => {
        posts.push("run");
        return HttpResponse.json(queuedRun(), { status: 202 });
      }),
    );
    show(backupStatus({ paused: true }));
    expect(await screen.findByText("Finish the restore")).toBeVisible();
    // Danger, as the bell's critical entry: nothing runs until the person restarts finpanel.
    expect(
      screen.getByText("Finish the restore").closest(".border-danger\\/30"),
    ).not.toBeNull();
    expect(
      screen.getByText(
        "The restored data opens only with the encryption key used for the restore. In the finpanel folder, open .env and set FINPANEL_MASTER_KEY to that key (or, if .env sets FINPANEL_MASTER_KEY_FILE, put the key in that file). Then run this command there to restart finpanel.",
      ),
    ).toBeVisible();
    expect(
      screen.getByText("docker compose up -d --force-recreate api worker"),
    ).toBeVisible();
    expect(
      screen.getByText(
        "Until finpanel restarts with that key, automatic backups and bank syncs stay paused.",
      ),
    ).toBeVisible();
    // Above the cards: it explains every one of them.
    expect(
      screen
        .getByText("Finish the restore")
        .compareDocumentPosition(
          screen.getByRole("region", { name: "Latest backup" }),
        ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const button = screen.getByRole("button", { name: "Back up now" });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription(
      "Backups are paused until the restore is finished.",
    );
    await userEvent.setup().click(button);
    expect(posts).toEqual([]);
  });

  test("nothing about it while the worker runs", async () => {
    show();
    await screen.findByText("Last successful backup");
    expect(screen.queryByText("Finish the restore")).toBeNull();
  });
});

describe("Automatic backups", () => {
  test("saves only what changed, with one confirmation, and never deletes a setting", async () => {
    let keep = 14;
    const { puts, deletes } = recordSettings((key, value) => {
      if (key === "backup.keep") keep = value as number;
    });
    serve(() => backupStatus({ keep }));
    show();
    const user = userEvent.setup();
    const keepField = await screen.findByLabelText("Automatic backups to keep");
    const save = saveButton();
    expect(save).toHaveAttribute("aria-disabled", "true");
    await user.click(save);
    expect(puts).toEqual([]);
    await user.clear(keepField);
    await user.type(keepField, "7");
    expect(save).not.toHaveAttribute("aria-disabled", "true");
    await user.click(save);
    await waitFor(() =>
      expect(puts).toEqual([{ key: "backup.keep", value: 7 }]),
    );
    expect(await screen.findAllByText("Saved")).toHaveLength(1);
    // Once the status matches the form there is nothing left to save, and focus stays put.
    await waitFor(() => expect(save).toHaveAttribute("aria-disabled", "true"));
    expect(save).toHaveFocus();
    expect(deletes).toEqual([]);
  });

  test("a save that fails part way says why, refreshes, and retries only what is left", async () => {
    let schedule: BackupStatus["schedule"] = "daily";
    let reads = 0;
    let failKeep = true;
    const { puts } = recordSettings((key, value) => {
      if (key === "backup.schedule") schedule = value as typeof schedule;
      if (key === "backup.keep" && failKeep)
        return problem(422, "validation_error", "Invented failure.");
    });
    serve(() => {
      reads += 1;
      return backupStatus({ schedule });
    });
    show();
    const user = userEvent.setup();
    const keepField = await screen.findByLabelText("Automatic backups to keep");
    await user.selectOptions(screen.getByLabelText("Schedule"), "weekly");
    await user.clear(keepField);
    await user.type(keepField, "7");
    const readsBefore = reads;
    await user.click(saveButton());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Invented failure.");
    expect(
      saveButton().compareDocumentPosition(alert) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(puts).toEqual([
      { key: "backup.schedule", value: "weekly" },
      { key: "backup.keep", value: 7 },
    ]);
    // The status is read again even though the save failed, so what did save shows as saved.
    await waitFor(() => expect(reads).toBeGreaterThan(readsBefore));
    expect(screen.queryByText("Saved")).toBeNull();
    expect(saveButton()).not.toHaveAttribute("aria-disabled", "true");
    failKeep = false;
    puts.length = 0;
    await user.click(saveButton());
    await waitFor(() =>
      expect(puts).toEqual([{ key: "backup.keep", value: 7 }]),
    );
    expect(await screen.findAllByText("Saved")).toHaveLength(1);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a Keep outside 1 to 365 says so at once and holds Save back", async () => {
    show();
    const user = userEvent.setup();
    const keep = await screen.findByLabelText("Automatic backups to keep");
    for (const bad of ["0", "366", "1.5"]) {
      await user.clear(keep);
      await user.type(keep, bad);
      expect(
        screen.getByText("Enter a whole number from 1 to 365."),
      ).toBeInTheDocument();
      expect(saveButton()).toHaveAttribute("aria-disabled", "true");
    }
  });

  test("an empty Keep says so only once the field is left", async () => {
    show();
    const user = userEvent.setup();
    const keep = await screen.findByLabelText("Automatic backups to keep");
    await user.clear(keep);
    expect(
      screen.queryByText("Enter a whole number from 1 to 365."),
    ).toBeNull();
    expect(saveButton()).toHaveAttribute("aria-disabled", "true");
    await user.tab();
    expect(
      screen.getByText("Enter a whole number from 1 to 365."),
    ).toBeInTheDocument();
  });

  test("the time is labelled UTC, with the device's time beside it, and set aside while Off", async () => {
    show();
    const user = userEvent.setup();
    const time = await screen.findByLabelText("Time (UTC)");
    expect(time).toHaveValue("03:00");
    expect(time).toBeEnabled();
    expect(time).toHaveAccessibleDescription(/^\d\d:\d\d on this device\.$/);
    await user.selectOptions(screen.getByLabelText("Schedule"), "weekly");
    expect(time).toHaveAccessibleDescription(
      /^Every \w+ at \d\d:\d\d on this device\.$/,
    );
    await user.selectOptions(screen.getByLabelText("Schedule"), "off");
    expect(time).toBeDisabled();
    expect(time).toHaveAccessibleDescription("Used when a schedule is on.");
    expect(screen.getByLabelText("Automatic backups to keep")).toBeEnabled();
    expect(
      screen.getByText(/^While the schedule is Off, nothing is backed up/),
    ).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Schedule"), "daily");
    expect(screen.queryByText(/^While the schedule is Off/)).toBeNull();
    await user.clear(time);
    expect(
      screen.getByText("Enter a time, such as 03:00."),
    ).toBeInTheDocument();
    expect(saveButton()).toHaveAttribute("aria-disabled", "true");
  });

  test("while Off, an empty time neither blocks Save nor is written", async () => {
    const { puts } = recordSettings();
    show();
    const user = userEvent.setup();
    const time = await screen.findByLabelText("Time (UTC)");
    await user.clear(time);
    expect(saveButton()).toHaveAttribute("aria-disabled", "true");
    await user.selectOptions(screen.getByLabelText("Schedule"), "off");
    expect(screen.queryByText("Enter a time, such as 03:00.")).toBeNull();
    expect(saveButton()).not.toHaveAttribute("aria-disabled", "true");
    await user.click(saveButton());
    await waitFor(() =>
      expect(puts).toEqual([{ key: "backup.schedule", value: "off" }]),
    );
  });

  test("the rules name the command whose backups are never deleted", async () => {
    show();
    const code = await screen.findByText("docker compose run --rm backup");
    expect(code.tagName).toBe("CODE");
  });

  test("an invalid saved time is listed, and Save writes the value shown", async () => {
    const { puts } = recordSettings();
    show(backupStatus({ invalid_settings: ["backup.time"] }));
    expect(
      await screen.findByText("Saved settings need fixing"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "The saved time isn't valid, so the worker uses 03:00 UTC. Save to keep it, or choose another.",
      ),
    ).toBeInTheDocument();
    expect(saveButton()).not.toHaveAttribute("aria-disabled", "true");
    await userEvent.setup().click(saveButton());
    await waitFor(() =>
      expect(puts).toEqual([{ key: "backup.time", value: "03:00" }]),
    );
  });

  test("an invalid number kept on Google Drive is the Drive card's, not this card's", async () => {
    show(
      withDrive({ keep: null }, { invalid_settings: ["backup.drive_keep"] }),
    );
    await screen.findByLabelText("Backups kept on Google Drive");
    expect(screen.queryByText("Saved settings need fixing")).toBeNull();
    expect(saveButton()).toHaveAttribute("aria-disabled", "true");
  });

  test("an invalid saved schedule names the default the worker uses", async () => {
    show(backupStatus({ invalid_settings: ["backup.schedule"] }));
    expect(
      await screen.findByText(
        "The saved schedule isn't valid, so the worker uses the default (Every day). Save to keep it, or choose another.",
      ),
    ).toBeInTheDocument();
  });

  test("an invalid saved Keep starts empty and must be filled in", async () => {
    const { puts } = recordSettings();
    show(backupStatus({ keep: null, invalid_settings: ["backup.keep"] }));
    const keep = await screen.findByLabelText("Automatic backups to keep");
    expect(keep).toHaveValue(null);
    expect(
      screen.getByText(
        "The saved Keep isn't a whole number from 1 to 365, so no old automatic backups are deleted. Enter one and save.",
      ),
    ).toBeInTheDocument();
    expect(saveButton()).toHaveAttribute("aria-disabled", "true");
    const user = userEvent.setup();
    await user.click(saveButton());
    expect(puts).toEqual([]);
    // A submit attempt shows what is missing.
    expect(
      screen.getByText("Enter a whole number from 1 to 365."),
    ).toBeInTheDocument();
    await user.type(keep, "14");
    await user.click(saveButton());
    await waitFor(() =>
      expect(puts).toEqual([{ key: "backup.keep", value: 14 }]),
    );
  });
});

describe("after a restore", () => {
  const restored = (over: Partial<BackupStatus> = {}) =>
    backupStatus({
      restored_at: "2026-10-20T09:30:00Z",
      drive: {
        ...backupStatus().drive,
        connected: true,
        folder_name: "finpanel backups",
        folder_url: "https://drive.google.com/drive/folders/invented",
      },
      ...over,
    });

  test("warns once about the old machine while Google Drive is connected, until dismissed", async () => {
    let current = restored();
    const deletes: string[] = [];
    server.use(
      http.delete("/api/v1/backup/restore-notice", () => {
        deletes.push("notice");
        current = { ...current, restored_at: null };
        return new HttpResponse(null, { status: 204 });
      }),
    );
    show(() => current);
    const notice = (
      await screen.findByText("This finpanel was restored from a backup")
    ).closest<HTMLElement>("[role='status']")!;
    expect(notice).toHaveTextContent(
      "stop finpanel there (docker compose down in its finpanel folder)",
    );
    // Above the cards, like the paused notice: it is about all of them.
    expect(
      notice.compareDocumentPosition(
        screen.getByRole("region", { name: "Latest backup" }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await userEvent.click(
      within(notice).getByRole("button", { name: "Dismiss" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("This finpanel was restored from a backup"),
      ).toBeNull(),
    );
    expect(deletes).toEqual(["notice"]);
  });

  test("says nothing while Google Drive isn't connected", async () => {
    show(restored({ drive: backupStatus().drive }));
    expect(
      await screen.findByRole("region", { name: "Latest backup" }),
    ).toBeVisible();
    expect(screen.queryByText(/restored from a backup/)).toBeNull();
  });

  test("a dismissal that fails keeps the notice and says why", async () => {
    server.use(
      http.delete("/api/v1/backup/restore-notice", () =>
        problem(500, "server_error", "Invented failure."),
      ),
    );
    show(restored());
    const notice = (
      await screen.findByText("This finpanel was restored from a backup")
    ).closest<HTMLElement>("[role='status']")!;
    await userEvent.click(
      within(notice).getByRole("button", { name: "Dismiss" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Invented failure.",
    );
    expect(notice).toBeInTheDocument();
  });
});
