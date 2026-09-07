import { useEffect, type ReactNode } from "react";
import { useSession } from "@/features/auth/useSession";
import { useNavigateFn } from "./navigate";

export function AuthGuard({
  pathname,
  children,
}: {
  pathname: string;
  children: ReactNode;
}) {
  const { data, isPending } = useSession();
  const navigate = useNavigateFn();
  const needsSetup =
    !!data &&
    !data.user.setup_completed &&
    !pathname.startsWith("/setup") &&
    !pathname.startsWith("/admin");
  useEffect(() => {
    if (isPending) return;
    if (data === null) navigate({ to: "/login" });
    else if (needsSetup) navigate({ to: "/setup" });
  }, [data, isPending, needsSetup, navigate]);
  if (isPending || data === null || needsSetup) return null;
  return <>{children}</>;
}
