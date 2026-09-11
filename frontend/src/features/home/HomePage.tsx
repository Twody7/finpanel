import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { useNavigateFn } from "@/app/navigate";
import { useHousehold } from "@/features/household/useHousehold";

/** Wizard steps that can be finished later, and where in Admin that happens. */
const RESUMABLE = [
  { step: "household", to: "/admin", labelKey: "setup.steps.household" },
  {
    step: "integrations",
    to: "/admin/integrations",
    labelKey: "setup.steps.integrations",
  },
  {
    step: "categories",
    to: "/admin/categories",
    labelKey: "setup.steps.categories",
  },
] as const;

export function HomePage() {
  const { t } = useTranslation();
  const navigate = useNavigateFn();
  const household = useHousehold();
  const progress = household.data?.setup_progress ?? {};
  // Setup used to end on "nothing to show yet" with no mention of the steps just skipped.
  const unfinished = RESUMABLE.filter(
    (r) => progress[r.step as keyof typeof progress] === "skipped",
  );

  return (
    // Layout owns the page's single <main>; pages are plain sections inside it.
    <section className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold">{t("nav.home")}</h1>
      {unfinished.length > 0 && (
        <div className="rounded-lg bg-surface-muted p-4">
          <h2 className="text-sm font-semibold">{t("home.finishSetup")}</h2>
          <p className="mt-1 text-sm text-text-muted">
            {t("home.finishSetupBody")}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {unfinished.map((r) => (
              <Button
                key={r.step}
                variant="secondary"
                onClick={() => navigate({ to: r.to })}
              >
                {t(r.labelKey)}
              </Button>
            ))}
          </div>
        </div>
      )}
      <EmptyState title={t("home.title")} body={t("home.body")} />
    </section>
  );
}
