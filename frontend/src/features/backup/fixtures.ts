import type { BackupRun, BackupStatus } from "./useBackup";

export const backupRun = (over: Partial<BackupRun> = {}): BackupRun => ({
  status: "success",
  finished_at: "2026-10-13T03:00:41Z",
  error: null,
  file: "finpanel-auto-20261013-030000.sql.enc",
  size: 48_213,
  warning: null,
  ...over,
});

export const backupStatus = (
  over: Partial<BackupStatus> = {},
): BackupStatus => ({
  schedule: "daily",
  time: "03:00",
  keep: 14,
  next_run_at: "2026-10-14T03:00:00Z",
  running: false,
  last_run: null,
  last_success: null,
  alert: null,
  invalid_settings: [],
  paused: false,
  restored_at: null,
  drive: {
    connected: false,
    folder_name: null,
    folder_url: null,
    keep: 2,
    last_file: null,
    last_uploaded_at: null,
    count: null,
    error: null,
    error_at: null,
    error_during: null,
    retry_at: null,
  },
  ...over,
});
