import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Hourglass, RefreshCw, ServerOff } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Logo } from "@/shared/ui/Logo";
import { isApiError } from "@/shared/api/errors";
import { failedToLoad, useSession } from "@/features/auth/useSession";
import { FinishSignInGate } from "@/features/auth/FinishSignInGate";
import { useDocumentTitle } from "./useDocumentTitle";
import { AuthGuard } from "./AuthGuard";

type Kind = "tooMany" | "unreachable" | "failed";

/** No answer, or nginx's answer while the api is down or restarting: finpanel isn't there.
 *  Any other status means it answered, so "can't connect" would be untrue. */
function kindOf(error: unknown): Kind {
  if (!isApiError(error)) return "unreachable";
  if (error.status === 429) return "tooMany";
  return [502, 503, 504].includes(error.status) ? "unreachable" : "failed";
}

/** Seconds a 429 asked to wait (at least 1, so a 0 or a date already past can't loop), or
 *  null when it isn't one or named no time. */
function waitOf(error: unknown): number | null {
  return isApiError(error) && error.status === 429 && error.retryAfter !== null
    ? Math.max(1, error.retryAfter)
    : null;
}

const COPY = {
  tooMany: { icon: <Hourglass />, title: "errors.tooManyTitle" },
  unreachable: { icon: <ServerOff />, title: "errors.offlineTitle" },
  failed: { icon: <AlertTriangle />, title: "errors.title" },
} as const;

/**
 * The page shown when what every page needs first (the session, setup's status and household)
 * couldn't be read. Never a blank page. It replaces the whole shell, so like the crash page it
 * carries the logo. A 429 that names its wait tries again by itself once the wait is over; the
 * button tries at once.
 */
export function SessionUnavailable({
  error,
  retrying,
  onRetry,
}: {
  /** The failure; null while a retry is in flight (the last one shown stays). */
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  // Restarts with each new error, so a second 429 starts its own wait. While a retry is in
  // flight the query holds no error, so the last one keeps saying which case this is.
  const [wait, setWait] = useState({ error, left: waitOf(error) });
  if (error && wait.error !== error) setWait({ error, left: waitOf(error) });
  const { left } = wait;
  const kind = kindOf(wait.error);

  // The latest callback, so a parent's re-render doesn't restart the second being counted.
  const retry = useRef(onRetry);
  useEffect(() => {
    retry.current = onRetry;
  });
  useEffect(() => {
    if (left === null || retrying) return;
    if (left <= 0) {
      retry.current();
      return;
    }
    const id = setTimeout(
      () => setWait((w) => ({ ...w, left: (w.left ?? 1) - 1 })),
      1000,
    );
    return () => clearTimeout(id);
  }, [left, retrying]);

  // Focus on what happened: when the page shows, and again when a retry fails while focus had
  // dropped to the page (the button it was on turned disabled). Never taken from elsewhere.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const wasRetrying = useRef(retrying);
  useEffect(() => {
    const active = document.activeElement;
    if (
      wasRetrying.current &&
      !retrying &&
      (active === null || active === document.body)
    )
      heading.current?.focus();
    wasRetrying.current = retrying;
  }, [retrying]);

  const title = t(COPY[kind].title);
  useDocumentTitle(title);
  const body =
    kind === "unreachable"
      ? t("errors.offlineBody")
      : kind === "failed"
        ? t("errors.failedBody")
        : retrying
          ? t("errors.retrying")
          : left === null
            ? t("errors.tooManyLater")
            : left > 60
              ? t("errors.tooManyRetryInMin", { count: Math.ceil(left / 60) })
              : t("errors.tooManyRetryIn", { count: Math.max(left, 1) });

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-lg flex-col justify-center gap-8 px-4 py-12">
      <div className="flex justify-center">
        <Logo className="h-16 sm:h-20" />
      </div>
      <EmptyState
        titleAs="h1"
        titleRef={heading}
        icon={COPY[kind].icon}
        title={title}
        body={body}
        bodyClassName="tabular-nums"
        action={
          <Button
            loading={retrying}
            icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />}
            onClick={onRetry}
          >
            {t("errors.retry")}
          </Button>
        }
      />
    </main>
  );
}

/**
 * Above the signed-in shell (router.tsx): while the session can't be read, the page saying so
 * stands alone, without a sidebar that has no one signed in to show. So do the first sign-in's
 * screens, for a session that hasn't finished signing in: the shell's own reads would all be
 * refused. And until someone is known to be signed in (still reading, or signed out), the
 * shell waits: its sidebar, bell and menu would each ask the API for something only to be
 * refused, a row of 401s in the console before sign-in opens. AuthGuard alone decides where
 * a signed-out visit goes and shows the loading outline meanwhile.
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const session = useSession();
  const { refetch } = session;
  if (failedToLoad(session))
    return (
      <SessionUnavailable
        error={session.error}
        retrying={session.isFetching}
        onRetry={() => void refetch()}
      />
    );
  if (!session.data)
    return <AuthGuard pathname={window.location.pathname}>{null}</AuthGuard>;
  return <FinishSignInGate>{children}</FinishSignInGate>;
}
