import { useEffect, useRef, useState, type FormEvent, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { CopyValue } from "@/shared/ui/CopyValue";
import { Dialog } from "@/shared/ui/Dialog";
import { Input } from "@/shared/ui/Input";
import { PasswordInput } from "@/shared/ui/PasswordInput";
import { useToast } from "@/shared/ui/Toast";
import { isApiError, splitFieldErrors } from "@/shared/api/errors";
import { errorMessage } from "@/shared/api/errorMessage";
import { endsSignIn } from "@/features/auth/useSession";
import { usernameProblem } from "@/features/auth/username";
import {
  isWrongPassword,
  useAddPerson,
  useRemovePerson,
  useResetSignIn,
  type Person,
  type PersonAdded,
} from "./usePeople";

export type PersonAction =
  | { kind: "add" }
  | { kind: "reset"; person: Person }
  | { kind: "remove"; person: Person };

/** How the dialog ended: the caller puts focus back where it fits. */
export type PersonDialogEnd = "cancelled" | "issued" | "removed";

const USERNAME_MESSAGES = {
  tooShort: "setup.account.usernameTooShort",
  tooLong: "setup.account.usernameTooLong",
  chars: "setup.account.usernameChars",
} as const;

/**
 * Add person, Reset sign-in and Remove: each asks for your own password first (someone at a
 * signed-in browser must not quietly add themselves a sign-in). Add and Reset then show the
 * temporary password once, in the same dialog at the same width. Mounted only while open.
 */
export function PersonDialog({
  action,
  onClose,
}: {
  action: PersonAction;
  onClose: (end: PersonDialogEnd) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const add = useAddPerson();
  const reset = useResetSignIn();
  const remove = useRemovePerson();
  const pending = add.isPending || reset.isPending || remove.isPending;

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [usernameLeft, setUsernameLeft] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [usernameServer, setUsernameServer] = useState<string | null>(null);
  const [passwordServer, setPasswordServer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<PersonAdded | null>(null);

  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);

  // The temporary password replaces the form: focus moves to its Copy button.
  useEffect(() => {
    if (issued) copyRef.current?.focus();
  }, [issued]);

  const isAdd = action.kind === "add";
  const problem = isAdd ? usernameProblem(username) : null;
  const usernameError =
    usernameServer ??
    (problem && (usernameLeft || submitted)
      ? t(USERNAME_MESSAGES[problem])
      : undefined);
  const passwordError =
    passwordServer ??
    (submitted && !password ? t("people.passwordRequired") : undefined);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setSubmitted(true);
    setError(null);
    // The server answers an empty password with a 422: it is never sent.
    if (problem || !password) return;
    try {
      if (action.kind === "add") {
        setIssued(
          await add.mutateAsync({ username: username.trim(), password }),
        );
        setPassword("");
      } else if (action.kind === "reset") {
        setIssued(await reset.mutateAsync({ id: action.person.id, password }));
        setPassword("");
      } else {
        await remove.mutateAsync({ id: action.person.id, password });
        toast.push({
          kind: "success",
          message: t("people.removed", { username: action.person.username }),
        });
        onClose("removed");
      }
    } catch (err) {
      // The session is read again and decides what shows (sign-in, or its first steps).
      if (endsSignIn(err)) return;
      if (isWrongPassword(err)) {
        setPasswordServer(t("people.wrongPassword"));
        passwordRef.current?.focus();
        return;
      }
      if (isAdd) {
        const taken = isApiError(err) && err.status === 409;
        const { fields } = splitFieldErrors(err, ["username"]);
        const message = taken ? t("people.usernameTaken") : fields.username;
        if (message) {
          setUsernameServer(message);
          usernameRef.current?.focus();
          return;
        }
      }
      // A refusal with no field to sit under (yourself, the last person, a rate limit).
      setError(errorMessage(err, t));
    }
  }

  const name = action.kind === "add" ? "" : action.person.username;
  const title = issued
    ? t(isAdd ? "people.tempTitle" : "people.tempTitleReset", {
        username: issued.person.username,
      })
    : action.kind === "add"
      ? t("people.add")
      : action.kind === "reset"
        ? t("people.resetTitle", { username: name })
        : t("people.removeTitle", { username: name });

  // Once the password is on screen, Escape and ✕ act as Done, and a stray click on the
  // backdrop doesn't throw it away.
  const close = () => onClose(issued ? "issued" : "cancelled");

  return (
    <Dialog
      open
      onClose={close}
      title={title}
      size="md"
      initialFocus={isAdd ? usernameRef : passwordRef}
      closeDisabled={pending}
      dismissOnBackdrop={!issued}
    >
      {issued ? (
        <TemporaryPasswordPanel
          username={issued.person.username}
          password={issued.temporary_password}
          copyRef={copyRef}
          onDone={close}
        />
      ) : (
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          {action.kind !== "add" && (
            <p className="max-w-prose text-sm text-text">
              {t(
                action.kind === "reset"
                  ? "people.resetBody"
                  : "people.removeBody",
              )}
            </p>
          )}
          {isAdd && (
            <Input
              ref={usernameRef}
              label={t("people.username")}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={username}
              onChange={(e) => {
                setUsername(e.target.value);
                setUsernameServer(null);
              }}
              onBlur={() => setUsernameLeft(true)}
              error={usernameError}
            />
          )}
          <PasswordInput
            ref={passwordRef}
            label={t("people.yourPassword")}
            autoComplete="current-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              setPasswordServer(null);
            }}
            error={passwordError}
          />
          {error && (
            <Alert tone="danger" role="alert">
              {error}
            </Alert>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => onClose("cancelled")}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              variant={action.kind === "remove" ? "danger" : "primary"}
              loading={pending}
            >
              {t(
                action.kind === "add"
                  ? "people.add"
                  : action.kind === "reset"
                    ? "people.reset"
                    : "people.remove",
              )}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

/** The temporary password, shown once: Copy, one line saying to hand it over, Done. */
function TemporaryPasswordPanel({
  username,
  password,
  copyRef,
  onDone,
}: {
  username: string;
  password: string;
  copyRef: Ref<HTMLButtonElement>;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-4">
      <CopyValue
        kind="display"
        label={t("people.tempLabel")}
        value={password}
        copyLabel={t("people.tempCopy")}
        buttonRef={copyRef}
      />
      <p className="max-w-prose text-sm text-text">
        {t("people.tempBody", { username })}
      </p>
      <div className="flex justify-end">
        <Button onClick={onDone}>{t("people.done")}</Button>
      </div>
    </div>
  );
}
