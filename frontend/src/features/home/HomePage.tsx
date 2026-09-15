import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { EmptyState } from "@/shared/ui/EmptyState";
import { useNavigateFn } from "@/app/navigate";
import { useHousehold } from "@/features/household/useHousehold";
import { useAccounts } from "@/features/accounts/useAccounts";
import { BalancesCard } from "./BalancesCard";

/**
 * Wizard steps that can be finished later, and where in Admin that happens. "accounts" has
 * no `setup_progress` entry of its own (connecting a bank is not a wizard step) so it is
 * judged by whether any account exists yet, not by `progress`.
 */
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
  {
    step: "accounts",
    to: "/admin/accounts",
    labelKey: "setup.steps.accounts",
  },
] as const;

export function HomePage() {
  const { t } = useTranslation();
  const navigate = useNavigateFn();
  const household = useHousehold();
  const accounts = useAccounts();
  const hasAccounts = (accounts.data?.length ?? 0) > 0;
  const progress = household.data?.setup_progress ?? {};
  // Both queries feed the same list; waiting for both to settle avoids showing a partial
  // set of buttons (e.g. only "Accounts") for one render before the rest catch up.
  const ready = !household.isPending && !accounts.isPending;
  // Setup used to end on "nothing to show yet" with no mention of the steps just skipped.
  const unfinished = ready
    ? RESUMABLE.filter((r) =>
        r.step === "accounts"
          ? !hasAccounts
          : progress[r.step as keyof typeof progress] === "skipped",
      )
    : [];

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
      <BalancesCard />
      {/* The household-wide "nothing to show yet" welcome; BalancesCard owns the
          accounts-specific empty state once there is at least one account. */}
      {!hasAccounts && (
        <EmptyState title={t("home.title")} body={t("home.body")} />
      )}
    </section>
  );
}
