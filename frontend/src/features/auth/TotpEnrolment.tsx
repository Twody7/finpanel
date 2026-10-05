import { useState } from "react";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import { Copy } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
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

  // Errors from the server, in the same calm-but-clear box in every state.
  const errorAlert = error && (
    <Alert tone="danger" role="alert" className="w-full">
      {error}
    </Alert>
  );

  if (recoveryCodes) {
    return (
      // `items-start` stops Button's uncapped width stretching to the card: without it,
      // both Copy codes and Done become as wide as the card (`align-items: stretch` on a
      // flex-col container is the default).
      <div className="flex flex-col items-start gap-4">
        {/* High attention but calm: these are credentials to keep, not an error. */}
        <Alert
          tone="info"
          title={t("security.totp.recoveryTitle")}
          className="w-full"
        >
          {t("security.totp.recoveryIntro")}
        </Alert>
        <ul className="grid w-full grid-cols-1 gap-x-6 gap-y-1 rounded-md bg-surface-subtle p-4 font-mono text-sm text-text sm:grid-cols-2">
          {recoveryCodes.map((c) => (
            <li key={c} data-testid="recovery-code">
              {c}
            </li>
          ))}
        </ul>
        <Button
          type="button"
          variant="secondary"
          icon={<Copy aria-hidden="true" className="h-4 w-4" />}
          onClick={() => void copyRecoveryCodes()}
        >
          {t("security.totp.copyCodes")}
        </Button>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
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
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <Badge tone="success">{t("security.totp.enabledBadge")}</Badge>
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
          <div className="flex w-full flex-col items-start gap-3 border-t border-border pt-4">
            {/* Say what turning it off costs before asking for the password. */}
            <p className="max-w-prose text-sm text-text">
              {t("security.totp.disableBody")}
            </p>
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
                variant="secondary"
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
        {errorAlert}
      </div>
    );
  }

  if (otpauthUri) {
    const secret = new URL(otpauthUri).searchParams.get("secret") ?? "";
    return (
      <div className="flex flex-col items-start gap-4">
        <p className="max-w-prose text-sm text-text">
          {t("security.totp.scanIntro")}
        </p>
        {/* Quiet zone (4 modules) and a generous size: without them authenticator cameras
            cannot lock onto the code against the dark card. The code draws its own white
            ground, so it reads the same in both themes. */}
        <QRCodeSVG
          value={otpauthUri}
          size={224}
          marginSize={4}
          className="rounded-md border border-border"
        />
        {/* A key to type in by hand: a calm panel, monospaced so 0/O and 1/l stay apart. */}
        <div className="flex w-full max-w-md flex-col gap-1 rounded-md bg-surface-subtle p-3 text-sm text-text">
          <span>{t("security.totp.manualSecret")}</span>
          <code
            data-testid="totp-secret"
            className="break-all font-mono text-sm font-medium"
          >
            {secret}
          </code>
        </div>
        <Input
          className="w-40"
          label={t("security.totp.code")}
          inputMode="numeric"
          autoComplete="one-time-code"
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
        {errorAlert}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-start gap-3">
      <div className="flex w-full flex-wrap items-center justify-between gap-3">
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
      {errorAlert}
    </div>
  );
}
