import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { QRCodeSVG } from "qrcode.react";
import { Copy, RefreshCw } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { PasswordInput } from "@/shared/ui/PasswordInput";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useToast } from "@/shared/ui/Toast";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { useTotpConfirm, useTotpEnrol } from "./useSecurity";

type Props = {
  enabled: boolean;
  /** 2FA is the only way forward (a first sign-in): the QR is asked for at once, with no
   *  Enable button or "Not enabled" badge, and the recovery codes stay up after the last
   *  button, which hands over to `onDone`. */
  required?: boolean;
  /** The recovery codes' last button; "Done" when not given. */
  doneLabel?: string;
  /** Called once the recovery codes are saved; the button spins until it settles. */
  onDone?: () => void | Promise<void>;
  /** Required only: the caller's own button moves on (the wizard's Continue), so the
   *  recovery codes carry no last button of their own and their checkbox is reported here. */
  onSavedChange?: (saved: boolean) => void;
};

/**
 * Self-contained TOTP enrolment flow, reused by the setup wizard's AccountStep (right after
 * bootstrap), the first sign-in and the admin panel's SecurityTab. `enabled` is owned by the
 * caller (it comes from the session), so after a successful confirm the caller re-fetches the
 * session and this component naturally flips to the enabled view. 2FA can't be turned off:
 * once on, it can only be set up again (the password, a new QR code, new recovery codes), and
 * the old one keeps working until the new code is confirmed.
 */
export function TotpEnrolment({
  enabled,
  required = false,
  doneLabel,
  onDone,
  onSavedChange,
}: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const enrol = useTotpEnrol();
  const confirm = useTotpConfirm();

  const [otpauthUri, setOtpauthUri] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  // Set up again: the password panel, then the same QR and codes steps, with Cancel on the
  // QR step and the codes' own words. `replacing` holds from the password to Done.
  const [askPassword, setAskPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const setUpAgainRef = useRef<HTMLButtonElement>(null);
  // Leaving the flow hands focus back to Set up again, which only renders after the change.
  const [refocus, setRefocus] = useState(false);
  useEffect(() => {
    if (askPassword) passwordRef.current?.focus();
  }, [askPassword]);
  useEffect(() => {
    if (!refocus) return;
    setUpAgainRef.current?.focus();
    setRefocus(false);
  }, [refocus]);

  // Required: ask for the QR as soon as the step shows. Once only, even when an effect runs
  // twice: every request makes a new secret, and only the last one asked for would confirm.
  const asked = useRef(false);
  useEffect(() => {
    if (!required || asked.current) return;
    asked.current = true;
    void startEnrol();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [required]);

  async function startEnrol() {
    setError(null);
    try {
      const r = await enrol.mutateAsync();
      setOtpauthUri(r.otpauth_uri);
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  async function submitPassword(e: FormEvent) {
    e.preventDefault();
    setError(null);
    // Checked here: the server answers an empty password with a 422, not a message.
    if (!password) {
      setPasswordError(t("security.totp.passwordRequired"));
      return;
    }
    try {
      const r = await enrol.mutateAsync(password);
      setReplacing(true);
      setAskPassword(false);
      setPassword("");
      setOtpauthUri(r.otpauth_uri);
    } catch (err) {
      if (isApiError(err) && err.status === 403 && err.type === "forbidden")
        setPasswordError(t("security.totp.wrongPassword"));
      else setError(errorMessage(err, t));
    }
  }

  /** Back to the enabled view with nothing changed (or, after Done, the new 2FA in place). */
  function leaveSetUpAgain() {
    // The password sent and the secret that came back go with the screen (FORGET_SECRETS).
    enrol.reset();
    confirm.reset();
    setAskPassword(false);
    setPassword("");
    setPasswordError(null);
    setReplacing(false);
    setOtpauthUri(null);
    setCode("");
    setError(null);
    setRefocus(true);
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

  async function done() {
    if (required) {
      // The codes stay on screen while the caller moves on.
      setLeaving(true);
      try {
        await onDone?.();
      } finally {
        setLeaving(false);
      }
      return;
    }
    setOtpauthUri(null);
    setCode("");
    setRecoveryCodes(null);
    setSaved(false);
    // This component stays on screen: let go of the secret and the codes the mutations kept.
    enrol.reset();
    confirm.reset();
    if (replacing) {
      leaveSetUpAgain();
      toast.push({
        kind: "success",
        message: t("security.totp.setUpAgainDone"),
      });
    }
    void onDone?.();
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
          title={t(
            replacing
              ? "security.totp.newRecoveryTitle"
              : "security.totp.recoveryTitle",
          )}
          className="w-full"
        >
          {t(
            replacing
              ? "security.totp.newRecoveryIntro"
              : "security.totp.recoveryIntro",
          )}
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
            onChange={(e) => {
              setSaved(e.target.checked);
              onSavedChange?.(e.target.checked);
            }}
          />
          {t("security.totp.savedCodes")}
        </label>
        {!(required && onSavedChange) && (
          <Button
            type="button"
            disabled={!saved}
            loading={leaving}
            onClick={() => void done()}
          >
            {doneLabel ?? t("security.totp.done")}
          </Button>
        )}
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
        {/* Setting up again can still be called off here: the new secret is dropped, and
            the 2FA in use never changed. Cancel left of Confirm. */}
        <div className="flex gap-2">
          {replacing && (
            <Button type="button" variant="secondary" onClick={leaveSetUpAgain}>
              {t("common.cancel")}
            </Button>
          )}
          <Button
            type="button"
            loading={confirm.isPending}
            onClick={() => void submitConfirm()}
          >
            {t("security.totp.confirm")}
          </Button>
        </div>
        {errorAlert}
      </div>
    );
  }

  if (enabled) {
    return (
      // Status left, action right, as the disabled state's row. `items-start` on the column
      // keeps the rows below from stretching to the card width.
      <div className="flex flex-col items-start gap-3">
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <Badge tone="success">{t("security.totp.enabledBadge")}</Badge>
          {!askPassword && (
            <Button
              ref={setUpAgainRef}
              type="button"
              variant="secondary"
              className="w-fit"
              icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />}
              onClick={() => setAskPassword(true)}
            >
              {t("security.totp.setUpAgain")}
            </Button>
          )}
        </div>
        <p className="max-w-prose text-sm text-text-muted">
          {t("security.totp.enabledBody")}
        </p>
        {askPassword && (
          <form
            onSubmit={(e) => void submitPassword(e)}
            className="flex w-full flex-col gap-3 border-t border-border pt-4"
          >
            {/* What happens to the 2FA in use, before asking for the password. */}
            <p className="max-w-prose text-sm text-text">
              {t("security.totp.setUpAgainBody")}
            </p>
            <PasswordInput
              ref={passwordRef}
              className="w-full max-w-sm"
              label={t("security.totp.password")}
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setPasswordError(null);
              }}
              error={passwordError ?? undefined}
            />
            {errorAlert}
            {/* Cancel left, the way forward right. */}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={leaveSetUpAgain}
              >
                {t("common.cancel")}
              </Button>
              <Button type="submit" loading={enrol.isPending}>
                {t("common.continueOnly")}
              </Button>
            </div>
          </form>
        )}
        {!askPassword && errorAlert}
      </div>
    );
  }

  if (required) {
    // The QR's own square while it is asked for, or why it couldn't be, with a way to ask again.
    return (
      <div className="flex flex-col items-start gap-4">
        {error ? (
          <Alert
            tone="danger"
            role="alert"
            className="w-full"
            action={
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={enrol.isPending}
                onClick={() => void startEnrol()}
              >
                {t("common.retry")}
              </Button>
            }
          >
            {error}
          </Alert>
        ) : (
          <div role="status" aria-busy="true">
            <span className="sr-only">{t("common.loading")}</span>
            <span data-testid="totp-qr-loading" className="block h-56 w-56">
              <Skeleton className="h-full w-full rounded-md" />
            </span>
          </div>
        )}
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
