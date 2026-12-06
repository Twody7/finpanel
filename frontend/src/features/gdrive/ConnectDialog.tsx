import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Button, Spinner, buttonClass } from "@/shared/ui/Button";
import { CopyValue } from "@/shared/ui/CopyValue";
import { Dialog } from "@/shared/ui/Dialog";
import { Input } from "@/shared/ui/Input";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { isHttpsUrl } from "@/shared/url";
import {
  usePollConnect,
  useStartConnect,
  type ConnectStart,
} from "./useGdrive";

export type ConnectResult = "connected" | "cancelled";

type Props = {
  /** "connect" asks for the folder's name first; "reconnect" keeps the stored folder. */
  mode: "connect" | "reconnect";
  /** The default name (connect) or the stored one (reconnect). */
  folderName: string;
  /** Why a Reconnect is needed, when the Backups status knows. */
  problem?: "revoked" | "folder_missing";
  /** Every close says whether the connection was made; once it is, every close does. */
  onClose: (result: ConnectResult) => void;
};

type Phase =
  | { kind: "intro" }
  | { kind: "waiting"; code: ConnectStart; expiresAt: number }
  | { kind: "connected"; sentence: string }
  | { kind: "ended"; message: string };

const MINUTE = 60_000;

/**
 * A poll answered with these, or not answered at all, says nothing about the code: finpanel
 * was restarting or busy (503, 504), asked to slow down (429), or Google was out of reach
 * (502). The code still works, so the dialog keeps it and keeps checking.
 */
const TRANSIENT = new Set([429, 502, 503, 504]);

/** What the server accepts: 1 to 100 characters once trimmed, none of them a control. */
export function folderNameOk(value: string): boolean {
  const chars = [...value.trim()];
  return (
    chars.length >= 1 &&
    chars.length <= 100 &&
    !chars.some((c) => {
      const n = c.charCodeAt(0);
      return n < 32 || n === 127;
    })
  );
}

/** Google's device page as a person would type it: "google.com/device". */
const shortUrl = (url: string) =>
  url.replace(/^https?:\/\//, "").replace(/^www\./, "");

/**
 * Google's device flow. The card mounts this only while it is open, so every opening starts
 * fresh, and every request starts from a click (Continue, Start again): nothing is asked of
 * Google before the person has chosen. The code is polled at the interval Google sets (longer
 * after "slow down"), at once when the page becomes visible again, and one poll at a time.
 * Times are only ever seconds from now, measured on this device.
 */
export function ConnectDialog({ mode, folderName, problem, onClose }: Props) {
  const { t } = useTranslation();
  const { mutateAsync: requestCode } = useStartConnect();
  const { mutateAsync: pollOnce } = usePollConnect();
  const [phase, setPhase] = useState<Phase>({ kind: "intro" });
  const [name, setName] = useState(folderName);
  const [nameError, setNameError] = useState<string>();
  const [starting, setStarting] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [hiccup, setHiccup] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  // Bumped after each answered poll: re-arms the next one.
  const [polled, setPolled] = useState(0);
  // The name the flow runs with; Start again reuses it.
  const chosen = useRef(folderName);
  const delay = useRef(5);
  // No poll before this time (a 429's Retry-After), visible page or not.
  const notBefore = useRef(0);
  const inFlight = useRef(false);
  const alive = useRef(true);
  const formId = useId();
  const fieldRef = useRef<HTMLInputElement>(null);
  const continueRef = useRef<HTMLButtonElement>(null);
  const copyRef = useRef<HTMLButtonElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const againRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The field has focus on open (Dialog's initialFocus): caret at the end, nothing selected.
  useLayoutEffect(() => {
    const el = fieldRef.current;
    if (el) el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  async function begin() {
    setStarting(true);
    setAnnouncement(t("gdrive.connect.starting"));
    try {
      const code = await requestCode(chosen.current);
      if (!alive.current) return;
      const at = Date.now();
      delay.current = code.interval;
      setHiccup(false);
      setNow(at);
      setPhase({
        kind: "waiting",
        code,
        expiresAt: at + code.expires_in * 1000,
      });
      setAnnouncement(t("gdrive.connect.codeReady", { code: code.user_code }));
    } catch (err) {
      if (!alive.current) return;
      setPhase({
        kind: "ended",
        message: isApiError(err)
          ? errorMessage(err, t)
          : t("gdrive.connect.offline"),
      });
      setAnnouncement("");
    } finally {
      if (alive.current) setStarting(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (starting) return;
    if (!folderNameOk(name)) {
      setNameError(t("gdrive.connect.folderInvalid"));
      fieldRef.current?.focus();
      return;
    }
    chosen.current = name.trim();
    void begin();
  }

  const waiting = phase.kind === "waiting" ? phase : null;

  // The polls. One timer per answer, re-armed by `polled`; a visible page polls at once.
  useEffect(() => {
    if (!waiting) return;
    const code = waiting.code;
    let timer: number | undefined;
    const arm = () => {
      window.clearTimeout(timer);
      const wait = Math.max(
        delay.current * 1000,
        notBefore.current - Date.now(),
      );
      timer = window.setTimeout(() => void check(), wait);
    };
    // Only the code this effect polls for may end the flow it belongs to.
    const end = (message: string) => {
      setPhase((p) =>
        p.kind === "waiting" && p.code === code
          ? { kind: "ended", message }
          : p,
      );
      setAnnouncement("");
    };
    async function check() {
      // A poll from before is still out (say, from a code that ran out): its end may re-arm
      // nothing, so this tick tries again rather than being lost.
      if (inFlight.current) return arm();
      inFlight.current = true;
      window.clearTimeout(timer);
      try {
        const r = await pollOnce();
        if (!alive.current) return;
        if (r.state === "connected") {
          const folder = r.status.folder_name ?? chosen.current;
          const sentence = r.status.email
            ? t("gdrive.connect.connected", { email: r.status.email, folder })
            : t("gdrive.connect.connectedNoEmail", { folder });
          setPhase({ kind: "connected", sentence });
          setAnnouncement(sentence);
          return;
        }
        if (r.state === "denied") return end(t("gdrive.connect.denied"));
        if (r.state === "expired") return end(t("gdrive.connect.expired"));
        delay.current = r.interval;
        setHiccup(false);
      } catch (err) {
        if (!alive.current) return;
        if (isApiError(err) && !TRANSIENT.has(err.status))
          return end(errorMessage(err, t));
        if (isApiError(err) && err.status === 429 && err.retryAfter !== null)
          notBefore.current = Date.now() + err.retryAfter * 1000;
        setHiccup(true);
      } finally {
        inFlight.current = false;
      }
      setPolled((n) => n + 1);
    }
    arm();
    // A hidden tab's timers are throttled; the person comes back right after approving.
    const onVisible = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() >= notBefore.current
      )
        void check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [waiting, polled, pollOnce, t]);

  // The time left: updated as each minute runs out (never announced), and the end of the
  // flow when it reaches zero, without waiting for a poll.
  useEffect(() => {
    if (!waiting) return;
    const left = waiting.expiresAt - Date.now();
    if (left <= 0) {
      setPhase({ kind: "ended", message: t("gdrive.connect.expired") });
      setAnnouncement("");
      return;
    }
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      left % MINUTE || MINUTE,
    );
    return () => window.clearTimeout(timer);
  }, [waiting, now, t]);

  // Focus follows the phase: the button pressed is usually gone, and focus must never fall
  // to <body> inside a modal. The intro's focus is the Dialog's initialFocus.
  useEffect(() => {
    const target =
      phase.kind === "waiting"
        ? copyRef
        : phase.kind === "connected"
          ? doneRef
          : phase.kind === "ended"
            ? againRef
            : null;
    target?.current?.focus();
  }, [phase]);

  const cancel = () => onClose("cancelled");
  const wide = "w-full sm:w-auto";
  const left = waiting ? waiting.expiresAt - now : 0;

  return (
    <Dialog
      open
      onClose={() =>
        onClose(phase.kind === "connected" ? "connected" : "cancelled")
      }
      title={t(
        mode === "reconnect"
          ? "gdrive.connect.titleReconnect"
          : "gdrive.connect.title",
      )}
      size="md"
      initialFocus={mode === "connect" ? fieldRef : continueRef}
      // A stray click on the dimmed page must not throw away a code that may already be
      // approved in the other tab.
      dismissOnBackdrop={!starting && phase.kind !== "waiting"}
    >
      <div className="flex flex-col gap-4 text-sm">
        {phase.kind === "intro" &&
          (mode === "connect" ? (
            <form
              id={formId}
              noValidate
              onSubmit={submit}
              className="flex flex-col gap-4"
            >
              <p className="max-w-prose text-text">
                {t("gdrive.connect.folderIntro")}
              </p>
              <div className="w-full max-w-sm">
                <Input
                  ref={fieldRef}
                  label={t("gdrive.connect.folderLabel")}
                  hint={t("gdrive.connect.folderHint")}
                  value={name}
                  error={nameError}
                  readOnly={starting}
                  onChange={(e) => {
                    setName(e.target.value);
                    setNameError(undefined);
                  }}
                  onBlur={() => {
                    if (!folderNameOk(name))
                      setNameError(t("gdrive.connect.folderInvalid"));
                  }}
                />
              </div>
            </form>
          ) : (
            <p className="max-w-prose text-text">
              {t(
                problem === "folder_missing"
                  ? "gdrive.connect.reconnectFolderMissing"
                  : "gdrive.connect.reconnectIntro",
                { folder: folderName },
              )}
            </p>
          ))}
        {waiting && (
          <>
            <ol className="flex list-decimal flex-col gap-3 pl-5 text-text marker:text-text-muted">
              <li>
                <div className="flex flex-col gap-2">
                  {t("gdrive.connect.step1")}
                  <CopyValue
                    buttonRef={copyRef}
                    kind="display"
                    value={waiting.code.user_code}
                    copyLabel={t("gdrive.connect.copyLabel")}
                  />
                </div>
              </li>
              <li>{t("gdrive.connect.step2")}</li>
              <li>{t("gdrive.connect.step3")}</li>
            </ol>
            <p className="flex items-center gap-2 text-text">
              <Spinner />
              {t("gdrive.connect.waiting")}
            </p>
            <p className="text-xs text-text-muted">
              {left < MINUTE
                ? t("gdrive.connect.leftUnderMinute")
                : t("gdrive.connect.left", {
                    count: Math.ceil(left / MINUTE),
                  })}
            </p>
            <p className="text-xs text-text-muted">
              {t("gdrive.connect.elsewhere", {
                url: shortUrl(waiting.code.verification_url),
              })}
            </p>
            {hiccup && (
              <Alert tone="warning" role="status">
                {t("gdrive.connect.hiccup")}
              </Alert>
            )}
          </>
        )}
        {phase.kind === "connected" && (
          <Alert tone="success">{phase.sentence}</Alert>
        )}
        {phase.kind === "ended" && (
          <Alert tone="danger" role="alert">
            {phase.message}
          </Alert>
        )}
        {/* Mounted from the first render, so each change is announced. Errors are alerts. */}
        <p className="sr-only" aria-live="polite" aria-atomic="true">
          {announcement}
        </p>
        {/* Cancel or Close on the left, the phase's one primary on the right; on a phone the
            primary is on top and both are full width. */}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          {phase.kind === "connected" ? (
            <span aria-hidden="true" className="hidden sm:block" />
          ) : (
            <Button variant="secondary" className={wide} onClick={cancel}>
              {t(
                phase.kind === "ended"
                  ? "gdrive.connect.close"
                  : "common.cancel",
              )}
            </Button>
          )}
          {phase.kind === "intro" && (
            <Button
              ref={continueRef}
              className={wide}
              loading={starting}
              {...(mode === "connect"
                ? { type: "submit", form: formId }
                : { onClick: () => void begin() })}
            >
              {t("gdrive.connect.continue")}
            </Button>
          )}
          {/* Only Google's https page is ever linked (the server checks it too). */}
          {waiting && isHttpsUrl(waiting.code.verification_url) && (
            <a
              href={waiting.code.verification_url}
              target="_blank"
              rel="noopener noreferrer"
              className={`${buttonClass("primary")} ${wide}`}
            >
              {t("gdrive.connect.open")}
              <ExternalLink aria-hidden="true" className="h-4 w-4" />
              <span className="sr-only">{t("common.newTab")}</span>
            </a>
          )}
          {phase.kind === "connected" && (
            <Button
              ref={doneRef}
              className={wide}
              onClick={() => onClose("connected")}
            >
              {t("gdrive.connect.done")}
            </Button>
          )}
          {phase.kind === "ended" && (
            <Button
              ref={againRef}
              className={wide}
              loading={starting}
              onClick={() => void begin()}
            >
              {t("gdrive.connect.again")}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
