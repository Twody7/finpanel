import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Eye, EyeOff, KeyRound } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import { useToast } from "@/shared/ui/Toast";
import { errorMessage } from "@/shared/api/errorMessage";
import {
  useAcknowledgeEncryptionKey,
  useEncryptionKey,
} from "@/features/household/useHousehold";
import { WizardActions } from "../WizardActions";

type Props = { onDone: () => void };

/**
 * Shows the encryption (master) key finpanel generated, once, and makes the owner confirm
 * they saved a copy before the wizard moves on. Not skippable: after the confirmation the
 * key is never displayed again. When the operator supplied the key themselves there is
 * nothing to show, only the same confirmation.
 */
export function EncryptionKeyStep({ onDone }: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const info = useEncryptionKey();
  const ack = useAcknowledgeEncryptionKey();
  const [saved, setSaved] = useState(false);
  const [revealed, setRevealed] = useState(false);
  // The owner must have seen or copied the key before they may confirm having saved it.
  const [handled, setHandled] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A blank card while the key loads reads as a broken wizard; show its shape instead.
  if (!info.data)
    return (
      <div className="flex flex-col gap-5">
        <h2 className="text-lg font-semibold tracking-tight text-text">
          {t("setup.encryption.title")}
        </h2>
        <TableSkeleton rows={3} />
      </div>
    );
  const generated = info.data.source === "generated";
  const key = info.data.key;
  const canContinue = saved || info.data.acknowledged;

  // The checkbox is gated for a generated key that is still shown; otherwise there is
  // nothing to reveal and the confirmation stands on its own.
  const mustHandle = generated && key !== null;
  const canConfirm = !mustHandle || handled;

  async function copy() {
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      setHandled(true);
      toast.push({ kind: "success", message: t("setup.encryption.copied") });
    } catch {
      /* clipboard unavailable; the key can still be revealed and copied by hand */
    }
  }

  function toggleReveal() {
    setRevealed((r) => !r);
    setHandled(true);
  }

  async function submit() {
    setError(null);
    try {
      await ack.mutateAsync();
      onDone();
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold tracking-tight text-text">
          {t("setup.encryption.title")}
        </h2>
        <p className="text-sm text-text-muted">
          {t(
            generated
              ? "setup.encryption.intro1"
              : "setup.encryption.envIntro1",
          )}
        </p>
      </div>
      {/* What losing the key costs. A warning while the key is still on screen, not danger:
          nothing has gone wrong, and the kit keeps credential panels calm. */}
      {!generated ? (
        <Alert tone="info">{t("setup.encryption.envIntro2")}</Alert>
      ) : key ? (
        <Alert tone="warning" title={t("setup.encryption.onceTitle")}>
          {t("setup.encryption.intro2")}
        </Alert>
      ) : (
        <p className="text-sm text-text-muted">
          {t("setup.encryption.intro2")}
        </p>
      )}
      {key && (
        // Body text on the quiet fill: muted text fails AA on surface-subtle.
        <div className="flex flex-col gap-3 rounded-md border border-border bg-surface-subtle p-4">
          <span className="flex items-center gap-2 text-sm font-medium text-text">
            <KeyRound aria-hidden="true" className="h-4 w-4 shrink-0" />
            {t("setup.encryption.keyLabel")}
          </span>
          {/* Same box, same length whether masked or not, so revealing swaps content, not layout. */}
          <code
            id="encryption-key-value"
            data-testid="encryption-key"
            aria-label={t("setup.encryption.keyLabel")}
            aria-live="polite"
            className="break-all font-mono text-sm leading-relaxed tracking-wide text-text"
          >
            {revealed ? (
              grouped(key)
            ) : (
              <>
                <span aria-hidden="true">{"•".repeat(key.length)}</span>
                <span className="sr-only">{t("setup.encryption.hidden")}</span>
              </>
            )}
          </code>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              aria-pressed={revealed}
              aria-controls="encryption-key-value"
              icon={
                revealed ? (
                  <EyeOff aria-hidden="true" className="h-4 w-4" />
                ) : (
                  <Eye aria-hidden="true" className="h-4 w-4" />
                )
              }
              onClick={toggleReveal}
            >
              {t(
                revealed ? "setup.encryption.hide" : "setup.encryption.reveal",
              )}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              icon={<Copy aria-hidden="true" className="h-4 w-4" />}
              onClick={() => void copy()}
            >
              {t("setup.encryption.copy")}
            </Button>
          </div>
        </div>
      )}
      {generated && info.data.acknowledged && (
        <p className="text-sm text-text-muted">
          {t("setup.encryption.alreadySaved")}
        </p>
      )}
      {info.data.expired && (
        <Alert tone="info" role="status">
          {t("setup.encryption.expired")}
        </Alert>
      )}
      <div className="flex flex-col gap-1.5">
        <label className="flex cursor-pointer items-start gap-3 text-sm font-medium text-text has-[:disabled]:cursor-not-allowed">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={canContinue}
            disabled={info.data.acknowledged || !canConfirm}
            aria-describedby={
              !canConfirm ? "encryption-confirm-hint" : undefined
            }
            onChange={(e) => setSaved(e.target.checked)}
          />
          <span>
            {t(
              generated
                ? "setup.encryption.confirm"
                : "setup.encryption.envConfirm",
            )}
          </span>
        </label>
        {!canConfirm && (
          <p
            id="encryption-confirm-hint"
            className="pl-7 text-xs text-text-muted"
          >
            {t("setup.encryption.handleFirst")}
          </p>
        )}
      </div>
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      <WizardActions
        primary={
          <Button
            type="button"
            disabled={!canContinue}
            loading={ack.isPending}
            onClick={() => void submit()}
          >
            {t("common.continueOnly")}
          </Button>
        }
      />
    </div>
  );
}

/** Groups of four make a 44-character key far easier to check against a pasted copy. */
function grouped(key: string): string {
  return key.match(/.{1,4}/g)?.join(" ") ?? key;
}
