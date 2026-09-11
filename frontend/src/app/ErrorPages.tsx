import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";

/** Reachable from outside the router (the top-level error boundary), so it links with a
 *  plain anchor rather than a router <Link>. */
function BackHome() {
  const { t } = useTranslation();
  return (
    <Button onClick={() => window.location.assign("/")}>
      {t("errors.backHome")}
    </Button>
  );
}

/** TanStack Router's `defaultErrorComponent`: a route threw while loading or rendering.
 *  The router types `error` as `unknown`, so narrow it before reading a message. */
export function RouteErrorPage({ error }: { error?: unknown }) {
  const { t } = useTranslation();
  const detail = error instanceof Error ? error.message : "";
  return (
    <section className="p-6">
      <EmptyState
        titleAs="h1"
        title={t("errors.title")}
        body={detail || t("errors.body")}
        action={<BackHome />}
      />
    </section>
  );
}

/** TanStack Router's `notFoundComponent`: the URL matched no route. */
export function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <section className="p-6">
      <EmptyState
        titleAs="h1"
        title={t("errors.notFoundTitle")}
        body={t("errors.notFoundBody")}
        action={<BackHome />}
      />
    </section>
  );
}

/** The app-wide fallback rendered by `ErrorBoundary` when a render throws. */
export function AppCrashPage() {
  const { t } = useTranslation();
  return (
    <main className="mx-auto mt-24 max-w-lg p-4">
      <EmptyState
        titleAs="h1"
        title={t("errors.title")}
        body={t("errors.body")}
        action={<BackHome />}
      />
    </main>
  );
}
