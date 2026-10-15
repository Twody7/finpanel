import { useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { useNotifications } from "@/features/notifications/useNotifications";
import { Alert } from "@/shared/ui/Alert";

/**
 * The Dashboard's only notice: problems that make its figures wrong or put the data at risk
 * (bank access lost, an account that stopped syncing, an automatic backup that failed), one
 * line each with the way to fix it. It cannot be dismissed; it goes when the problem does.
 * Warnings and setup reminders stay in the bell.
 */
export function CriticalBanner() {
  const { t } = useTranslation();
  const { critical } = useNotifications();
  if (critical.length === 0) return null;
  return (
    <Alert tone="danger" role="status">
      <ul className="flex flex-col gap-1">
        {critical.map((n) => (
          <li
            key={n.key}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5"
          >
            <span className="min-w-0">{n.title}</span>
            <AppLink
              to={n.to}
              className="link text-sm"
              aria-label={t("home.critical.fixLabel", { title: n.title })}
            >
              {t("home.critical.fix")}
            </AppLink>
          </li>
        ))}
      </ul>
    </Alert>
  );
}
