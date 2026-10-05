import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RefreshCw, ServerOff } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { Delayed } from "@/shared/ui/Delayed";
import { Skeleton } from "@/shared/ui/Skeleton";
import { EmptyState } from "@/shared/ui/EmptyState";
import { PAGE } from "@/shared/ui/PageHeader";
import { useSession, useSetupStatus } from "@/features/auth/useSession";
import { useNavigateFn } from "./navigate";

export function AuthGuard({
  pathname,
  children,
}: {
  pathname: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const session = useSession();
  const { data, isPending, isError } = session;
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
    if (settling || isError) return;
    if (needsBootstrap) navigate({ to: "/setup" });
    else if (data === null) navigate({ to: "/login" });
    else if (needsSetup) navigate({ to: "/setup" });
  }, [data, settling, isError, needsBootstrap, needsSetup, navigate]);
  // A session query that failed for any reason other than "not signed in" (a 401 resolves to
  // null) means the server is unreachable or broken. Say so instead of falling through to
  // children that would then render against no session at all.
  if (isError) {
    return (
      <section className={PAGE}>
        <EmptyState
          titleAs="h1"
          icon={<ServerOff />}
          title={t("errors.offlineTitle")}
          body={t("errors.offlineBody")}
          action={
            <Button
              icon={<RefreshCw aria-hidden="true" className="h-4 w-4" />}
              onClick={() => void session.refetch()}
            >
              {t("errors.retry")}
            </Button>
          }
        />
      </section>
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
