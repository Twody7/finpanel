import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2 } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import type { Category } from "@/features/categories/useCategories";
import {
  expensesKeys,
  useCounts,
  useTransactions,
  type Outcome,
  type Txn,
  type TxnParams,
} from "@/features/expenses/api";
import { monthLabel, monthName } from "@/features/expenses/month";
import { CategoryPicker } from "@/features/expenses/transactions/CategoryPicker";
import { useOutcomeParts } from "@/features/expenses/transactions/OutcomeTag";
import {
  filterOptions,
  optionsForRow,
  outcomeOf,
  shortcutOption,
  type PickerOption,
} from "@/features/expenses/transactions/pickerOptions";
import { useTriageActions } from "@/features/expenses/transactions/useTriageActions";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { displayLocale, formatMoney } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { CARD, SectionHeader } from "@/shared/ui/Card";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useToast } from "@/shared/ui/Toast";
import { Amount } from "./Amount";

const SHOWN = 5;

type Picker = { id: string; query: string; option: number } | null;

/**
 * A handful of entries still to sort, sortable right here: the same picker, undo and toast as
 * Expenses, without its keyboard grid, bulk selection or rule prompt. A month with nothing
 * left falls back to the latest month that still has something, so the card keeps being
 * useful after the current month is done; the month on show is always named.
 */
export function ToSort({
  month,
  categories,
}: {
  month: string;
  categories: Category[];
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const toast = useToast();
  const headingId = useId();
  const listRef = useRef<HTMLUListElement>(null);

  const counts = useCounts(month);
  const here = useTransactions({ month, view: "triage" });
  const latest = counts.data?.latest_unsorted_month;
  const fallback =
    here.data && here.data.items.length === 0 && latest && latest !== month
      ? latest
      : undefined;
  const shown = fallback ?? month;
  // One object for the list and the actions, so the optimistic patch hits the list's key.
  const params: TxnParams = useMemo(
    () => ({ month: shown, view: "triage" }),
    [shown],
  );
  const list = useTransactions(params);
  const items = (list.data?.items ?? []).slice(0, SHOWN);
  const loading = counts.isPending || list.isPending || list.isPlaceholderData;
  // Sorted rows stay in place until the next visit (as in Expenses); the count moves now.
  const remaining =
    (list.data?.total ?? 0) - items.filter((r) => r.classification).length;
  const more = (list.data?.total ?? 0) - items.length;

  const outcomeName = (outcome: Outcome) =>
    outcome.kind === "category"
      ? (categories.find((c) => c.id === outcome.category_id)?.name ?? "")
      : outcome.kind === "transfer"
        ? t("expenses.picker.transfer")
        : t("expenses.picker.exclude");
  const actions = useTriageActions(
    expensesKeys.txns(params),
    (outcome, count) =>
      outcome === null
        ? t("expenses.undo.cleared")
        : count === 1
          ? t("expenses.undo.assignedOne", { outcome: outcomeName(outcome) })
          : t("expenses.undo.assigned", {
              outcome: outcomeName(outcome),
              count,
            }),
  );

  const [picker, setPicker] = useState<Picker>(null);
  const openRow = items.find((r) => r.id === picker?.id);
  const options = useMemo(
    () =>
      openRow ? optionsForRow({ row: openRow, categories, locale, t }) : [],
    [openRow, categories, locale, t],
  );
  const filtered = useMemo(
    () => filterOptions(options, picker?.query ?? ""),
    [options, picker?.query],
  );

  // Click away from an open picker closes it.
  useEffect(() => {
    if (!picker) return;
    const close = (e: MouseEvent) => {
      if (!listRef.current?.contains(e.target as Node)) setPicker(null);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [picker]);

  function pick(row: Txn, option: PickerOption) {
    setPicker(null);
    actions
      .assign([row], outcomeOf(option))
      .catch((e: unknown) =>
        toast.push({ kind: "error", message: errorMessage(e, t) }),
      );
  }

  // The picker's own keys only: move, filter, pick, close. Nothing here moves between rows.
  function onKey(e: KeyboardEvent, row: Txn) {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const printable = e.key.length === 1 && e.key !== " ";
    if (picker?.id !== row.id) {
      if (e.key === "ArrowDown" || printable) {
        e.preventDefault();
        setPicker({ id: row.id, query: printable ? e.key : "", option: 0 });
      }
      return;
    }
    const last = Math.max(filtered.length - 1, 0);
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        return setPicker({
          ...picker,
          option: Math.min(picker.option + 1, last),
        });
      case "ArrowUp":
        e.preventDefault();
        return setPicker({ ...picker, option: Math.max(picker.option - 1, 0) });
      case "Enter": {
        e.preventDefault();
        const option = filtered[picker.option];
        if (option) pick(row, option);
        return;
      }
      case "Escape":
        e.preventDefault();
        return setPicker(null);
      case "Tab":
        return setPicker(null);
      case "Backspace":
        e.preventDefault();
        return setPicker({
          ...picker,
          query: picker.query.slice(0, -1),
          option: 0,
        });
    }
    if (/^[1-9]$/.test(e.key) && picker.query === "") {
      e.preventDefault();
      const option = shortcutOption(options, Number(e.key));
      if (option) pick(row, option);
      return;
    }
    if (printable) {
      e.preventDefault();
      setPicker({ ...picker, query: picker.query + e.key, option: 0 });
    }
  }

  const link = { month: shown, view: "triage" };

  return (
    <section
      aria-labelledby={headingId}
      className={`${CARD} flex h-full flex-col`}
    >
      <SectionHeader
        titleId={headingId}
        title={
          <span className="flex items-center gap-2">
            {t("home.toSort.title")}
            {!loading && remaining > 0 && (
              <>
                <span aria-hidden="true">
                  <Badge>{remaining}</Badge>
                </span>
                <span className="sr-only">
                  {t("home.toSort.count", { count: remaining })}
                </span>
              </>
            )}
          </span>
        }
        description={monthLabel(shown, vocab)}
        className="px-4 pt-4 sm:px-5"
        actions={
          <AppLink to="/expenses" search={link} className="link-action">
            {t("home.toSort.sortAll")}
          </AppLink>
        }
      />
      {loading ? (
        <div className="flex flex-col gap-3 p-4 sm:p-5">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-9" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="grid flex-1 place-items-center px-4 py-8 sm:px-5">
          <p className="flex items-center gap-2 text-sm text-text-muted">
            <CheckCircle2
              aria-hidden="true"
              className="h-5 w-5 shrink-0 text-success"
            />
            {t("home.toSort.done", { month: monthName(shown, vocab) })}
          </p>
        </div>
      ) : (
        <>
          <ul
            ref={listRef}
            className="mt-3 divide-y divide-border border-t border-border"
          >
            {items.map((r) => (
              <Row
                key={r.id}
                row={r}
                vocab={vocab}
                categories={categories}
                open={picker?.id === r.id}
                options={picker?.id === r.id ? filtered : []}
                query={picker?.id === r.id ? picker.query : ""}
                activeOption={picker?.id === r.id ? picker.option : 0}
                onToggle={() =>
                  setPicker((p) =>
                    p?.id === r.id ? null : { id: r.id, query: "", option: 0 },
                  )
                }
                onPick={(o) => pick(r, o)}
                onHover={(n) => setPicker((p) => (p ? { ...p, option: n } : p))}
                onKeyDown={(e) => onKey(e, r)}
              />
            ))}
          </ul>
          {more > 0 && (
            <div className="mt-auto border-t border-border px-4 py-3 sm:px-5">
              <AppLink to="/expenses" search={link} className="link-action">
                {t("home.toSort.more", { count: more })}
              </AppLink>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Row({
  row: r,
  vocab,
  categories,
  open,
  options,
  query,
  activeOption,
  onToggle,
  onPick,
  onHover,
  onKeyDown,
}: {
  row: Txn;
  vocab: string;
  categories: Category[];
  open: boolean;
  options: PickerOption[];
  query: string;
  activeOption: number;
  onToggle: () => void;
  onPick: (o: PickerOption) => void;
  onHover: (n: number) => void;
  onKeyDown: (e: KeyboardEvent) => void;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const outcome = useOutcomeParts(r, categories);
  const sorted = r.classification !== null;
  const date = new Intl.DateTimeFormat(vocab, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${r.effective_date}T00:00:00Z`));
  const label = t("expenses.picker.label", {
    description: r.description,
    amount: formatMoney(r.amount, r.currency, locale, {
      signDisplay: "exceptZero",
    }),
    date,
  });
  return (
    // Phone: the picker takes its own full-width line under the entry.
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 text-sm sm:flex-nowrap sm:px-5">
      <time
        dateTime={r.effective_date}
        className="w-12 shrink-0 text-xs tabular-nums text-text-muted"
      >
        {date}
      </time>
      <span
        title={r.description}
        className={`min-w-0 flex-1 truncate ${sorted ? "text-text-muted" : "font-medium text-text"}`}
      >
        {r.description}
      </span>
      <Amount value={r.amount} currency={r.currency} className="shrink-0" />
      <div className="w-full shrink-0 sm:w-48" onKeyDown={onKeyDown}>
        <CategoryPicker
          id={`home-pick-${r.id}`}
          label={label}
          mark={sorted ? outcome?.mark : undefined}
          display={sorted ? outcome?.text : t("expenses.picker.choose")}
          displayTitle={sorted ? outcome?.text : undefined}
          quiet={sorted}
          options={options}
          open={open}
          query={query}
          activeOption={activeOption}
          tabIndex={0}
          onToggle={onToggle}
          onPick={onPick}
          onHover={onHover}
        />
      </div>
    </li>
  );
}
