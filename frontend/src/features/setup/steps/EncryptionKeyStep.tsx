import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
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
  const [error, setError] = useState<string | null>(null);

  if (!info.data) return null;
  const generated = info.data.source === "generated";
  const key = info.data.key;
  const canContinue = saved || info.data.acknowledged;

  async function copy() {
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      toast.push({ kind: "success", message: t("setup.encryption.copied") });
    } catch {
      /* clipboard unavailable; the key stays visible to copy by hand */
    }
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
    <div className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{t("setup.encryption.title")}</h2>
      <p className="text-sm text-text-muted">
        {t(
          generated ? "setup.encryption.intro1" : "setup.encryption.envIntro1",
        )}
      </p>
      <p className="text-sm text-text-muted">
        {t(
          generated ? "setup.encryption.intro2" : "setup.encryption.envIntro2",
        )}
      </p>
      {key && (
        <div className="flex flex-col gap-2 rounded border border-text-muted/20 p-3">
          <span className="text-sm font-medium">
            {t("setup.encryption.keyLabel")}
          </span>
          <code
            data-testid="encryption-key"
            className="break-all rounded bg-surface px-3 py-2 font-mono text-xs"
          >
            {key}
          </code>
          <div>
            <Button
              type="button"
              variant="secondary"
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
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={canContinue}
          disabled={info.data.acknowledged}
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
      {error && (
        <p role="alert" className="text-sm text-negative">
          {error}
        </p>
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
