import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { backupRun, backupStatus } from "@/features/backup/fixtures";
import { backupKeys, type BackupStatus } from "@/features/backup/useBackup";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse } from "@/test/server";
import { useNotifications, type Notification } from "./useNotifications";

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
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <TestProviders queryClient={queryClient}>{children}</TestProviders>
  );
  return { ...renderHook(() => useNotifications(), { wrapper }), queryClient };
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

const disconnected = { ...account, connection_status: "revoked" };

test("a disconnected bank that still has accounts is a dismissable reminder, not a problem", async () => {
  const { result } = setup([connection({ status: "revoked" })], {}, [
    disconnected,
  ]);
  await waitFor(() => expect(result.current.notifications).toHaveLength(1));
  expect(result.current.critical).toHaveLength(0);
  expect(result.current.notifications[0]).toMatchObject({
    key: "disconnected:c1",
    tone: "info",
    title: "Revolut is disconnected",
    body: "Its accounts keep their history but no longer update. Reconnect, or archive or delete the ones you don't need.",
    to: "/admin/accounts",
    dismissable: true,
  });
  act(() => result.current.dismiss("disconnected:c1"));
  expect(result.current.notifications).toHaveLength(0);
});

test("a disconnected bank whose accounts are all archived or gone raises nothing", async () => {
  const { result } = setup(
    [
      connection({ status: "revoked" }),
      // A reconnect retires the old connection once its accounts moved to the new one.
      connection({ id: "c2", status: "revoked", aspsp_name: "Moved" }),
    ],
    { integrations: "skipped" },
    [{ ...disconnected, archived_at: "2026-11-01T10:00:00Z" }],
  );
  // The setup reminder marks that the queries have settled.
  await waitFor(() =>
    expect(result.current.notifications.map((n) => n.tone)).toEqual(["setup"]),
  );
});

test("a disconnected bank comes after warnings and before setup reminders", async () => {
  const { result } = setup(
    [
      connection({ status: "revoked" }),
      connection({
        id: "c2",
        aspsp_name: "Other bank",
        valid_until: new Date(Date.now() + 9 * DAY).toISOString(),
      }),
    ],
    { integrations: "skipped" },
    [disconnected, { ...account, id: "a2", connection_id: "c2" }],
  );
  await waitFor(() =>
    expect(result.current.notifications.map((n) => n.tone)).toEqual([
      "warning",
      "info",
      "setup",
    ]),
  );
});

/* ---- backups ---- */

const serveBackup = (status: BackupStatus) =>
  server.use(
    http.get("/api/v1/backup/status", () => HttpResponse.json(status)),
  );

const backupNote = (list: Notification[]) =>
  list.find((n) => n.key.startsWith("backup:"));

test("a failed backup is critical, links to Backups and cannot be dismissed", async () => {
  serveBackup(
    backupStatus({
      alert: "failed",
      last_run: backupRun({ status: "failed", error: "Invented reason." }),
    }),
  );
  const { result } = setup([connection({})]);
  await waitFor(() => expect(result.current.critical).toHaveLength(1));
  expect(result.current.critical[0]).toMatchObject({
    tone: "critical",
    to: "/admin/backups",
    dismissable: false,
    title: "Automatic backup failed",
    body: "The reason and how to fix it are in Admin → Backups.",
  });
  act(() => result.current.dismissAll());
  expect(result.current.critical).toHaveLength(1);
});

test("a stale backup is a warning that stays dismissed until the next success", async () => {
  serveBackup(
    backupStatus({
      alert: "stale",
      last_success: backupRun({
        finished_at: new Date(Date.now() - 3 * DAY).toISOString(),
      }),
    }),
  );
  const { result, queryClient } = setup([connection({})]);
  await waitFor(() =>
    expect(backupNote(result.current.notifications)).toBeDefined(),
  );
  const note = backupNote(result.current.notifications)!;
  expect(note).toMatchObject({
    tone: "warning",
    dismissable: true,
    to: "/admin/backups",
    title: "Last automatic backup was 3 days ago",
    body: "Backups aren't running on schedule. Check that the worker is running (docker compose ps).",
  });
  act(() => result.current.dismiss(note.key));
  expect(backupNote(result.current.notifications)).toBeUndefined();

  // A newer success that is itself already stale: a new key, so the warning is back.
  serveBackup(
    backupStatus({
      alert: "stale",
      last_success: backupRun({
        finished_at: new Date(Date.now() - 2 * DAY).toISOString(),
      }),
    }),
  );
  await act(() =>
    queryClient.invalidateQueries({ queryKey: backupKeys.status }),
  );
  await waitFor(() =>
    expect(backupNote(result.current.notifications)).toBeDefined(),
  );
  const again = backupNote(result.current.notifications)!;
  expect(again.key).not.toBe(note.key);
  expect(again.title).toBe("Last automatic backup was 2 days ago");
});

test("a stale backup that never succeeded says so", async () => {
  serveBackup(backupStatus({ alert: "stale", last_success: null }));
  const { result } = setup([connection({})]);
  await waitFor(() =>
    expect(backupNote(result.current.notifications)).toBeDefined(),
  );
  expect(backupNote(result.current.notifications)).toMatchObject({
    tone: "warning",
    title: "No automatic backup has succeeded yet",
  });
});

test.each([
  ["all is well", backupStatus({ last_success: backupRun() })],
  ["the schedule is off", backupStatus({ schedule: "off", next_run_at: null })],
])("nothing about backups when %s", async (_, status) => {
  let served = false;
  server.use(
    http.get("/api/v1/backup/status", () => {
      served = true;
      return HttpResponse.json(status);
    }),
  );
  const { result, queryClient } = setup([connection({})]);
  await waitFor(() => expect(served).toBe(true));
  // The response has reached the cache the hook reads, not just the handler.
  await waitFor(() =>
    expect(queryClient.getQueryData(backupKeys.status)).toEqual(status),
  );
  expect(backupNote(result.current.notifications)).toBeUndefined();
});

/* ---- Google Drive ---- */

const driveStatus = (over: Partial<BackupStatus["drive"]>) =>
  backupStatus({
    drive: { ...backupStatus().drive, connected: true, ...over },
  });
const driveNote = (list: Notification[]) =>
  list.find((n) => n.key.startsWith("drive:"));

test("Google Drive refusing finpanel is critical and points to Integrations", async () => {
  serveBackup(
    driveStatus({
      error: "revoked",
      error_during: "upload",
      error_at: "2026-10-19T03:00:41Z",
    }),
  );
  const { result } = setup([]);
  await waitFor(() =>
    expect(driveNote(result.current.notifications)).toBeDefined(),
  );
  const drive = driveNote(result.current.notifications)!;
  expect(drive.tone).toBe("critical");
  expect(drive.dismissable).toBe(false);
  expect(drive.to).toBe("/admin/integrations");
  expect(drive.title).toBe("Backups aren't reaching Google Drive");
  expect(drive.body).toBe(
    "Google Drive stopped accepting finpanel. Reconnect in Admin → Integrations.",
  );
});

test("a full Google Drive is critical and points to Backups", async () => {
  serveBackup(
    driveStatus({
      error: "quota_full",
      error_during: "upload",
      error_at: "2026-10-19T03:00:41Z",
    }),
  );
  const { result } = setup([]);
  await waitFor(() =>
    expect(driveNote(result.current.notifications)).toBeDefined(),
  );
  expect(driveNote(result.current.notifications)).toMatchObject({
    tone: "critical",
    dismissable: false,
    to: "/admin/backups",
    title: "Backups aren't reaching Google Drive",
  });
});

test.each([
  [
    "a retry is on its way",
    driveStatus({
      error: "unreachable",
      error_during: "upload",
      error_at: "2026-10-19T03:00:41Z",
      retry_at: new Date(Date.now() + 600_000).toISOString(),
    }),
  ],
  [
    "only deleting old backups failed",
    driveStatus({
      error: "error",
      error_during: "cleanup",
      error_at: "2026-10-19T03:00:41Z",
    }),
  ],
  ["Drive isn't connected", backupStatus({ last_success: backupRun() })],
])("nothing about Google Drive when %s", async (_, status) => {
  serveBackup(status);
  const { result, queryClient } = setup([]);
  await waitFor(() =>
    expect(queryClient.getQueryData(backupKeys.status)).toEqual(status),
  );
  expect(driveNote(result.current.notifications)).toBeUndefined();
});

test("a backup that missed Google Drive is a dismissable warning, back with the next failure", async () => {
  const missed = (at: string) =>
    driveStatus({ error: "gave_up", error_during: "upload", error_at: at });
  serveBackup(missed("2026-10-19T03:00:41Z"));
  const { result, queryClient } = setup([]);
  await waitFor(() =>
    expect(driveNote(result.current.notifications)).toBeDefined(),
  );
  const note = driveNote(result.current.notifications)!;
  expect(note).toMatchObject({
    tone: "warning",
    dismissable: true,
    to: "/admin/backups",
    title: "A backup didn't reach Google Drive",
  });
  act(() => result.current.dismiss(note.key));
  expect(driveNote(result.current.notifications)).toBeUndefined();
  serveBackup(missed("2026-10-20T03:00:41Z"));
  await act(() =>
    queryClient.invalidateQueries({ queryKey: backupKeys.status }),
  );
  await waitFor(() =>
    expect(driveNote(result.current.notifications)).toBeDefined(),
  );
});

test("a dismissed Drive warning stays dismissed after a reload", async () => {
  serveBackup(
    driveStatus({
      error: "error",
      error_during: "upload",
      error_at: "2026-10-19T03:00:41Z",
    }),
  );
  const first = setup([]);
  await waitFor(() =>
    expect(driveNote(first.result.current.notifications)).toBeDefined(),
  );
  act(() =>
    first.result.current.dismiss(
      driveNote(first.result.current.notifications)!.key,
    ),
  );
  first.unmount();
  const again = setup([]);
  await waitFor(() =>
    expect(again.queryClient.getQueryData(backupKeys.status)).toBeDefined(),
  );
  expect(driveNote(again.result.current.notifications)).toBeUndefined();
});

test("a worker paused after a restore is critical, links to Backups and cannot be dismissed", async () => {
  serveBackup(backupStatus({ paused: true }));
  const { result } = setup([connection({})]);
  await waitFor(() => expect(result.current.critical).toHaveLength(1));
  expect(result.current.critical[0]).toMatchObject({
    key: "backup:paused",
    tone: "critical",
    to: "/admin/backups",
    dismissable: false,
    title: "Backups and bank syncs are paused",
    body: "A restore is waiting for finpanel to restart with the restored encryption key. Admin → Backups says how.",
  });
  act(() => result.current.dismissAll());
  expect(result.current.critical).toHaveLength(1);
});

test("a turned-off Drive API is critical and points to Integrations", async () => {
  serveBackup(
    driveStatus({
      error: "api_disabled",
      error_during: "upload",
      error_at: "2026-10-19T03:00:41Z",
    }),
  );
  const { result } = setup([]);
  await waitFor(() =>
    expect(driveNote(result.current.notifications)).toBeDefined(),
  );
  const drive = driveNote(result.current.notifications)!;
  expect(drive).toMatchObject({
    tone: "critical",
    dismissable: false,
    to: "/admin/integrations",
    title: "Backups aren't reaching Google Drive",
  });
  expect(drive.body).toMatch(/Google Drive API is off/);
  expect(drive.body).toMatch(/step 2/);
});

/* ---- Kraken (Ruling 102) ---- */

const kraken = {
  ...account,
  id: "k1",
  kind: "exchange",
  connection_id: null,
  aspsp_name: null,
  provider_name: "Kraken",
  display_name: "Kraken",
  connection_status: "active",
};

test("a Kraken sync that left something out is a warning naming it, never critical", async () => {
  const { result } = setup([], {}, [
    {
      ...kraken,
      last_sync_status: "error",
      last_sync_error:
        "No exchange rate for GBP yet: left out of the cash until there is one.",
    },
  ]);
  await waitFor(() =>
    expect(
      result.current.notifications.some((n) => n.key.startsWith("kraken:")),
    ).toBe(true),
  );
  expect(result.current.critical).toHaveLength(0);
  const note = result.current.notifications.find((n) =>
    n.key.startsWith("kraken:"),
  );
  expect(note).toMatchObject({
    tone: "warning",
    dismissable: true,
    to: "/admin/accounts",
    title: "Last Kraken sync of Kraken hit a problem",
    body: "No exchange rate for GBP yet: left out of the cash until there is one. Press Sync on its row to try again.",
  });
  expect(note?.title).not.toMatch(/hasn't synced/);
});

test("a failed Kraken sync with no error text still points to its row's Sync", async () => {
  const { result } = setup([], {}, [
    { ...kraken, last_sync_status: "error", last_sync_error: null },
  ]);
  await waitFor(() =>
    expect(
      result.current.notifications.some((n) => n.key.startsWith("kraken:")),
    ).toBe(true),
  );
  expect(
    result.current.notifications.find((n) => n.key.startsWith("kraken:"))?.body,
  ).toBe("Press Sync on its row to try again.");
});

test("a Kraken try whose time is long past is a warning again, pointing to Sync", async () => {
  const { result } = setup([], {}, [
    {
      ...kraken,
      last_sync_status: "error",
      last_sync_error: "Kraken isn't answering.",
      sync_retry_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    },
  ]);
  await waitFor(() =>
    expect(
      result.current.notifications.find((n) => n.key.startsWith("kraken:"))
        ?.body,
    ).toBe("Kraken isn't answering. Press Sync on its row to try again."),
  );
});

test("a Kraken sync finpanel is trying again on its own raises nothing", async () => {
  const { result } = setup([], {}, [
    {
      ...kraken,
      last_sync_status: "error",
      last_sync_error: "Kraken isn't answering.",
      sync_retry_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    },
    // A failing bank account marks that the queries have settled.
    { ...account, id: "a2", display_name: "Other", last_sync_status: "error" },
  ]);
  await waitFor(() => expect(result.current.critical).toHaveLength(1));
  expect(
    result.current.notifications.some((n) => n.key.startsWith("kraken:")),
  ).toBe(false);
});

test("a refused Kraken key points to its Replace key on Integrations, not to a bank connection", async () => {
  const { result } = setup([], {}, [
    {
      ...kraken,
      connection_status: "failed",
      last_sync_status: "credentials",
      last_sync_error:
        "Kraken refused the key. Create a key with only Funds › Query ticked and paste both parts again.",
    },
  ]);
  await waitFor(() => expect(result.current.critical).toHaveLength(1));
  expect(result.current.critical[0]).toMatchObject({
    title: "Kraken refused the key for Kraken",
    to: "/admin/integrations",
    search: { replaceKey: "k1" },
    dismissable: false,
  });
  expect(result.current.critical[0]?.body).toBe(
    "Replace it in Integrations. Its coins and cash stay as last synced.",
  );
});

test("a disconnected Kraken account raises nothing, whatever its last sync said", async () => {
  const { result } = setup([], {}, [
    {
      ...kraken,
      connection_status: "revoked",
      last_sync_status: "credentials",
    },
    // A failing bank account marks that the queries have settled.
    { ...account, id: "a2", display_name: "Other", last_sync_status: "error" },
  ]);
  await waitFor(() => expect(result.current.critical).toHaveLength(1));
  expect(result.current.critical[0]?.title).toMatch(/Other/);
  // Not even the disconnected-bank reminder: Kraken has no bank connection.
  expect(result.current.notifications).toHaveLength(1);
});
