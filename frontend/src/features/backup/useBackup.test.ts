import i18n from "@/shared/i18n";
import { backupRun, backupStatus } from "./fixtures";
import { backupStaleTitle } from "./useBackup";

const now = new Date("2026-10-13T03:00:00Z");

test("the stale title says how long ago the last success was", () => {
  const status = backupStatus({
    alert: "stale",
    last_success: backupRun({ finished_at: "2026-10-10T03:00:00Z" }),
  });
  expect(backupStaleTitle(i18n.t, status, "en", now)).toBe(
    "Last automatic backup was 3 days ago",
  );
});

test("the stale title says when none has ever succeeded", () => {
  const status = backupStatus({ alert: "stale", last_success: null });
  expect(backupStaleTitle(i18n.t, status, "en", now)).toBe(
    "No automatic backup has succeeded yet",
  );
});
