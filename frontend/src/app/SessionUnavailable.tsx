import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Hourglass, RefreshCw, ServerOff } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Logo } from "@/shared/ui/Logo";
import { isApiError } from "@/shared/api/errors";
import { failedToLoad, useSession } from "@/features/auth/useSession";
import { useDocumentTitle } from "./useDocumentTitle";

/** Seconds a 429 asked to wait, or null when it isn't one or named no time. */
function waitOf(error: unknown): number | null {
  return isApiError(error) && error.status === 429 ? error.retryAfter : null;
}

/**
 * The page shown when what every page needs first (the session, setup's status) couldn't be
 * read: too many requests, or no answer. Never a blank page. It replaces the whole shell, so
 * like the crash page it carries the logo. A 429 that names its wait tries again by itself
 * once the wait is over; the button tries at once.
 */
export function SessionUnavailable({
  error,
  retrying,
  onRetry,
}: {
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const tooMany = isApiError(error) && error.status === 429;
  // Restarts with each new error, so a second 429 starts its own wait.
  const [wait, setWait] = useState({ error, left: waitOf(error) });
  if (wait.error !== error) setWait({ error, left: waitOf(error) });
  const { left } = wait;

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

  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  const title = t(tooMany ? "errors.tooManyTitle" : "errors.offlineTitle");
  useDocumentTitle(title);
  const body = !tooMany
    ? undefined
    : left !== null
      ? t("errors.tooManyRetryIn", { count: Math.max(left, 0) })
      : t("errors.tooManyLater");

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-lg flex-col justify-center gap-8 px-4 py-12">
      <div className="flex justify-center">
        <Logo className="h-16 sm:h-20" />
      </div>
      <EmptyState
        titleAs="h1"
        titleRef={heading}
        icon={tooMany ? <Hourglass /> : <ServerOff />}
        title={title}
        body={body}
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
 * stands alone, without a sidebar that has no one signed in to show.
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
  return <>{children}</>;
}
