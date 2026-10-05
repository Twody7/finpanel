import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "lucide-react";
import { useNavigateFn } from "@/app/navigate";
import { useCategories } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { displayLocale, formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { Switch } from "@/shared/ui/Switch";
import { useToast } from "@/shared/ui/Toast";
import { useRulePreview, type Outcome, type Rule, type Txn } from "./api";
import { matchText } from "./normalise";
import { useRuleMutations } from "./rules/useRuleMutations";
import { useDebounced } from "./useDebounced";

/**
 * `edit` may carry the outcome just chosen for a row the rule had set: the form starts from
 * the rule with that outcome in place of its first one, ready to update the rule to match.
 */
export type RememberMode =
  | { kind: "create"; row: Txn; outcome: Outcome }
  | { kind: "edit"; rule: Rule; outcome?: Outcome };
type Props = {
  open: boolean;
  onClose: () => void;
  month: string;
  mode: RememberMode;
};
type Action = "categorise" | "transfer" | "exclude";

const actionOf = (o: Outcome): Action =>
  o.kind === "category"
    ? "categorise"
    : o.kind === "transfer"
      ? "transfer"
      : "exclude";

function initial(mode: RememberMode): {
  pattern: string;
  action: Action;
  categoryIds: string[];
  recurring: boolean;
} {
  if (mode.kind === "edit") {
    const o = mode.outcome;
    return {
      pattern: mode.rule.pattern,
      action: o ? actionOf(o) : mode.rule.action,
      // The chosen category leads; the rule's other suggestions stay behind it.
      categoryIds: !o
        ? mode.rule.category_ids
        : o.kind === "category"
          ? [
              o.category_id,
              ...mode.rule.category_ids.filter((id) => id !== o.category_id),
            ]
          : [],
      recurring: mode.rule.is_recurring,
    };
  }
  const o = mode.outcome;
  return {
    pattern: matchText(
      mode.row.counterparty_name,
      mode.row.remittance_information,
    ),
    action: actionOf(o),
    categoryIds: o.kind === "category" ? [o.category_id] : [],
    recurring: false,
  };
}

/** Callers remount this per open (a `key`), so its state starts from `mode` each time. */
export function RememberDialog({ open, onClose, month, mode }: Props) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const navigate = useNavigateFn();
  const words = displayLocale(i18n.language, useLocale());
  const categories = (useCategories().data ?? []).filter((c) => !c.archived_at);
  const [start] = useState(() => initial(mode));
  const [pattern, setPattern] = useState(start.pattern);
  const [action, setAction] = useState<Action>(start.action);
  const [categoryIds, setCategoryIds] = useState(start.categoryIds);
  const [recurring, setRecurring] = useState(start.recurring);
  const [apply, setApply] = useState(true);
  // Shown inside the dialog: a toast sits beneath the modal's top layer and would go unseen.
  const [error, setError] = useState<string>();
  const debounced = useDebounced(pattern, 300);
  const preview = useRulePreview(
    open
      ? {
          pattern: debounced,
          month,
          exclude_rule_id: mode.kind === "edit" ? mode.rule.id : null,
        }
      : null,
  );
  const { create, update } = useRuleMutations();
  const householdLocale = useLocale();
  const patternRef = useRef<HTMLInputElement>(null);
  // Dialog focuses the field; the caret goes to the end so typing extends the pattern.
  useEffect(() => {
    const el = patternRef.current;
    if (open && el) el.setSelectionRange(el.value.length, el.value.length);
  }, [open]);

  const categoryOptions = categories.map((c) => ({
    value: c.id,
    label: `${c.emoji} ${c.name}`,
  }));
  const outcomeOptions = [
    ...categoryOptions.map((o) => ({ ...o, value: `c:${o.value}` })),
    { value: "transfer", label: `⇄ ${t("expenses.picker.transfer")}` },
    { value: "exclude", label: `⊘ ${t("expenses.picker.exclude")}` },
  ];
  const firstValue =
    action === "categorise" ? `c:${categoryIds[0] ?? ""}` : action;

  function setFirst(value: string) {
    if (value.startsWith("c:")) {
      setAction("categorise");
      setCategoryIds([value.slice(2), ...categoryIds.slice(1)]);
    } else {
      setAction(value as Action);
      setCategoryIds([]);
    }
  }

  // Any edit starts the person's next attempt, so the last failure stops being news.
  const edit =
    <A,>(set: (v: A) => void) =>
    (v: A) => {
      setError(undefined);
      set(v);
    };

  async function save() {
    setError(undefined);
    const body = {
      pattern: pattern.trim(),
      action,
      category_ids: action === "categorise" ? categoryIds.filter(Boolean) : [],
      is_recurring: recurring,
      apply,
    };
    try {
      const saved =
        mode.kind === "edit"
          ? await update.mutateAsync({ id: mode.rule.id, patch: body })
          : await create.mutateAsync({ ...body, enabled: true });
      toast.push({
        kind: "success",
        message: t("expenses.remember.saved", { count: saved.applied }),
        action: {
          label: t("expenses.remember.view"),
          onClick: () =>
            navigate({
              to: ".",
              search: (prev) => ({
                ...prev,
                view: "rule",
                rule: saved.rule.id,
              }),
            }),
        },
      });
      onClose();
    } catch (e) {
      setError(errorMessage(e, t));
    }
  }

  const monthName = new Intl.DateTimeFormat(words, {
    month: "long",
    timeZone: "UTC",
  }).format(
    new Date(
      Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1),
    ),
  );
  const sampleDate = new Intl.DateTimeFormat(words, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const p = preview.data;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      initialFocus={patternRef}
      title={t(
        mode.kind === "edit"
          ? "expenses.remember.editTitle"
          : "expenses.remember.title",
      )}
    >
      <div className="flex flex-col gap-4">
        <div className="w-full max-w-sm">
          <Input
            label={t("expenses.remember.pattern")}
            hint={t("expenses.remember.patternHint")}
            value={pattern}
            ref={patternRef}
            onChange={(e) => edit(setPattern)(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.nativeEvent.isComposing &&
                pattern.trim() &&
                !create.isPending &&
                !update.isPending
              ) {
                e.preventDefault();
                void save();
              }
            }}
            className="w-full"
          />
        </div>
        <div className="flex flex-col gap-2">
          <div className="w-full max-w-xs">
            <Select
              label={t("expenses.remember.outcome")}
              value={firstValue}
              onChange={(e) => {
                setError(undefined);
                setFirst(e.target.value);
              }}
              options={outcomeOptions}
              className="w-full"
            />
          </div>
          {categoryIds.slice(1).map((id, n) => (
            <div key={n} className="w-full max-w-xs">
              <Select
                label={t("expenses.remember.outcomeN", { n: n + 2 })}
                value={id}
                onChange={(e) =>
                  edit(setCategoryIds)(
                    categoryIds.map((c, i) =>
                      i === n + 1 ? e.target.value : c,
                    ),
                  )
                }
                options={[{ value: "", label: "—" }, ...categoryOptions]}
                className="w-full"
              />
            </div>
          ))}
          {action === "categorise" && categoryIds.length < 9 && (
            <Button
              variant="ghost"
              className="self-start"
              onClick={() => edit(setCategoryIds)([...categoryIds, ""])}
            >
              {t("expenses.remember.another")}
            </Button>
          )}
        </div>
        <div>
          <Switch
            label={t("expenses.remember.recurring")}
            checked={recurring}
            onChange={edit(setRecurring)}
          />
          <p className="mt-1 pl-14 text-xs text-text-muted">
            {t("expenses.remember.recurringHint")}
          </p>
        </div>
        <Switch
          label={t("expenses.remember.apply")}
          checked={apply}
          onChange={edit(setApply)}
        />
        {/* A quiet panel on the subtle fill: everything on it is body text, because muted
            text there falls short of AA. */}
        {p && debounced.trim() && (
          <div className="flex max-w-prose flex-col gap-1 rounded-md bg-surface-subtle p-3 text-sm text-text">
            <p className="font-medium">
              {t("expenses.remember.matches", {
                count: p.matches,
                unsorted: p.unsorted_in_month,
                month: monthName,
              })}
            </p>
            {p.already_sorted > 0 && (
              <p>
                {t("expenses.remember.alreadySorted", {
                  count: p.already_sorted,
                })}
              </p>
            )}
            {p.overlaps.map((o) => (
              <p key={o.id} className="flex items-start gap-1.5">
                <AlertTriangle
                  aria-hidden="true"
                  className="mt-0.5 h-4 w-4 shrink-0 text-warning"
                />
                {t("expenses.remember.overlap", { pattern: o.pattern })}
              </p>
            ))}
            {p.samples.length > 0 && (
              <ul className="mt-1 flex flex-col gap-0.5 border-t border-border pt-2 text-xs">
                {p.samples.map((s) => (
                  <li key={s.id} className="tabular-nums">
                    {sampleDate.format(
                      new Date(`${s.effective_date}T00:00:00Z`),
                    )}
                    {" · "}
                    {s.description}
                    {" · "}
                    {formatMoney(s.amount, s.currency, householdLocale, {
                      signDisplay: "exceptZero",
                    })}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {error && (
          <Alert tone="danger" role="alert" className="max-w-prose">
            {error}
          </Alert>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            onClick={() => void save()}
            loading={create.isPending || update.isPending}
            disabled={!pattern.trim()}
          >
            {t("expenses.remember.save")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
