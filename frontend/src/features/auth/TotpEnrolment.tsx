import { useState } from "react";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { PasswordInput } from "@/shared/ui/PasswordInput";
import { useToast } from "@/shared/ui/Toast";
import { errorMessage } from "@/shared/api/errorMessage";
import { useTotpConfirm, useTotpDisable, useTotpEnrol } from "./useSecurity";

type Props = { enabled: boolean };

/**
 * Self-contained TOTP enable/disable flow, reused by the setup wizard's AccountStep (right
 * after bootstrap) and the admin panel's SecurityTab. `enabled` is owned by the caller (it
 * comes from the session), so after a successful confirm/disable the caller re-fetches the
 * session and this component naturally flips to the other view.
 */
export function TotpEnrolment({ enabled }: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const enrol = useTotpEnrol();
  const confirm = useTotpConfirm();
  const disable = useTotpDisable();

  const [otpauthUri, setOtpauthUri] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [showDisable, setShowDisable] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function startEnrol() {
    setError(null);
    try {
      const r = await enrol.mutateAsync();
      setOtpauthUri(r.otpauth_uri);
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  async function submitConfirm() {
    setError(null);
    try {
      const r = await confirm.mutateAsync(code);
      setRecoveryCodes(r.recovery_codes);
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  async function submitDisable() {
    setError(null);
    try {
      await disable.mutateAsync(password);
      setShowDisable(false);
      setPassword("");
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  function done() {
    setOtpauthUri(null);
    setCode("");
    setRecoveryCodes(null);
    setSaved(false);
  }

  async function copyRecoveryCodes() {
    try {
      await navigator.clipboard.writeText((recoveryCodes ?? []).join("\n"));
      // Same feedback as every other Copy button in the app.
      toast.push({ kind: "success", message: t("security.totp.copied") });
    } catch {
      // Clipboard unavailable (e.g. plain http): say so; the codes stay visible to copy by hand.
      toast.push({ kind: "error", message: t("security.totp.copyFailed") });
    }
  }

  if (recoveryCodes) {
    return (
      // `items-start` stops Button's uncapped width stretching to the card: without it,
      // both Copy codes and Done become as wide as the card (`align-items: stretch` on a
      // flex-col container is the default).
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm">{t("security.totp.recoveryIntro")}</p>
        <ul className="flex flex-col gap-1 font-mono text-sm">
          {recoveryCodes.map((c) => (
            <li key={c} data-testid="recovery-code">
              {c}
            </li>
          ))}
        </ul>
        <Button
          type="button"
          variant="secondary"
          onClick={() => void copyRecoveryCodes()}
        >
          {t("security.totp.copyCodes")}
        </Button>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={saved}
            onChange={(e) => setSaved(e.target.checked)}
          />
          {t("security.totp.savedCodes")}
        </label>
        <Button type="button" disabled={!saved} onClick={done}>
          {t("security.totp.done")}
        </Button>
      </div>
    );
  }

  if (enabled) {
    return (
      // Status left, action right - the same header/action row `ConnectionGroup` uses for
      // its consent state. `items-start` on the column keeps the rows below from
      // stretching to the card width.
      <div className="flex flex-col items-start gap-3">
        <div className="flex w-full items-center justify-between gap-3">
          <Badge tone="positive">{t("security.totp.enabledBadge")}</Badge>
          {!showDisable && (
            // Disabling 2FA is a real security downgrade, so it keeps `variant="danger"` -
            // just capped to its label (`w-fit`) instead of the card's full width.
            <Button
              type="button"
              variant="danger"
              className="w-fit"
              onClick={() => setShowDisable(true)}
            >
              {t("security.totp.disable")}
            </Button>
          )}
        </div>
        <p className="max-w-prose text-sm text-text-muted">
          {t("security.totp.enabledBody")}
        </p>
        {showDisable && (
          <div className="flex w-full flex-col items-start gap-2">
            <PasswordInput
              className="w-full max-w-sm"
              label={t("security.totp.password")}
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            {/* Cancel left, destructive action right - the panel's confirm-row convention. */}
            <div className="flex gap-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setShowDisable(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                variant="danger"
                loading={disable.isPending}
                onClick={() => void submitDisable()}
              >
                {t("security.totp.confirmDisable")}
              </Button>
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-negative">
            {error}
          </p>
        )}
      </div>
    );
  }

  if (otpauthUri) {
    const secret = new URL(otpauthUri).searchParams.get("secret") ?? "";
    return (
      <div className="flex flex-col items-start gap-3">
        {/* Quiet zone (4 modules) and a generous size: without them authenticator cameras
            cannot lock onto the code against the dark card. */}
        <QRCodeSVG value={otpauthUri} size={224} marginSize={4} />
        <p className="text-sm">
          {t("security.totp.manualSecret")}{" "}
          <code data-testid="totp-secret">{secret}</code>
        </p>
        <Input
          className="w-32"
          label={t("security.totp.code")}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <Button
          type="button"
          loading={confirm.isPending}
          onClick={() => void submitConfirm()}
        >
          {t("security.totp.confirm")}
        </Button>
        {error && (
          <p role="alert" className="text-sm text-negative">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-start gap-3">
      <div className="flex w-full items-center justify-between gap-3">
        <Badge tone="neutral">{t("security.totp.disabledBadge")}</Badge>
        <Button
          type="button"
          className="w-fit"
          loading={enrol.isPending}
          onClick={() => void startEnrol()}
        >
          {t("security.totp.enable")}
        </Button>
      </div>
      <p className="max-w-prose text-sm text-text-muted">
        {t("security.totp.disabledBody")}
      </p>
      {error && (
        <p role="alert" className="text-sm text-negative">
          {error}
        </p>
      )}
    </div>
  );
}
