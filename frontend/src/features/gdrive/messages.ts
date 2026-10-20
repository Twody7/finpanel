import type { TFunction } from "i18next";
import type { ProbeResult } from "@/features/settings/useSettings";
import type { BackupStatus } from "@/features/backup/useBackup";

const PROBE_REASONS = [
  "not_configured",
  "not_connected",
  "revoked",
  "folder_missing",
  "auth_rejected",
  "unreachable",
] as const;

/** Google Drive's Test connection result, in its own words (never Enable Banking's). */
export function gdriveProbeText(t: TFunction, result: ProbeResult): string {
  if (result.status === "ok") return t("gdrive.probe.ok");
  const reason = result.reason;
  if (reason && (PROBE_REASONS as readonly string[]).includes(reason))
    return t(`gdrive.probe.${reason}`);
  return t("settings.probe.failed", { detail: result.detail });
}

export type DriveProblem = NonNullable<BackupStatus["drive"]["error"]>;

/** The i18n key of a Drive problem's one-line message (problem, then next step). */
export const driveProblemKey = (problem: DriveProblem) =>
  `gdrive.problem.${problem}`;

/**
 * The Drive problems that are the connection's, not an upload's: the Integrations card reads
 * "Not working" for these. The others (a full Drive, Google out of reach, an unexpected
 * failure, the retries given up) are the Backups tab's.
 */
export const CONNECTION_PROBLEMS = [
  "revoked",
  "folder_missing",
  "client_rejected",
] as const satisfies readonly DriveProblem[];
export type ConnectionProblem = (typeof CONNECTION_PROBLEMS)[number];

export const connectionProblem = (
  problem: DriveProblem | null | undefined,
): ConnectionProblem | null =>
  problem && (CONNECTION_PROBLEMS as readonly string[]).includes(problem)
    ? (problem as ConnectionProblem)
    : null;
