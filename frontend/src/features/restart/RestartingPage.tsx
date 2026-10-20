import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { useSearch } from "@tanstack/react-router";
import { AppLink } from "@/app/AppLink";
import { useNavigateFn } from "@/app/navigate";
import { useDocumentTitle } from "@/app/useDocumentTitle";
import { api } from "@/shared/api/client";
import { isApiError } from "@/shared/api/errors";
import { formatRelative } from "@/shared/format";
import { useNow } from "@/shared/useNow";
import { Alert } from "@/shared/ui/Alert";
import { AnimatedLogo } from "@/shared/ui/AnimatedLogo";
import { Spinner, buttonClass } from "@/shared/ui/Button";
import { Card } from "@/shared/ui/Card";
import { CopyValue } from "@/shared/ui/CopyValue";
import { ThemeToggle } from "@/shared/ui/ThemeToggle";
import { RESTART_COMMAND } from "./command";
import { validateRestartingSearch, type RestartingSearch } from "./search";

const POLL_MS = 2000;
const MINUTE_MS = 60_000;
// Without a new process by then, finpanel isn't restarting by itself (not under Docker, or a
// process that didn't exit): say how to restart it, and keep polling.
const SLOW_MS = 2 * MINUTE_MS;
// A lost answer's restore has nginx's 600 s, plus a minute, to end.
const DEADLINE_MS = 11 * MINUTE_MS;
// Admin's check reads the session once a minute: that keeps it from timing out on its own, so
// a 401 soon after a 200 can only be the restore dropping every session.
const SESSION_EVERY_MS = MINUTE_MS;
const SESSION_RECENT_MS = 90_000;

/** The URL's state, plus the outcomes the page works out from time and answers. */
type View = RestartingSearch["state"] | "slow" | "finish" | "notRestored";

const TITLE: Record<View, string> = {
  restarting: "restarting.title",
  finishing: "restarting.title",
  required: "restarting.required.title",
  check: "restarting.check.title",
  slow: "restarting.slow.title",
  finish: "restarting.finish.title",
  notRestored: "restarting.notRestored.title",
};

// A new title is focused and announced: these are reached by waiting, not by a click.
const ANNOUNCED = new Set<View>(["slow", "finish", "notRestored"]);
// Nothing is known yet (check), or the data is as it was (notRestored): no old-machine note.
const OLD_MACHINE = new Set<View>([
  "restarting",
  "finishing",
  "slow",
  "required",
  "finish",
]);

type Answer = "yes" | "no" | "unknown";

/** Whether this finpanel has a login now: the setup's sign that the backup went in. */
async function setupDone(): Promise<Answer | null> {
  try {
    const r = await api.GET("/setup/status", { cache: "no-store" });
    return r.data ? (r.data.needs_bootstrap ? "no" : "yes") : null;
  } catch {
    return null;
  }
}

/** The session's state: signed in, gone (401), or no answer. */
async function sessionState(): Promise<"ok" | "gone" | null> {
  try {
    await api.GET("/auth/session", { cache: "no-store" });
    return "ok";
  } catch (err) {
    return isApiError(err) && err.status === 401 ? "gone" : null;
  }
}

function Command() {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2">
      <CopyValue
        value={RESTART_COMMAND}
        copyLabel={t("restarting.copyCommand")}
      />
      <p className="text-sm text-text-muted">{t("restarting.notDocker")}</p>
    </div>
  );
}

/**
 * After a restore, until sign-in. It polls `GET /ready` every 2 s (and at once when the tab
 * comes back into view) for a `boot_id` other than the one before the restore: finpanel is
 * back on the restored data. There is no retry button: the old process refuses every restore
 * until it is gone. Public: the old session went with the old database.
 */
export function Restarting({ search }: { search: RestartingSearch }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigateFn();
  const [view, setView] = useState<View>(search.state);
  const [announcement, setAnnouncement] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const startedAt = useRef(Date.now());
  const viewNow = useRef(view);
  viewNow.current = view;
  const now = useNow(view === "check" || view === "slow" ? 1000 : null);
  useDocumentTitle(t("restarting.documentTitle"));

  // The page opens on its title; a title reached by waiting is focused and said again.
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) {
      firstView.current = false;
      heading.current?.focus();
      return;
    }
    if (!ANNOUNCED.has(view)) return;
    heading.current?.focus();
    setAnnouncement(t(TITLE[view]));
  }, [view, t]);

  const { state, boot, via, since, from } = search;
  useEffect(() => {
    let live = true;
    let inFlight = false;
    const started = startedAt.current;
    const deadline = (since ?? started) + DEADLINE_MS;
    const stop = () => {
      live = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
    const back = () => {
      stop();
      setAnnouncement(t("restarting.announce.back"));
      // Everything cached belongs to the database that was replaced.
      qc.clear();
      navigate({ to: "/login", search: { restored: 1 }, replace: true });
    };
    // The outcome can't be read (no session seen since this page opened): sign-in, without
    // claiming the backup was restored.
    const signIn = () => {
      stop();
      setAnnouncement(t("restarting.announce.back"));
      qc.clear();
      navigate({ to: "/login", replace: true });
    };
    let sessionOkAt: number | null = null;
    let sessionDropped = false;
    let sessionReadAt = -Infinity;
    const readSession = async () => {
      sessionReadAt = Date.now();
      const r = await sessionState();
      if (r === "ok") sessionOkAt = Date.now();
      else if (
        r === "gone" &&
        sessionOkAt !== null &&
        Date.now() - sessionOkAt <= SESSION_RECENT_MS
      )
        sessionDropped = true;
      return r;
    };
    /** Whether the data was replaced, without the old process's word for it. */
    const replaced = async (): Promise<Answer | null> => {
      if (via === "setup") return setupDone();
      if (sessionDropped) return "yes";
      const r = await readSession();
      if (r === null) return null;
      if (r === "ok") return "no";
      return sessionDropped ? "yes" : "unknown";
    };
    /** check: decide from the answers once something is known. */
    const decide = async (onReplaced: () => void) => {
      const answer = await replaced();
      if (!live || answer === null) return;
      if (answer === "yes") onReplaced();
      else if (answer === "unknown") signIn();
      else {
        stop();
        setView("notRestored");
      }
    };
    const tick = async () => {
      if (inFlight || !live) return;
      inFlight = true;
      try {
        let current: string | null = null;
        try {
          const r = await api.GET("/ready", { cache: "no-store" });
          current = r.data?.boot_id ?? null;
        } catch {
          current = null; // a 502 while it restarts, or no network: keep waiting
        }
        if (!live) return;
        const isNew = current !== null && current !== boot;
        const elapsed = Date.now();
        if (state !== "check") {
          if (isNew) back();
          else if (
            (state === "restarting" || state === "finishing") &&
            elapsed - started >= SLOW_MS
          )
            setView("slow");
          return;
        }
        if (via === "admin" && elapsed - sessionReadAt >= SESSION_EVERY_MS) {
          await readSession();
          if (!live) return;
        }
        if (isNew) await decide(back);
        else if (current !== null && elapsed > deadline) {
          // Still the old process, past any restore's end: decided once, then waited on.
          if (viewNow.current === "finish") return;
          // Even when waiting on a restore that was already running: it may have been
          // refused. Only a session dropped while watched says the data was replaced; a
          // live one gets notRestored, with how to free a restore stuck before its restart.
          await decide(() => setView("finish"));
        } else if (current === null && elapsed > deadline + SLOW_MS)
          setView("slow");
      } finally {
        inFlight = false;
      }
    };
    // A hidden tab is throttled, and the person comes back from their terminal.
    const onVisible = () => {
      if (document.visibilityState === "visible") void tick();
    };
    const timer = window.setInterval(() => void tick(), POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return stop;
  }, [state, boot, via, since, navigate, qc, t]);

  // Since the page opened, or for a lost answer, since the upload ended.
  const waitedFrom =
    state === "check" ? (since ?? startedAt.current) : startedAt.current;
  const minutes = Math.max(
    2,
    Math.floor((now.getTime() - waitedFrom) / MINUTE_MS),
  );
  const status = (text: string, extra?: string) => (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-text-muted">
      <Spinner />
      <span>{text}</span>
      {extra && <span className="tabular-nums">· {extra}</span>}
    </p>
  );

  let body;
  if (view === "restarting" || view === "finishing") {
    body = (
      <>
        <p className="max-w-prose text-sm text-text">
          {t(view === "finishing" ? "restarting.finishing" : "restarting.body")}
        </p>
        {status(t("restarting.waiting"))}
      </>
    );
  } else if (view === "slow") {
    body = (
      <>
        <p className="max-w-prose text-sm text-text">
          {t("restarting.slow.body", { count: minutes })}
        </p>
        <Command />
        {status(t("restarting.waiting"))}
      </>
    );
  } else if (view === "required") {
    const source = search.source ?? "env";
    body = (
      <>
        <p className="max-w-prose text-sm text-text">
          {t(`restarting.required.lead.${source}`)}
        </p>
        <ol className="flex list-decimal flex-col gap-3 pl-5 text-sm text-text marker:text-text-muted">
          <li>{t(`restarting.required.step1.${source}`)}</li>
          <li>
            <div className="flex flex-col gap-2">
              <span>{t("restarting.required.step2")}</span>
              <Command />
            </div>
          </li>
          <li>{t("restarting.required.step3")}</li>
        </ol>
        <Alert tone="warning">{t("restarting.required.paused")}</Alert>
        {status(t("restarting.required.waiting"))}
      </>
    );
  } else if (view === "check") {
    body = (
      <>
        <p className="max-w-prose text-sm text-text">
          {t("restarting.check.body")}
        </p>
        {status(
          t("restarting.check.waiting"),
          t("jobs.active.running", {
            when: formatRelative(
              new Date(since ?? startedAt.current).toISOString(),
              i18n.language,
              now,
            ),
          }),
        )}
      </>
    );
  } else if (view === "finish") {
    body = (
      <>
        <p className="max-w-prose text-sm text-text">
          {t("restarting.finish.body")}
        </p>
        <Command />
        {status(t("restarting.required.waiting"))}
      </>
    );
  } else {
    body = (
      <>
        <p className="max-w-prose text-sm text-text">
          {t("restarting.notRestored.body")}
        </p>
        {from === "running" && (
          // A restore whose restart never came keeps refusing others as "running".
          <div className="flex flex-col gap-2">
            <p className="max-w-prose text-sm text-text">
              {t("restarting.notRestored.stillRunning")}
            </p>
            <Command />
          </div>
        )}
        <div className="flex justify-end">
          <AppLink
            to={via === "setup" ? "/setup" : "/admin/backups"}
            className={buttonClass("primary")}
          >
            {t(
              via === "setup"
                ? "restarting.notRestored.backSetup"
                : "restarting.notRestored.backAdmin",
            )}
          </AppLink>
        </div>
      </>
    );
  }

  return (
    // The sign-in page's shell: this is the way back to signing in.
    <main
      id="content"
      tabIndex={-1}
      className="relative flex min-h-screen flex-col items-center justify-center bg-background px-4 py-16"
    >
      <div className="absolute right-4 top-4">
        <ThemeToggle compact />
      </div>
      <AnimatedLogo className="mb-8 h-20 sm:h-24" />
      <Card padded={false} className="w-full max-w-lg p-6 sm:p-8">
        <div className="flex flex-col gap-4">
          <h1
            ref={heading}
            tabIndex={-1}
            className="text-2xl font-semibold tracking-tight text-text"
          >
            {t(TITLE[view])}
          </h1>
          {body}
          {OLD_MACHINE.has(view) && (
            <p className="border-t border-border pt-4 text-sm text-text-muted">
              {t("restarting.oldMachine")}
            </p>
          )}
        </div>
      </Card>
      {/* Mounted from the first render, so each change is announced. */}
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
    </main>
  );
}

/** The `/restarting` route. */
export function RestartingPage() {
  const raw = useSearch({ strict: false }) as Record<string, unknown>;
  return <Restarting search={validateRestartingSearch(raw)} />;
}
