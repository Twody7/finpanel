import { useEffect, type ReactNode } from "react";
import { useSession, useSetupStatus } from "@/features/auth/useSession";
import { useNavigateFn } from "./navigate";

export function AuthGuard({
  pathname,
  children,
}: {
  pathname: string;
  children: ReactNode;
}) {
  const { data, isPending } = useSession();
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
    if (settling) return;
    if (needsBootstrap) navigate({ to: "/setup" });
    else if (data === null) navigate({ to: "/login" });
    else if (needsSetup) navigate({ to: "/setup" });
  }, [data, settling, needsBootstrap, needsSetup, navigate]);
  if (settling || data === null || needsSetup) return null;
  return <>{children}</>;
}
