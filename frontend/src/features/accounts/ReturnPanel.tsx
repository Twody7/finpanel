import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { useNavigateFn } from "@/app/navigate";
import { CallbackUrl } from "@/features/settings/CallbackUrl";

type Props = {
  connectedId: string | null;
  errorCode: string | null;
  bankName: string | null;
  accountCount: number;
  onRetry: () => void;
};

type ErrorEntry = {
  key: string;
  /** `status`: the user chose to stop, this is information, not a failure. */
  tone: "status" | "alert";
};

// `state_invalid` is deliberately absent: it is indistinguishable from a stale bookmark, and
// guessing at a cause would mislead, so it falls through to the generic row below.
//
// `consent_failed` is what an actual cancellation at the bank produces: the code exchange
// never completes (`create_session` raises `ProviderConsentError`), so it gets the
// informational, non-red "you cancelled" copy. `state_used` and `state_expired` are
// unrelated technical outcomes - a callback that already consumed its state (a replay, or a
// double redirect) and a local ten-minute authorisation window that lapsed before the bank
// redirected back - so each gets its own honest sentence instead of borrowing "cancelled".
const ERROR_COPY: Record<string, ErrorEntry> = {
  state_used: { key: "accounts.error.linkUsed", tone: "status" },
  state_expired: { key: "accounts.error.timedOut", tone: "status" },
  not_configured: { key: "accounts.error.redirectUrl", tone: "alert" },
  consent_failed: { key: "accounts.error.cancelled", tone: "status" },
  // Genuinely a failure (the bank or the provider is unreachable), so unlike the other rows
  // here it keeps the alert styling and invites a retry rather than reading as routine.
  provider_unavailable: {
    key: "accounts.error.providerUnavailable",
    tone: "alert",
  },
};

/**
 * Shown above the accounts list after a full-page redirect back from the bank. It is a
 * persistent panel rather than a toast: "the first sync hasn't run yet" is a state that
 * lasts minutes, and a toast would have dismissed itself long before it stopped being true.
 *
 * Focus moves to the heading on mount, since a full page load leaves focus at the top of the
 * document while this panel sits further down the page.
 */
export function ReturnPanel({
  connectedId,
  errorCode,
  bankName,
  accountCount,
  onRetry,
}: Props) {
  const { t } = useTranslation();
  const navigate = useNavigateFn();
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  if (connectedId) {
    return (
      <Alert tone="success" role="status">
        {/* Focused by script only (tabIndex -1), so it shows no ring: the move is for
            screen readers and for where the page scrolls to, not a control to act on. */}
        <h3
          ref={headingRef}
          tabIndex={-1}
          className="text-sm font-semibold outline-none"
        >
          {t("accounts.connected.title", {
            bank: bankName ?? t("accounts.connected.unknownBank"),
          })}
        </h3>
        <p className="mt-1">
          {t("accounts.connected.body", { count: accountCount })}
        </p>
      </Alert>
    );
  }

  if (!errorCode) return null;

  const entry = ERROR_COPY[errorCode];
  const tone = entry?.tone ?? "alert";
  const copyKey = entry?.key ?? "accounts.error.generic";
  const isRedirectMismatch = errorCode === "not_configured";

  return (
    // A real failure is danger; a cancellation or a lapsed window is information, so it
    // reads calm (info, not red) even though nothing was connected.
    <Alert
      tone={tone === "alert" ? "danger" : "info"}
      role={tone}
      action={
        isRedirectMismatch ? (
          <Button
            size="sm"
            onClick={() => navigate({ to: "/admin/integrations" })}
          >
            {t("accounts.error.goToIntegrations")}
          </Button>
        ) : (
          <Button size="sm" onClick={onRetry}>
            {t("accounts.error.tryAgain")}
          </Button>
        )
      }
    >
      <h3
        ref={headingRef}
        tabIndex={-1}
        className="text-sm font-semibold outline-none"
      >
        {t(copyKey)}
      </h3>

      {isRedirectMismatch && (
        <div className="mt-2">
          <CallbackUrl />
        </div>
      )}

      {/* Small print for a support conversation; the sentence above is the message. */}
      <p className="mt-1 text-xs">
        {t("accounts.error.codeLabel", { code: errorCode })}
      </p>
    </Alert>
  );
}
