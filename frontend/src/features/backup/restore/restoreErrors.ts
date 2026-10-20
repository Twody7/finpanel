import type { TFunction } from "i18next";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";

/** The form's fields a refusal can belong to. */
export type RestoreField = "files" | "key" | "password" | "confirm" | "token";

/** What a refused restore shows, and where. */
export type Refusal = {
  message: string;
  /** Under this field, which takes focus; otherwise an alert above the buttons. */
  field?: RestoreField;
  tone: "danger" | "info";
  /** The alert's one action: wait on the restarting page, or sign in. */
  action?: "wait" | "signIn";
};

/** A refusal's `reason` (RFC 9457 extension member), when the server sent one. */
export function restoreReason(err: unknown): string | null {
  return isApiError(err) && typeof err.extensions.reason === "string"
    ? err.extensions.reason
    : null;
}

// A reason the person fixes in one field. Every other known reason is an alert.
const FIELD_OF: Record<string, RestoreField> = {
  password: "password",
  confirm: "confirm",
  not_a_key: "key",
  key_mismatch: "key",
  not_a_backup: "files",
  not_a_sidecar: "files",
  too_large: "files",
  not_finpanel: "files",
  schema_differs: "files",
};

// Reasons with the frontend's own words (`backup.restore.reason.<reason>`): the server's
// copy names things a person can't act on from the page. `safety_failed` is not here: its
// sentence carries the cause, so the server's is shown as sent.
const WORDED = new Set([
  ...Object.keys(FIELD_OF),
  "wrong_key",
  "newer",
  "load_failed",
  "other_user",
  "no_createdb",
  "worker_busy",
  "out_of_time",
  "running",
  "restart_needed",
  "upload_failed",
  "failed",
  "setup_done",
]);

const MINUTE_S = 60;

/**
 * Where and how a refused restore shows (UX spec §6.2 to §6.4). `names` are the chosen
 * files', for the refusals that say which file was wrong. The 500 `restart_needed` never
 * gets here: finpanel restarts itself, so the form goes to the restarting page.
 */
export function describeRefusal(
  err: unknown,
  t: TFunction,
  ctx: { mode: "admin" | "setup"; backupName?: string; checkName?: string },
): Refusal {
  if (!isApiError(err))
    return { message: errorMessage(err, t), tone: "danger" };
  const reason = restoreReason(err);
  // A 409 with no reason (a proxy's own page) can only be the one-restore slot.
  if (reason === "running" || (err.status === 409 && !reason))
    return {
      message: t("backup.restore.reason.running"),
      tone: "info",
      action: "wait",
    };
  if (reason && WORDED.has(reason)) {
    const name =
      reason === "not_a_backup"
        ? ctx.backupName
        : reason === "not_a_sidecar"
          ? ctx.checkName
          : undefined;
    return {
      message: t(`backup.restore.reason.${reason}`, { name: name ?? "" }),
      field: FIELD_OF[reason],
      tone: "danger",
      action: reason === "setup_done" ? "signIn" : undefined,
    };
  }
  if (err.status === 0)
    return { message: t("backup.restore.errors.network"), tone: "danger" };
  if (err.status === 413)
    return {
      message: t("backup.restore.errors.tooLarge"),
      field: "files",
      tone: "danger",
    };
  if (err.status === 429)
    return {
      message:
        err.retryAfter === null
          ? t("backup.restore.errors.tooManyNoTime")
          : t("backup.restore.errors.tooMany", {
              count: Math.max(1, Math.ceil(err.retryAfter / MINUTE_S)),
            }),
      tone: "danger",
    };
  if (ctx.mode === "admin" && err.status === 401)
    return {
      message: t("backup.restore.errors.signedOut"),
      tone: "danger",
      action: "signIn",
    };
  if (err.status === 403)
    return ctx.mode === "admin"
      ? { message: t("backup.restore.errors.stale"), tone: "danger" }
      : {
          message: t("setup.account.tokenRequired"),
          field: "token",
          tone: "danger",
        };
  // safety_failed (its sentence names the cause), and anything this page doesn't know.
  return { message: errorMessage(err, t), tone: "danger" };
}

/** The words for a refused restore, wherever they show. */
export function restoreErrorMessage(
  err: unknown,
  t: TFunction,
  ctx: { mode: "admin" | "setup"; backupName?: string; checkName?: string } = {
    mode: "admin",
  },
): string {
  return describeRefusal(err, t, ctx).message;
}
