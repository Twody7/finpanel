import {
  forwardRef,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { useLocale } from "@/features/household/useLocale";
import { clockTime } from "@/features/investments/units";
import { useAccounts, type Account } from "@/features/accounts/useAccounts";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { PasswordInput } from "@/shared/ui/PasswordInput";
import {
  krakenName,
  looksLikeSecret,
  pasted,
  useKrakenMutations,
  type JobRun,
  type KrakenConnected,
} from "./kraken";
import { KRAKEN_KEY_TARGET } from "./krakenGuide/steps";

/** The Kraken account a key was put on, and its sync, queued. */
export type Rekeyed = Pick<Account, "id" | "display_name">;

type Props = {
  /** Goes back to what was there (the line's buttons, Add another key); Escape does it too.
   *  None when there is no key at all: there is nothing to go back to. */
  onCancel?: () => void;
  /** A key went onto an account already there: the one being replaced, or one the pasted key
   *  turned out to (or may) belong to (Rulings 110, 114). */
  onReplaced: (account: Rekeyed, run: JobRun) => void;
  /** The card's read-only line, which says what the key can do. */
  describedBy?: string;
  /** Focus the API key field once mounted: the form was opened by a click or a link. */
  autoFocus?: boolean;
  /** Each time this changes (from 0), bring the form to the middle of the screen and focus
   *  its API key field: a link (`?replaceKey=`, `?kraken=connect`) asked for it. */
  revealRequest?: number;
  /** Told whenever the form starts or stops holding something that would be lost if it went
   *  (a typed or pasted part, a question it asks, a request on its way): the card keeps
   *  what could swap it out waiting meanwhile. */
  onDirtyChange?: (dirty: boolean) => void;
} & (
  | { mode: "connect"; onConnected: (out: KrakenConnected) => void }
  | {
      mode: "replace";
      account: Account;
      /** A disconnected account's key put back: "Connect again", not "Replace key". */
      again?: boolean;
    }
);

/** A Kraken account of the household's the pasted key is (or may be) for. */
type Twin = { id: string; name: string; connected: boolean };

type Refusal = {
  message: string;
  /** The key is of no use any more (Kraken refused it, another account has it): drop it. */
  clear: boolean;
  /** Accounts to put the key on instead: a disconnected account's own key (Ruling 110), or
   *  the accounts it may be for (Ruling 114), closest first. */
  twins?: Twin[];
  /** A question, not an error (Ruling 114): it may also be another Kraken account. */
  question?: boolean;
};

/** The accounts a `maybe_same` refusal names, as sent; none when malformed. */
function twinsOf(value: unknown): Twin[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((a: unknown) => {
    if (typeof a !== "object" || a === null) return [];
    const { account_id, account_name, connected } = a as Record<
      string,
      unknown
    >;
    return typeof account_id === "string" && typeof account_name === "string"
      ? [{ id: account_id, name: account_name, connected: connected === true }]
      : [];
  });
}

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
      twins: [{ id: twinId, name: twinName, connected: false }],
    };
  if (reason === "maybe_same")
    return {
      message: errorMessage(err, t),
      clear: false,
      twins: twinsOf(err.extensions.accounts),
      question: true,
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
 * Connect Kraken with a read-only key, or put a new key on a Kraken account (`mode="replace"`),
 * inline on the Kraken card (Admin → Integrations), as every other key there is typed into its
 * card. Two secret fields; no name to choose (the account is "Kraken", renamed in its settings
 * like any other). Errors wait for blur or submit. A refusal stays in the form with the next
 * step: a key Kraken refused (or another account has) is cleared, any other keeps what was
 * pasted, since Kraken shows the private key once; a key that is a disconnected account's own
 * offers to connect that account again with it, and one that may be an account's already
 * there (Ruling 114) asks: put it on that account, or connect it as another Kraken account
 * (`another`). Mount it only while open: closing drops both values with it, and the mutations
 * keep none (`gcTime: 0`, reset when a key is dropped). Focus moves into it only when asked
 * (`autoFocus`, `revealRequest`): the form shown while there is no key never takes it on load.
 */
export function KrakenKeyForm(props: Props) {
  const { onCancel, describedBy, autoFocus, revealRequest, onDirtyChange } =
    props;
  const replacing = props.mode === "replace";
  const again = props.mode === "replace" && !!props.again;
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
  // wrong. A field merely passed through says nothing yet.
  const [shown, setShown] = useState({ key: false, secret: false });
  const edited = useRef({ key: false, secret: false });
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const secretRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const answerRef = useRef<HTMLButtonElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (autoFocus) keyRef.current?.focus();
    // Once, when opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!revealRequest) return;
    // Two frames on, once the card's layout has settled (its lines and the form in place).
    let id = requestAnimationFrame(() => {
      id = requestAnimationFrame(() => {
        formRef.current?.scrollIntoView?.({ block: "center" });
        keyRef.current?.focus({ preventScroll: true });
      });
    });
    return () => cancelAnimationFrame(id);
  }, [revealRequest]);

  const busy = connect.isPending || replace.isPending;
  const dirty = !!key || !!secret || !!refusal || busy;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  // Gone (its key connected, or the card swapped it out): it holds nothing any more.
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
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
      } else await connectNew(false);
    } catch (err) {
      refused(err);
    }
  }

  /** Connect as a new account; `another` once the person said it isn't one of theirs. */
  async function connectNew(another: boolean) {
    if (props.mode !== "connect") return;
    const out = await connect.mutateAsync({
      display_name: krakenName(accounts),
      key,
      secret,
      another,
    });
    props.onConnected(out);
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
    } else {
      // Connect would only say it again: the first answer takes the keyboard, if any.
      focusLater(r.twins?.length || r.question ? answerRef : submitRef);
      // A long page may have scrolled the alert (and its answers) out of view.
      setTimeout(() =>
        alertRef.current?.scrollIntoView?.({ block: "nearest" }),
      );
    }
  }

  /** Put the pasted key on an account already there (Rulings 110, 114): a disconnected one
   *  connects again, a connected one takes it as its new key; history kept, no second paste. */
  async function putOn(twin: Twin) {
    setRefusal(null);
    try {
      const run = await replace.mutateAsync({ id: twin.id, key, secret });
      props.onReplaced({ id: twin.id, display_name: twin.name }, run);
    } catch (err) {
      refused(err);
    }
  }

  /** The person says the key is for another Kraken account (Ruling 114). */
  async function connectAnother() {
    setRefusal(null);
    try {
      await connectNew(true);
    } catch (err) {
      refused(err);
    }
  }

  const label = again
    ? t("accounts.kraken.dialog.connectAgainTitle", {
        name: props.account.display_name,
      })
    : props.mode === "replace"
      ? t("accounts.kraken.dialog.replaceTitle", {
          name: props.account.display_name,
        })
      : t("accounts.kraken.dialog.title");

  // Escape goes back, as Cancel does: only while there is a Cancel, and not mid-request.
  function onKeyDown(e: KeyboardEvent<HTMLFormElement>) {
    if (e.key !== "Escape" || !onCancel || busy) return;
    e.preventDefault();
    onCancel();
  }

  const primary = busy
    ? t(
        replacing
          ? "accounts.kraken.dialog.replaceBusy"
          : "accounts.kraken.dialog.submitBusy",
      )
    : again
      ? t("accounts.kraken.connectAgain")
      : replacing
        ? t("accounts.kraken.dialog.replace")
        : t("accounts.kraken.dialog.submit");

  return (
    <form
      ref={formRef}
      className="flex flex-col gap-4"
      aria-label={label}
      aria-describedby={describedBy}
      aria-busy={busy || undefined}
      noValidate
      onSubmit={(e) => void submit(e)}
      onKeyDown={onKeyDown}
    >
      {/* Capped like every other card's inputs; the actions row spans the column. */}
      <div className="flex w-full max-w-xl flex-col gap-4">
        <SecretField
          ref={keyRef}
          // Where the guide's "Go to the key field" lands.
          guideTarget={KRAKEN_KEY_TARGET}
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
        <div ref={alertRef}>
          <Alert
            // A question is a warning, not an error: nothing failed yet.
            tone={refusal.question ? "warning" : "danger"}
            role="alert"
            action={
              (refusal.twins?.length || refusal.question) && (
                // Secondary, all of them: the form's one primary stays its own.
                <div className="flex flex-wrap gap-2">
                  {refusal.twins?.map((twin, i) => (
                    <Button
                      key={twin.id}
                      ref={i === 0 ? answerRef : undefined}
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void putOn(twin)}
                    >
                      {twin.connected
                        ? t("accounts.kraken.dialog.replaceOn", {
                            name: twin.name,
                          })
                        : t("accounts.kraken.dialog.connectTwin", {
                            name: twin.name,
                          })}
                    </Button>
                  ))}
                  {refusal.question && (
                    <Button
                      ref={refusal.twins?.length ? undefined : answerRef}
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void connectAnother()}
                    >
                      {t("accounts.kraken.dialog.another")}
                    </Button>
                  )}
                </div>
              )
            }
          >
            {refusal.message}
          </Alert>
        </div>
      )}

      <div className="mt-auto flex flex-wrap justify-end gap-2">
        {/* Cancel on the left, the primary on the right (the owner's rule). */}
        {onCancel && (
          <Button
            type="button"
            variant="secondary"
            className="mr-auto"
            disabled={busy}
            onClick={onCancel}
          >
            {t("common.cancel")}
          </Button>
        )}
        <Button
          ref={submitRef}
          type="submit"
          loading={busy}
          disabled={!canSubmit}
        >
          {primary}
        </Button>
      </div>
    </form>
  );
}

/** One part of the key: masked, never offered to a password manager as a login, never
 *  corrected or capitalised, and kept free of the whitespace a selection copy adds. */
const SecretField = forwardRef<
  HTMLInputElement,
  {
    label: string;
    /** `data-guide-target` on the input. */
    guideTarget?: string;
    eyeLabels: { show: string; hide: string };
    value: string;
    error?: string;
    disabled: boolean;
    onChange: (value: string) => void;
    onBlur: () => void;
  }
>(function SecretField(
  { label, guideTarget, eyeLabels, value, error, disabled, onChange, onBlur },
  ref,
) {
  return (
    <PasswordInput
      ref={ref}
      data-guide-target={guideTarget}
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
