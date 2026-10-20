import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { api, unwrap } from "@/shared/api/client";
import type { components } from "@/shared/api/schema";
import { formatRelative } from "@/shared/format";
import { useToast } from "@/shared/ui/Toast";

export type BackupStatus = components["schemas"]["BackupStatusOut"];
export type BackupRun = components["schemas"]["BackupRunOut"];
export type BackupSchedule = BackupStatus["schedule"];

/** The worker's job behind automatic backups, Back up now and Admin → Jobs. */
export const BACKUP_JOB = "backup.run";
export const backupKeys = { status: ["backup-status"] as const };

const IDLE_POLL_MS = 60_000;
const BUSY_POLL_MS = 3_000;

/**
 * Every 3s while a backup is queued or running, so "Backing up" lasts as long as the work;
 * every minute otherwise, which is often enough for the bell.
 */
export const useBackupStatus = () =>
  useQuery({
    queryKey: backupKeys.status,
    queryFn: async () => unwrap(await api.GET("/backup/status")),
    refetchInterval: (query) =>
      query.state.data?.running ? BUSY_POLL_MS : IDLE_POLL_MS,
  });

/**
 * The headline for a stale status, shared by the bell and the Backups tab so both say the same
 * thing: how long ago the last automatic backup succeeded, or that none ever has. `language` is
 * the UI language (`i18n.language`), as `formatRelative` expects; `now` lets a ticking caller
 * keep the phrase current.
 */
export function backupStaleTitle(
  t: TFunction,
  status: Pick<BackupStatus, "last_success">,
  language: string,
  now?: Date,
): string {
  const since = status.last_success?.finished_at;
  return since
    ? t("notifications.backupStale.title", {
        relative: formatRelative(since, language, now),
      })
    : t("notifications.backupNever.title");
}

/**
 * Clears the notice Admin → Backups shows after a restore (for everyone: it is stored on the
 * server). The status reads it gone as soon as the DELETE succeeds.
 */
export function useDismissRestoreNotice() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      await api.DELETE("/backup/restore-notice");
    },
    onSuccess: () =>
      qc.setQueryData<BackupStatus>(
        backupKeys.status,
        (s) => s && { ...s, restored_at: null },
      ),
    onSettled: () => void qc.invalidateQueries({ queryKey: backupKeys.status }),
  });
}

export type BackupSettings = Partial<{
  "backup.schedule": BackupSchedule;
  "backup.time": string;
  "backup.keep": number;
  "backup.drive_keep": number;
}>;

/**
 * Saves the changed backup settings through the generic settings endpoint, one after the
 * other, with a single "Saved". The status, the Jobs tab's schedule and the settings schema
 * all refresh afterwards, whether or not every key went through.
 */
export function useSaveBackupSettings() {
  const qc = useQueryClient();
  const { t } = useTranslation();
  const toast = useToast();
  return useMutation({
    mutationFn: async (changes: BackupSettings) => {
      for (const [key, value] of Object.entries(changes)) {
        unwrap(
          await api.PUT("/settings/{key}", {
            params: { path: { key } },
            body: { value },
          }),
        );
      }
    },
    onSuccess: () =>
      toast.push({ kind: "success", message: t("common.saved") }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: backupKeys.status });
      void qc.invalidateQueries({ queryKey: ["jobs"] });
      void qc.invalidateQueries({ queryKey: ["settings-schema"] });
    },
  });
}
