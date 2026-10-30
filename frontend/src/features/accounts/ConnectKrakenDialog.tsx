import { forwardRef, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Lock } from "lucide-react";
import { useLocale } from "@/features/household/useLocale";
import { DOCS_BASE } from "@/features/settings/ebGuide/steps";
import { clockTime } from "@/features/investments/units";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { StepGuide } from "@/shared/guide/StepGuide";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { PasswordInput } from "@/shared/ui/PasswordInput";
import { DialogActions } from "./DialogActions";
import {
  KRAKEN_GUIDE,
  KRAKEN_SHOTS_BASE,
  krakenAltKey,
} from "./krakenGuide/steps";
import {
  krakenName,
  looksLikeSecret,
  pasted,
  useKrakenMutations,
  type JobRun,
  type KrakenConnected,
} from "./kraken";
import { useAccounts, type Account } from "./useAccounts";

/** The Kraken account a key was put on, and its sync, queued. */
type Rekeyed = Pick<Account, "id" | "display_name">;

type Props = {
  onClose: () => void;
  /** A key went onto an account already there: the one being replaced, or (Ruling 110) the
   *  disconnected account a pasted key turned out to belong to. */
  onReplaced: (account: Rekeyed, run: JobRun) => void;
} & (
  | { mode: "connect"; onConnected: (out: KrakenConnected) => void }
  | { mode: "replace"; account: Account }
);

type Refusal = {
  message: string;
  /** The key is of no use any more (Kraken refused it, another account has it): drop it. */
  clear: boolean;
  /** The key is a disconnected account's own (Ruling 110): offer to connect that one again. */
  twin?: { id: string; name: string };
};

/** What a failed connect says, and whether the key it sent is still worth keeping: a private
 *  key can't be fetched from Kraken again, so only a useless one is dropped. */
function refusalOf(
  err: unknown,
  t: TFunction,
  timeAt: (at: Date) => string,
): Refusal {
  if (!isApiError(err)) return { message: errorMessage(err, t), clear: false };
  if (err.status === 429) {
    const retryAt =
      err.retryAfter !== null
        ? new Date(Date.now() + err.retryAfter * 1000)
        : typeof err.extensions.retry_at === "string"
          ? new Date(err.extensions.retry_at)
          : null;
    return {
      message: retryAt
        ? t("accounts.kraken.dialog.tooManyAt", { time: timeAt(retryAt) })
        : t("accounts.kraken.dialog.tooMany"),
      clear: false,
    };
  }
  const reason = err.extensions.reason;
  const { account_id: twinId, account_name: twinName } = err.extensions;
  if (
    reason === "disconnected_twin" &&
    typeof twinId === "string" &&
    typeof twinName === "string"
  )
    return {
      message: errorMessage(err, t),
      clear: false,
      twin: { id: twinId, name: twinName },
    };
  if (reason === "rate_limited" && typeof err.extensions.retry_at === "string")
    return {
      message: t("accounts.kraken.dialog.rateLimitedAt", {
        time: timeAt(new Date(err.extensions.retry_at)),
      }),
      clear: false,
    };
  return {
    message: errorMessage(err, t),
    clear: reason === "key_refused" || reason === "taken",
  };
}

/**
 * Connect Kraken with a read-only key, or put a new key on a Kraken account (`mode="replace"`).
 * Two secret fields and the short guide to making the key; no name to choose (the account is
 * "Kraken", renamed in its settings like any other). Errors wait for blur or submit. A refusal
 * stays in the dialog with the next step: a key Kraken refused (or another account has) is
 * cleared, any other keeps what was pasted, since Kraken shows the private key once; a key
 * that is a disconnected account's own offers to connect that account again with it. Mount it
 * only while open: closing drops both values with it, and the mutations keep none
 * (`gcTime: 0`, reset when a key is dropped).
 */
export function ConnectKrakenDialog(props: Props) {
  const { onClose } = props;
  const replacing = props.mode === "replace";
  const { t } = useTranslation();
  const locale = useLocale();
  const accountsQuery = useAccounts();
  const accounts = accountsQuery.data ?? [];
  // The new account's name is worked out from the list: wait for it ("Kraken 2" if a
  // "Kraken" is there). A list that can't load doesn't block connecting.
  const namesReady =
    replacing || accountsQuery.isSuccess || accountsQuery.isError;
  const { connect, replace } = useKrakenMutations();
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  // Which fields have been left after typing in them (or submitted): only those say what is
  // wrong. A field merely passed through (the guide's toggle, after the first focus) says
  // nothing yet.
  const [shown, setShown] = useState({ key: false, secret: false });
  const edited = useRef({ key: false, secret: false });
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const secretRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const readOnlyId = useId();

  const busy = connect.isPending || replace.isPending;
  const keyError = !key ? t("accounts.kraken.dialog.keyEmpty") : undefined;
  const secretError = !secret
    ? t("accounts.kraken.dialog.secretEmpty")
    : !looksLikeSecret(secret)
      ? t("accounts.kraken.dialog.secretInvalid")
      : undefined;
  const canSubmit = !!key && !!secret && !busy && namesReady;

  // After a refusal the controls are enabled again on the next render: focus then.
  const focusLater = (el: { current: HTMLElement | null }) =>
    setTimeout(() => el.current?.focus(), 0);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    if (keyError || secretError) {
      setShown({ key: true, secret: true });
      (keyError ? keyRef : secretRef).current?.focus();
      return;
    }
    setRefusal(null);
    try {
      if (props.mode === "replace") {
        const run = await replace.mutateAsync({
          id: props.account.id,
          key,
          secret,
        });
        props.onReplaced(props.account, run);
      } else {
        const out = await connect.mutateAsync({
          display_name: krakenName(accounts),
          key,
          secret,
        });
        props.onConnected(out);
      }
    } catch (err) {
      refused(err);
    }
  }

  function refused(err: unknown) {
    const r = refusalOf(err, t, (at) => clockTime(at, locale));
    setRefusal(r);
    if (r.clear) {
      setKey("");
      setSecret("");
      setShown({ key: false, secret: false });
      edited.current = { key: false, secret: false };
      // The requests sent hold the key too: drop them with it.
      connect.reset();
      replace.reset();
      focusLater(keyRef);
    } else focusLater(submitRef);
  }

  /** The pasted key is a disconnected account's own (Ruling 110): put it back on that account,
   *  history kept, with no second paste. */
  async function connectTwin(twin: { id: string; name: string }) {
    setRefusal(null);
    try {
      const run = await replace.mutateAsync({ id: twin.id, key, secret });
      props.onReplaced({ id: twin.id, display_name: twin.name }, run);
    } catch (err) {
      refused(err);
    }
  }

  const title = replacing
    ? t("accounts.kraken.dialog.replaceTitle", {
        name: props.account.display_name,
      })
    : t("accounts.kraken.dialog.title");

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={busy}
      initialFocus={keyRef}
      title={title}
    >
      <form
        className="flex flex-col gap-5"
        aria-describedby={readOnlyId}
        aria-busy={busy || undefined}
        noValidate
        onSubmit={(e) => void submit(e)}
      >
        <p
          id={readOnlyId}
          className="-mt-2 flex items-center gap-1.5 text-xs text-text-muted"
        >
          <Lock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
          {t("accounts.kraken.dialog.readOnly")}
        </p>

        {/* Open when connecting (a first key is usually still to make), closed when replacing
            (it was done before). */}
        <StepGuide
          toggle={t("accounts.kraken.guide.toggle")}
          full={t("accounts.kraken.guide.full")}
          href={`${DOCS_BASE}kraken.md#${KRAKEN_GUIDE.anchor}`}
          prefix="accounts.kraken.guide"
          steps={KRAKEN_GUIDE.steps}
          shotsBase={KRAKEN_SHOTS_BASE}
          altKey={krakenAltKey}
          defaultOpen={!replacing}
        />

        <div className="flex flex-col gap-4">
          <SecretField
            ref={keyRef}
            label={t("accounts.kraken.dialog.key")}
            eyeLabels={{
              show: t("accounts.kraken.dialog.showKey"),
              hide: t("accounts.kraken.dialog.hideKey"),
            }}
            value={key}
            error={shown.key ? keyError : undefined}
            disabled={busy}
            onChange={(v) => {
              edited.current.key = true;
              setKey(v);
            }}
            onBlur={() =>
              edited.current.key && setShown((s) => ({ ...s, key: true }))
            }
          />
          <SecretField
            ref={secretRef}
            label={t("accounts.kraken.dialog.secret")}
            eyeLabels={{
              show: t("accounts.kraken.dialog.showSecret"),
              hide: t("accounts.kraken.dialog.hideSecret"),
            }}
            value={secret}
            error={shown.secret ? secretError : undefined}
            disabled={busy}
            onChange={(v) => {
              edited.current.secret = true;
              setSecret(v);
            }}
            onBlur={() =>
              edited.current.secret && setShown((s) => ({ ...s, secret: true }))
            }
          />
        </div>

        {refusal && (
          <Alert
            tone="danger"
            role="alert"
            action={
              refusal.twin && (
                // Secondary: the dialog's one primary stays Connect.
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => void connectTwin(refusal.twin!)}
                >
                  {t("accounts.kraken.dialog.connectTwin", {
                    name: refusal.twin.name,
                  })}
                </Button>
              )
            }
          >
            {refusal.message}
          </Alert>
        )}

        <DialogActions>
          {/* Cancel on the left, the primary on the right (the owner's rule). */}
          <Button
            type="button"
            variant="secondary"
            className="mr-auto"
            disabled={busy}
            onClick={onClose}
          >
            {t("common.cancel")}
          </Button>
          <Button
            ref={submitRef}
            type="submit"
            loading={busy}
            disabled={!canSubmit}
          >
            {replacing
              ? busy
                ? t("accounts.kraken.dialog.replaceBusy")
                : t("accounts.kraken.dialog.replace")
              : busy
                ? t("accounts.kraken.dialog.submitBusy")
                : t("accounts.kraken.dialog.submit")}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** One part of the key: masked, never offered to a password manager as a login, never
 *  corrected or capitalised, and kept free of the whitespace a selection copy adds. */
const SecretField = forwardRef<
  HTMLInputElement,
  {
    label: string;
    eyeLabels: { show: string; hide: string };
    value: string;
    error?: string;
    disabled: boolean;
    onChange: (value: string) => void;
    onBlur: () => void;
  }
>(function SecretField(
  { label, eyeLabels, value, error, disabled, onChange, onBlur },
  ref,
) {
  return (
    <PasswordInput
      ref={ref}
      textMasked
      eyeLabels={eyeLabels}
      label={label}
      value={value}
      error={error}
      disabled={disabled}
      autoComplete="off"
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      onChange={(e) => onChange(pasted(e.target.value))}
      onBlur={onBlur}
    />
  );
});
