import { useId } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ChevronRight, ListChecks } from "lucide-react";
import { useNavigateFn } from "@/app/navigate";
import { formatRelative } from "@/shared/format";
import { Button } from "@/shared/ui/Button";
import { CARD } from "@/shared/ui/Card";
import { AppLink } from "@/app/AppLink";
import { ACCOUNTS_ROUTE, useAccountAlerts } from "./balances";

export type ResumableStep = {
  step: string;
  to: string;
  labelKey: string;
};

/**
 * Home's first block, present only when something needs the household: a bank consent that
 * is lapsing, an account that stopped syncing, setup steps left for later. One card holding
 * a short list, not a stack of banners: it should read as a to-do, not an alarm.
 */
export function NeedsAttention({
  unfinished,
}: {
  unfinished: ResumableStep[];
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigateFn();
  const headingId = useId();
  const { consentWarning, staleAccounts, staleSince } = useAccountAlerts();

  const stale =
    staleAccounts.length > 0
      ? t("home.balances.stale", {
          count: staleAccounts.length,
          relative: staleSince ? formatRelative(staleSince, i18n.language) : "",
        })
      : null;
  const warnings = [consentWarning, stale].filter((w): w is string => !!w);
  if (warnings.length === 0 && unfinished.length === 0) return null;

  return (
    <section aria-labelledby={headingId} className={CARD}>
      <h2
        id={headingId}
        className="px-4 pb-1 pt-4 text-base font-semibold sm:px-5"
      >
        {t("home.attention.title")}
      </h2>
      <ul className="divide-y divide-border">
        {warnings.map((w) => (
          <li key={w}>
            {/* The whole row is the link: a failure that only shows in an admin tab goes
                unnoticed for months, so getting there should take one click. */}
            <AppLink
              to={ACCOUNTS_ROUTE}
              className="group flex items-start gap-3 px-4 py-3 text-sm transition-colors hover:bg-surface-subtle/60 sm:px-5"
            >
              <AlertTriangle
                aria-hidden="true"
                className="mt-0.5 h-4 w-4 shrink-0 text-warning"
              />
              <span className="min-w-0 flex-1">{w}</span>
              <ChevronRight
                aria-hidden="true"
                className="mt-0.5 h-4 w-4 shrink-0 text-text-muted transition-transform group-hover:translate-x-0.5"
              />
            </AppLink>
          </li>
        ))}
        {unfinished.length > 0 && (
          <li className="flex items-start gap-3 px-4 py-3 sm:px-5">
            <ListChecks
              aria-hidden="true"
              className="mt-0.5 h-4 w-4 shrink-0 text-info"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="text-sm">
                <h3 className="font-medium">{t("home.finishSetup")}</h3>
                <p className="text-text-muted">{t("home.finishSetupBody")}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {unfinished.map((r) => (
                  <Button
                    key={r.step}
                    variant="secondary"
                    size="sm"
                    onClick={() => navigate({ to: r.to })}
                  >
                    {t(r.labelKey)}
                  </Button>
                ))}
              </div>
            </div>
          </li>
        )}
      </ul>
    </section>
  );
}
