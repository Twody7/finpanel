import { useTranslation } from "react-i18next";
import { AlertTriangle, Compass } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Logo } from "@/shared/ui/Logo";
import { PAGE } from "@/shared/ui/PageHeader";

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
    <section className={PAGE}>
      <EmptyState
        titleAs="h1"
        icon={<AlertTriangle />}
        title={t("errors.title")}
        body={detail || t("errors.body")}
        action={<BackHome />}
      />
    </section>
  );
}

/** TanStack Router's `notFoundComponent`: the URL matched no route. An unmatched URL never
 *  reaches Layout, so like the crash page it carries the logo to say whose page this is. */
export function NotFoundPage() {
  const { t } = useTranslation();
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-lg flex-col justify-center gap-8 px-4 py-12">
      <div className="flex justify-center">
        <Logo className="h-16 sm:h-20" />
      </div>
      <EmptyState
        titleAs="h1"
        icon={<Compass />}
        title={t("errors.notFoundTitle")}
        body={t("errors.notFoundBody")}
        action={<BackHome />}
      />
    </main>
  );
}

/** The app-wide fallback rendered by `ErrorBoundary` when a render throws. It replaces the
 *  whole tree, Layout included, so it carries the logo itself to say whose page this is. */
export function AppCrashPage() {
  const { t } = useTranslation();
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-lg flex-col justify-center gap-8 px-4 py-12">
      <div className="flex justify-center">
        <Logo className="h-16 sm:h-20" />
      </div>
      <EmptyState
        titleAs="h1"
        icon={<AlertTriangle />}
        title={t("errors.title")}
        body={t("errors.body")}
        action={<BackHome />}
      />
    </main>
  );
}
