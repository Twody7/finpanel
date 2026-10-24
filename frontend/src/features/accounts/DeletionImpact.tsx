import { useId } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useLocale } from "@/features/household/useLocale";

export type ImpactLine = { key: string; count: number; name?: string };

export type ImpactState =
  | { status: "loading" }
  | { status: "error"; detail: string; onRetry: () => void }
  | { status: "ready"; lines: ImpactLine[] };

/**
 * Known registry keys, in the order they are shown whatever order the API sends them, and
 * the translation each one reads from. A key from a module added later is not in here: it is
 * listed after these under a generic sentence rather than dropped.
 */
const KNOWN: Record<string, string> = {
  transactions: "transactions",
  balances: "balances",
  paired_transfers: "pairedTransfers",
  plan_role: "planRole",
  plan_checklist_lines: "planChecklistLines",
  closed_month_rows: "closedMonthBalances",
  closed_month_balances: "closedMonthBalances",
  holdings: "holdings",
  investment_entries: "investmentEntries",
};
const ORDER = Object.keys(KNOWN);

/** Drops empty counts and puts the known keys in their fixed order, unknown ones last. */
export function visibleLines(lines: ImpactLine[]): ImpactLine[] {
  const rank = (key: string) => {
    const i = ORDER.indexOf(key);
    return i === -1 ? ORDER.length : i;
  };
  return lines
    .filter((l) => l.count > 0)
    .map((l, i) => ({ l, i }))
    .sort((a, b) => rank(a.l.key) - rank(b.l.key) || a.i - b.i)
    .map(({ l }) => l);
}

function Line({ line, group }: { line: ImpactLine; group: boolean }) {
  const { t } = useTranslation();
  const locale = useLocale();
  const formatted = new Intl.NumberFormat(locale).format(line.count);
  const known = KNOWN[line.key];
  let text: string;
  if (!known) {
    text = t("accounts.delete.impact.other", {
      formatted,
      key: line.key,
    });
  } else if (group && known === "planRole") {
    // Summed over several accounts: "its role" would have no referent and lose the count.
    text = t("accounts.delete.impact.groupPlanRole", {
      count: line.count,
      formatted,
    });
  } else if (group && known === "closedMonthBalances") {
    text = t("accounts.delete.impact.groupClosedMonthBalances", {
      count: line.count,
      formatted,
    });
  } else if (known === "planRole") {
    text = line.name
      ? t("accounts.delete.impact.planRole_named", { name: line.name })
      : t("accounts.delete.impact.planRole");
  } else {
    text = t(`accounts.delete.impact.${known}`, {
      count: line.count,
      formatted,
    });
  }
  return <li>{text}</li>;
}

/**
 * What a deletion takes with it, as an exact list. Counts are not money, so Hide amounts
 * leaves them alone. Zero counts are hidden; when nothing is left it says so in one line
 * instead of showing an intro over an empty list.
 */
export function ImpactBlock({
  state,
  intro,
  nothingElse,
  loadingLabel,
  loadErrorKey = "accounts.delete.loadError",
  group = false,
}: {
  state: ImpactState;
  intro: string;
  nothingElse: string;
  loadingLabel: string;
  loadErrorKey?: string;
  /** Counts cover several accounts, so "its ..." wording is replaced by group wording. */
  group?: boolean;
}) {
  const { t } = useTranslation();
  const introId = useId();

  if (state.status === "loading") {
    return (
      <div aria-busy="true" className="flex flex-col gap-2">
        <span role="status" className="sr-only">
          {loadingLabel}
        </span>
        <Skeleton className="h-4 w-2/5" />
        <Skeleton className="h-4 w-[30%]" />
        <Skeleton className="h-4 w-[55%]" />
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <Alert
        tone="danger"
        role="alert"
        action={
          <Button size="sm" variant="secondary" onClick={state.onRetry}>
            {t("accounts.delete.retry")}
          </Button>
        }
      >
        {t(loadErrorKey, { detail: state.detail })}
      </Alert>
    );
  }

  const lines = visibleLines(state.lines);
  if (lines.length === 0) {
    return <p className="max-w-prose text-sm text-text">{nothingElse}</p>;
  }
  return (
    <div className="flex max-w-prose flex-col gap-1.5">
      <p id={introId} className="text-sm text-text">
        {intro}
      </p>
      <ul
        aria-labelledby={introId}
        className="list-disc space-y-1 pl-5 text-sm text-text"
      >
        {lines.map((l, i) => (
          <Line key={`${l.key}-${l.name ?? ""}-${i}`} line={l} group={group} />
        ))}
      </ul>
    </div>
  );
}
