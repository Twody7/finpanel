import { lazy, Suspense, useState, type ReactNode } from "react";
import { Delayed } from "@/shared/ui/Delayed";
import { Skeleton } from "@/shared/ui/Skeleton";
import { mustFinishSignIn, useSession, useSignInWatch } from "./useSession";

// On demand: it carries the password-strength dictionaries, which stay out of the main bundle.
const FinishSignIn = lazy(() =>
  import("./FinishSignIn").then((m) => ({ default: m.FinishSignIn })),
);

/**
 * The first sign-in's screens (a new password, then 2FA) in place of everything below,
 * whatever the path, for a session that hasn't finished signing in. Mounted above the
 * signed-in shell (SessionGate) and around the setup wizard (`inSetup`), where it steps aside
 * while setup isn't completed for the account that made it: the wizard's Account step sets up
 * 2FA itself. Never for a temporary password: the wizard has no step to replace one, and
 * every read past 2FA would be refused until it is.
 *
 * Once shown, it stays until the person opens finpanel: confirming 2FA turns it on in the
 * session at once, and the recovery codes must stay on screen until they are saved. Signing
 * out (or the sign-in running out) ends it.
 */
export function FinishSignInGate({
  inSetup = false,
  children,
}: {
  inSetup?: boolean;
  children: ReactNode;
}) {
  useSignInWatch();
  const user = useSession().data?.user;
  const wizardSetsUp2fa =
    inSetup && !user?.setup_completed && !user?.must_change_password;
  const due = !!user && mustFinishSignIn(user) && !wizardSetsUp2fa;
  const [shown, setShown] = useState(false);
  // Derived during render, so the page behind never paints for a frame first.
  if (due && !shown) setShown(true);
  if (!user && shown) setShown(false);
  if (due || (shown && user))
    return (
      <Suspense
        fallback={
          <Delayed ms={300}>
            <div
              role="status"
              aria-busy="true"
              className="flex min-h-screen items-center justify-center bg-background px-4"
            >
              <Skeleton className="h-96 w-full max-w-md rounded-lg" />
            </div>
          </Delayed>
        }
      >
        <FinishSignIn onDone={() => setShown(false)} />
      </Suspense>
    );
  return <>{children}</>;
}
