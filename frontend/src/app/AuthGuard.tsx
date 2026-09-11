import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";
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
      <section className="p-6">
        <EmptyState
          titleAs="h1"
          title={t("errors.offlineTitle")}
          body={t("errors.offlineBody")}
          action={
            <Button onClick={() => void session.refetch()}>
              {t("errors.retry")}
            </Button>
          }
        />
      </section>
    );
  }
  if (settling || data === null || needsSetup) return null;
  return <>{children}</>;
}
