import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Delayed } from "@/shared/ui/Delayed";
import { Skeleton } from "@/shared/ui/Skeleton";
import { PAGE } from "@/shared/ui/PageHeader";
import {
  failedToLoad,
  useSession,
  useSetupStatus,
} from "@/features/auth/useSession";
import { useNavigateFn } from "./navigate";
import { SessionUnavailable } from "./SessionUnavailable";

export function AuthGuard({
  pathname,
  children,
}: {
  pathname: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const session = useSession();
  const { data, isPending } = session;
  const failed = failedToLoad(session);
  const setupStatus = useSetupStatus();
  const navigate = useNavigateFn();
  const needsSetup =
    !!data &&
    !data.user.setup_completed &&
    !pathname.startsWith("/setup") &&
    !pathname.startsWith("/admin");
  // A fresh, un-bootstrapped instance has no session yet: without this check, an anonymous
  // visitor to a protected route (e.g. "/") would be sent to /login with no account yet to
  // log into, instead of to the setup wizard that can create one.
  const needsBootstrap =
    data === null && setupStatus.data?.needs_bootstrap === true;
  const settling = isPending || (data === null && setupStatus.isPending);
  useEffect(() => {
    if (settling || failed) return;
    if (needsBootstrap) navigate({ to: "/setup" });
    else if (data === null) navigate({ to: "/login" });
    else if (needsSetup) navigate({ to: "/setup" });
  }, [data, settling, failed, needsBootstrap, needsSetup, navigate]);
  // A session query that failed for any reason other than "not signed in" (a 401 resolves to
  // null): too many requests, or finpanel didn't answer. Say so instead of falling through to
  // children that would then render against no session at all. In the app SessionGate, above
  // the shell, shows this first; a failed refetch of a loaded session keeps the page.
  if (failed) {
    return (
      <SessionUnavailable
        error={session.error}
        retrying={session.isFetching}
        onRetry={() => void session.refetch()}
      />
    );
  }
  // A slow session check shows the page's outline rather than an empty pane; a fast one
  // shows nothing at all, so there is no flash.
  if (settling)
    return (
      <Delayed ms={300}>
        <div role="status" aria-busy="true" className={PAGE}>
          <span className="sr-only">{t("common.loading")}</span>
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-28 rounded-lg" />
          <Skeleton className="h-64 rounded-lg" />
        </div>
      </Delayed>
    );
  if (data === null || needsSetup) return null;
  return <>{children}</>;
}
