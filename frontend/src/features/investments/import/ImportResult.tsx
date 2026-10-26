import { useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { DialogActions } from "@/features/accounts/DialogActions";
import { useLocale } from "@/features/household/useLocale";
import { formatMoney } from "@/shared/format";
import { Button, Spinner } from "@/shared/ui/Button";
import { Sensitive } from "@/shared/ui/Sensitive";
import { investmentsKeys } from "../api";
import { symbolList } from "../units";
import { pricesCame, TIMEOUT_MS, useJobRun } from "../useRefreshPrices";
import type { ImportResult as Result } from "./api";

/**
 * Screen 3 of the import: what was saved, in figures (zero rows left out), and the price
 * refresh the commit queued, followed until it ends; the page behind already shows the
 * holdings. Done closes.
 */
export function ImportResult({
  result,
  skipped,
  onDone,
}: {
  result: Result;
  /** The lines left out: those skipped in the review, then those the import doesn't take. */
  skipped: string[];
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const qc = useQueryClient();
  const run = result.prices_run;
  const [following, setFollowing] = useState(
    !!run && run.status !== "success" && run.status !== "failed",
  );
  const [timedOut, setTimedOut] = useState(false);
  const polled = useJobRun(run?.id ?? null, following);
  const latest = polled.data ?? run;
  const ended = latest?.status === "success" || latest?.status === "failed";

  // The run ended: the overview is read again, so the page shows the prices.
  useEffect(() => {
    if (!following || !ended) return;
    setFollowing(false);
    void qc.invalidateQueries({ queryKey: investmentsKeys.overviews });
  }, [following, ended, qc]);
  useEffect(() => {
    if (!following) return;
    const id = setTimeout(() => {
      setTimedOut(true);
      setFollowing(false);
    }, TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [following]);

  const prices: ReactNode = !run ? null : following && !polled.isError ? (
    <span className="inline-flex items-center gap-2 text-text-muted">
      <Spinner />
      {t("investments.import.result.gettingPrices")}
    </span>
  ) : !timedOut && ended && latest && pricesCame(latest) ? (
    <span className="inline-flex items-center gap-2">
      <CheckCircle2 aria-hidden="true" className="h-4 w-4 text-success" />
      {t("investments.import.result.pricesIn")}
    </span>
  ) : (
    <span className="inline-flex items-center gap-2">
      <AlertTriangle aria-hidden="true" className="h-4 w-4 text-warning" />
      {t("investments.import.result.noPrices")}
    </span>
  );

  const rows: { label: string; value: ReactNode; note?: string }[] = [
    {
      label: t("investments.import.result.holdings"),
      value: result.holdings,
    },
    {
      label: t("investments.import.result.lots"),
      value: result.entries,
      note:
        result.already > 0
          ? t("investments.import.already", { count: result.already })
          : undefined,
    },
    ...(result.starting > 0
      ? [
          {
            label: t("investments.import.result.starting"),
            value: result.starting,
          },
        ]
      : []),
    ...(result.edited > 0
      ? [{ label: t("investments.import.result.edited"), value: result.edited }]
      : []),
    ...(skipped.length > 0
      ? [
          {
            label: t("investments.import.result.skipped"),
            value: skipped.length,
            note: symbolList(skipped, (list, count) =>
              t("investments.kpi.leftOut.more", { list, count }),
            ),
          },
        ]
      : []),
    ...(result.cash
      ? [
          {
            label: t("investments.import.result.cash"),
            value: (
              <Sensitive>
                {formatMoney(result.cash.amount, result.cash.currency, locale)}
              </Sensitive>
            ),
          },
        ]
      : []),
  ];

  return (
    <>
      <dl className="grid grid-cols-[auto_auto_minmax(0,1fr)] items-baseline gap-x-6 gap-y-2 text-sm">
        {rows.map((r) => (
          <div key={r.label} className="contents">
            <dt className="text-text-muted">{r.label}</dt>
            <dd className="text-right font-medium tabular-nums text-text">
              {r.value}
            </dd>
            <dd
              className="min-w-0 truncate text-xs text-text-muted"
              title={r.note}
            >
              {r.note}
            </dd>
          </div>
        ))}
        {prices && (
          <div className="contents">
            <dt className="text-text-muted">
              {t("investments.import.result.prices")}
            </dt>
            <dd role="status" className="col-span-2 text-text">
              {prices}
            </dd>
          </div>
        )}
      </dl>
      <DialogActions inset="lg">
        <Button onClick={onDone}>{t("investments.import.done")}</Button>
      </DialogActions>
    </>
  );
}
