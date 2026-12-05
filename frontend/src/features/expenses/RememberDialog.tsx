import { useEffect, useId, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Plus } from "lucide-react";
import { useNavigateFn } from "@/app/navigate";
import { useCategories } from "@/features/categories/useCategories";
import { useTrackers } from "@/features/trackers/api";
import { groupedOptions } from "@/features/trackers/grouping";
import { useHousehold } from "@/features/household/useHousehold";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { sign } from "@/shared/decimal";
import { displayLocale, formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { Switch } from "@/shared/ui/Switch";
import { useToast } from "@/shared/ui/Toast";
import {
  directionAndAmount,
  parseUnsigned,
  signedAmount,
  type Direction,
} from "./amountInput";
import {
  useRulePreview,
  type BillLinkIn,
  type Outcome,
  type PlannedBill,
  type Rule,
  type RuleSaved,
  type Txn,
} from "./api";
import { matchText, normalise } from "./normalise";
import { ruleAmount, ruleName } from "./rules/ruleName";
import {
  MONTHLY,
  MONTHLY_DRAFT,
  scheduleError,
  toDraft,
  toSchedule,
  type ScheduleDraft,
} from "./rules/schedule";
import { ScheduleFields } from "./rules/ScheduleFields";
import { useRuleMutations } from "./rules/useRuleMutations";
import { useDebounced } from "./useDebounced";
import { useLinkBillSave } from "./useLinkBill";

/**
 * `edit` may carry the outcome just chosen for a row the rule had set: the form starts from
 * the rule with that outcome in place of its first one, ready to update the rule to match.
 *
 * `link` and `merge` link a recurring bill added by hand to the payment `row` that settles
 * it: `link` makes a rule from the payment, `merge` turns the rule that already categorised
 * it (`rule`) into the bill. Both are always a recurring bill in one expense category,
 * matching text only, and save through `/rules/bills/{id}/link`.
 */
export type RememberMode =
  | { kind: "create"; row: Txn; outcome: Outcome }
  | { kind: "edit"; rule: Rule; outcome?: Outcome }
  | { kind: "link"; bill: PlannedBill; row: Txn }
  | { kind: "merge"; bill: PlannedBill; rule: Rule; row: Txn };
type LinkMode = Extract<RememberMode, { kind: "link" | "merge" }>;
type Props = {
  open: boolean;
  onClose: () => void;
  month: string;
  mode: RememberMode;
  /** Link and merge: called once the link is saved, before this closes (a list under it closes too). */
  onLinked?: () => void;
  /** Create and edit: called with the rule as saved, before this closes (a rule's view shows it). */
  onSaved?: (rule: Rule) => void;
};
type Action = "categorise" | "transfer" | "exclude";
type ShiftKind = "own" | "earlier" | "next";
/** The direction is chosen in words and the amount typed without a sign, so a forgotten minus
 *  can't make a subscription's rule match only its refunds. Storage stays signed. */
type AmountMode = "any" | Direction;
const DEFAULT_EARLIER = "1";
const DEFAULT_DAY = "28";
const NO_SHIFT: Rule["month_shift"] = {
  months_earlier: 0,
  next_month_from_day: null,
};

/** The server's refusal of a pattern the payment doesn't contain: it shows on the field. */
const PATTERN_REFUSED = "The pattern doesn't match this payment";

const isLinkMode = (mode: RememberMode): mode is LinkMode =>
  mode.kind === "link" || mode.kind === "merge";

/** Whole-word containment of the pattern in the payment's text, as the server's `matches`. */
const inPayment = (pattern: string, text: string) => {
  const words = normalise(pattern);
  return !!words && ` ${text} `.includes(` ${words} `);
};

const shiftParts = (shift: Rule["month_shift"]) => {
  const earlierNow = shift.months_earlier > 0;
  const dayNow = shift.next_month_from_day != null;
  return {
    shiftKind: (earlierNow ? "earlier" : dayNow ? "next" : "own") as ShiftKind,
    earlier: earlierNow ? String(shift.months_earlier) : DEFAULT_EARLIER,
    day: dayNow ? String(shift.next_month_from_day) : DEFAULT_DAY,
  };
};

const actionOf = (o: Outcome): Action =>
  o.kind === "category"
    ? "categorise"
    : o.kind === "transfer"
      ? "transfer"
      : "exclude";

/** A signed amount as the form holds it: its direction and the unsigned text the input shows. */
const amountParts = (
  value: string,
): { amountMode: AmountMode; amount: string } => {
  const { direction, amount } = directionAndAmount(value);
  return { amountMode: direction, amount };
};

function initial(mode: RememberMode): {
  pattern: string;
  action: Action;
  categoryIds: string[];
  recurring: boolean;
  schedule: ScheduleDraft;
  shiftKind: ShiftKind;
  earlier: string;
  day: string;
  label: string;
  amountMode: AmountMode;
  amount: string;
  currency: string | null;
} {
  if (isLinkMode(mode)) {
    const rule = mode.kind === "merge" ? mode.rule : null;
    const row = mode.row;
    // The payment's own category, else the rule's; the form checks it is an expense one.
    const category =
      (row.classification === "categorised" && row.category_id) ||
      rule?.category_ids[0];
    return {
      ...shiftParts(rule?.month_shift ?? NO_SHIFT),
      pattern: rule
        ? rule.pattern
        : matchText(row.counterparty_name, row.remittance_information),
      action: "categorise",
      categoryIds: category ? [category] : [],
      recurring: true,
      schedule: toDraft(mode.bill.schedule),
      label: mode.bill.label,
      amountMode: "any",
      amount: "",
      currency: row.currency,
    };
  }
  if (mode.kind === "edit") {
    const o = mode.outcome;
    return {
      ...shiftParts(mode.rule.month_shift),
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
      schedule: toDraft(mode.rule.schedule),
      label: mode.rule.label ?? "",
      ...(mode.rule.amount
        ? amountParts(mode.rule.amount.value)
        : { amountMode: "any" as const, amount: "" }),
      currency: mode.rule.amount?.currency ?? null,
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
    schedule: MONTHLY_DRAFT,
    shiftKind: "own",
    earlier: DEFAULT_EARLIER,
    day: DEFAULT_DAY,
    label: "",
    amountMode: "any",
    amount: "",
    currency: mode.row.currency,
  };
}

/**
 * What a saved rule's toast says, and the year its View opens.
 *
 * Every figure counts only entries in accounts shown in Expenses (`saved.years`). View opens
 * the rule's list for one year: the dialog's own when the save sorted any there, else the
 * year holding most (the latest on a tie). The figure beside View is always that list's own
 * total (`listed`, the server's count of `GET /transactions?rule_id=&year=`):
 * - when that list is exactly what this save sorted, in a single year, the message's figure
 *   is that number and names the year, and the action reads "View";
 * - otherwise (an edit, which leaves the rule's earlier entries in the list; an amount rule
 *   that took another rule's entries; several years) the message says what the save did, and
 *   the action names the list it opens, "View all 40 in 2026".
 * A save that sorted nothing shown gets no figure and no View.
 */
export function savedToast(
  saved: RuleSaved,
  ownYear: number,
  t: TFunction,
): { message: string; year?: number; view?: string } {
  const size = (y: RuleSaved["years"][number]) => y.applied + y.adopted;
  const shown = saved.years.filter((y) => size(y) > 0);
  const pick =
    shown.find((y) => y.year === ownYear) ??
    // Newest first from the server, so a tie goes to the latest year.
    shown.reduce<(typeof shown)[number] | undefined>(
      (best, y) => (best && size(best) >= size(y) ? best : y),
      undefined,
    );
  if (!pick) return { message: t("expenses.remember.savedOnly") };
  const applied = shown.reduce((n, y) => n + y.applied, 0);
  const adopted = shown.reduce((n, y) => n + y.adopted, 0);
  const year = pick.year;
  if (shown.length === 1 && pick.listed === size(pick))
    return {
      message:
        adopted === 0
          ? t("expenses.remember.savedIn", { count: applied, year })
          : applied === 0
            ? t("expenses.remember.savedTookIn", { count: adopted, year })
            : `${t("expenses.remember.saved", { count: applied })} · ${t("expenses.remember.tookOver", { count: adopted })} · ${t("expenses.remember.allIn", { year })}`,
      year,
      view: t("expenses.remember.view"),
    };
  return {
    message:
      adopted === 0
        ? t("expenses.remember.saved", { count: applied })
        : applied === 0
          ? t("expenses.remember.savedTook", { count: adopted })
          : `${t("expenses.remember.saved", { count: applied })} · ${t("expenses.remember.tookOver", { count: adopted })}`,
    year,
    view: t("expenses.remember.viewListed", { count: pick.listed, year }),
  };
}

/** Callers remount this per open (a `key`), so its state starts from `mode` each time. */
export function RememberDialog({
  open,
  onClose,
  month,
  mode,
  onLinked,
  onSaved,
}: Props) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const navigate = useNavigateFn();
  const words = displayLocale(i18n.language, useLocale());
  // The household's categories and every tracker's, so a rule can put entries into a
  // tracker's category (its options sit in a group named for the tracker).
  const allCategories =
    useCategories(false, { includeTrackers: true }).data ?? [];
  const everyTracker = useTrackers(true).data ?? [];
  const trackers = everyTracker.filter((tr) => !tr.archived_at);
  const categories = allCategories.filter((c) => !c.archived_at);
  const linkMode = isLinkMode(mode) ? mode : null;
  const [start] = useState(() => initial(mode));
  const [pattern, setPattern] = useState(start.pattern);
  // Link and merge: the payment must contain the pattern, or the rule would let go of it.
  const paymentText = linkMode
    ? matchText(
        linkMode.row.counterparty_name,
        linkMode.row.remittance_information,
      )
    : "";
  const notInPayment =
    !!linkMode && !!pattern.trim() && !inPayment(pattern, paymentText);
  // Shown once the field is left or Save is pressed, or when the server refused it.
  const [patternChecked, setPatternChecked] = useState(false);
  const [patternRefused, setPatternRefused] = useState(false);
  const patternError =
    (patternChecked && notInPayment) || patternRefused
      ? t("expenses.remember.notInPayment", { text: paymentText })
      : undefined;
  // Link and merge: Save was pressed with no category.
  const [categoryMissing, setCategoryMissing] = useState(false);
  const categoryRef = useRef<HTMLSelectElement>(null);
  const [action, setAction] = useState<Action>(start.action);
  const [categoryIds, setCategoryIds] = useState(start.categoryIds);
  // A bill is paid out: link and merge offer the expense categories only.
  // A bill is the household's: never a tracker's category.
  const billOptions = categories
    .filter((c) => c.kind !== "income" && !c.tracker_id)
    .map((c) => ({ value: c.id, label: `${c.emoji} ${c.name}` }));
  const linkCategory =
    categoryIds[0] && billOptions.some((o) => o.value === categoryIds[0])
      ? categoryIds[0]
      : "";
  const [recurring, setRecurring] = useState(start.recurring);
  // The schedule draft survives the controls hiding (Recurring off, another category), so it
  // comes back with them; what is sent follows `scheduleShown`.
  const [schedule, setSchedule] = useState(start.schedule);
  const [scheduleChecked, setScheduleChecked] = useState(false);
  const scheduleRef = useRef<HTMLDivElement>(null);
  const [shiftKind, setShiftKind] = useState<ShiftKind>(start.shiftKind);
  // One value per choice, so switching back and forth keeps what was typed.
  const [earlier, setEarlier] = useState(start.earlier);
  const [day, setDay] = useState(start.day);
  const [apply, setApply] = useState(true);
  const [label, setLabel] = useState(start.label);
  const [amountMode, setAmountMode] = useState<AmountMode>(start.amountMode);
  const [amountText, setAmountText] = useState(start.amount);
  // Save was pressed with an exact mode and no amount.
  const [amountMissing, setAmountMissing] = useState(false);
  // Bumped to move focus to the exact amount once it has rendered.
  const [focusAmount, setFocusAmount] = useState(0);
  // Same for the months-earlier / from-day field.
  const [focusShift, setFocusShift] = useState(0);
  // The entry's currency, else the rule's, else the household's.
  const baseCurrency = useHousehold().data?.base_currency;
  const amountCurrency = start.currency ?? baseCurrency ?? null;
  const typedAmount = amountMode === "any" ? "" : amountText.trim();
  const amountValue = typedAmount ? parseUnsigned(typedAmount) : null;
  // The error shows once the field has been left or Save was pressed, never mid-typing.
  const [amountChecked, setAmountChecked] = useState(false);
  const amountInvalid = !!typedAmount && !amountValue;
  const amountError =
    amountChecked && amountInvalid
      ? t("expenses.remember.amountError")
      : undefined;
  const amount =
    amountValue && amountCurrency && amountMode !== "any"
      ? {
          value: signedAmount(amountMode, amountValue),
          currency: amountCurrency,
        }
      : null;
  // Shown inside the dialog: a toast sits beneath the modal's top layer and would go unseen.
  const [error, setError] = useState<string>();
  const debounced = useDebounced(pattern, 300);
  // The amount waits like the pattern: "12.50" typed quickly is one preview, not five.
  const amountNow = amount?.value ?? null;
  const debouncedAmount = useDebounced(amountNow, 300);
  const previewAmount =
    debouncedAmount && amountCurrency
      ? { value: debouncedAmount, currency: amountCurrency }
      : null;
  // Whole numbers only: parseFloat would let "2.5" or "3 months" through.
  const typed = shiftKind === "earlier" ? earlier : day;
  const n = /^\d+$/.test(typed) ? Number.parseInt(typed, 10) : NaN;
  const shiftError =
    action !== "categorise"
      ? undefined
      : shiftKind === "earlier" && !(n >= 1 && n <= 12)
        ? t("expenses.remember.monthsEarlierError")
        : shiftKind === "next" && !(n >= 2 && n <= 31)
          ? t("expenses.remember.fromDayError")
          : undefined;
  // Like the amount, the shift's error waits for a blur or Save.
  const [shiftChecked, setShiftChecked] = useState(false);
  const month_shift =
    action !== "categorise"
      ? NO_SHIFT
      : {
          months_earlier: shiftKind === "earlier" ? n : 0,
          next_month_from_day: shiftKind === "next" ? n : null,
        };
  const preview = useRulePreview(
    open
      ? {
          pattern: debounced,
          month,
          action,
          category_ids: linkMode
            ? [linkCategory].filter(Boolean)
            : action === "categorise"
              ? categoryIds.filter(Boolean)
              : [],
          exclude_rule_id:
            mode.kind === "edit" || mode.kind === "merge" ? mode.rule.id : null,
          // Typing a half-finished number must not fire a request the server would refuse.
          month_shift: shiftError ? NO_SHIFT : month_shift,
          // Off, the save sorts nothing still to categorise, so none of it would move month.
          apply,
          amount: previewAmount,
        }
      : null,
  );
  const { create, update } = useRuleMutations();
  const linkSave = useLinkBillSave();
  const householdLocale = useLocale();
  const patternRef = useRef<HTMLInputElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const takeRef = useRef<HTMLButtonElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const shiftRef = useRef<HTMLInputElement>(null);
  const cameBack = useRef(false);
  const bodyId = useId();
  const [step, setStep] = useState<"form" | "adopt">("form");
  // Save was pressed before the preview caught up with the form; it carries on once it has.
  const [waiting, setWaiting] = useState(false);
  const [choice, setChoice] = useState<"take" | "keep">();
  // Dialog focuses the field; the caret goes to the end so typing extends the pattern.
  useEffect(() => {
    const el = patternRef.current;
    if (open && el) el.setSelectionRange(el.value.length, el.value.length);
  }, [open]);

  // The preview is for these inputs only once the debounce, the request and any
  // keep-previous-data placeholder have all caught up with the form.
  const previewCurrent =
    debounced === pattern &&
    debouncedAmount === amountNow &&
    !preview.isFetching &&
    !preview.isPlaceholderData;
  const shifted = action === "categorise" && shiftKind !== "own" && !shiftError;
  const adoptable = shifted && !preview.isError ? preview.data : undefined;
  const adoptTotal = adoptable?.adoptable_total ?? 0;
  const busy = create.isPending || update.isPending || linkSave.saving;
  // The adoptable entries as they were when step 2 opened: a later preview refetch must not
  // change what the person is deciding on.
  const [offer, setOffer] = useState<{
    rows: NonNullable<typeof adoptable>["adoptable"];
    ids: string[];
    total: number;
  }>();
  const closed = useRef(false);
  const close = () => {
    setWaiting(false);
    if (closed.current) return;
    closed.current = true;
    onClose();
  };
  const goAdopt = () => {
    if (!adoptable) return;
    setOffer({
      rows: adoptable.adoptable,
      ids: adoptable.adoptable_ids,
      total: adoptable.adoptable_total,
    });
    setStep("adopt");
  };

  useEffect(() => {
    if (focusAmount) amountRef.current?.focus();
  }, [focusAmount]);

  useEffect(() => {
    if (focusShift) shiftRef.current?.focus();
  }, [focusShift]);

  useEffect(() => {
    if (step === "adopt") takeRef.current?.focus();
    else if (cameBack.current) {
      cameBack.current = false;
      saveRef.current?.focus();
    }
  }, [step]);

  // Nothing is offered without a shift, or when the preview could not be had.
  useEffect(() => {
    if (!open || !waiting || !(previewCurrent || preview.isError)) return;
    setWaiting(false);
    if (adoptTotal > 0) goAdopt();
    else void save();
    // save() reads the state this effect has just seen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, waiting, previewCurrent, preview.isError]);

  async function settle(which: "take" | "keep", ids: string[]) {
    if (busy) return;
    setChoice(which);
    await save(ids);
    setChoice(undefined);
  }

  function onSave() {
    if (busy || waiting || !pattern.trim()) return;
    if (notInPayment) {
      setPatternChecked(true);
      patternRef.current?.focus();
      return;
    }
    if (linkMode && !linkCategory) {
      setCategoryMissing(true);
      categoryRef.current?.focus();
      return;
    }
    if (amountMode !== "any" && !typedAmount) {
      setAmountMissing(true);
      setFocusAmount((n) => n + 1);
      return;
    }
    if (amountInvalid) {
      setAmountChecked(true);
      setFocusAmount((n) => n + 1);
      return;
    }
    if (shiftError) {
      setShiftChecked(true);
      setFocusShift((n) => n + 1);
      return;
    }
    if (scheduleMissing) {
      setScheduleChecked(true);
      scheduleRef.current
        ?.querySelector<HTMLElement>(
          '[aria-labelledby$="-due"] button:not([tabindex="-1"])',
        )
        ?.focus();
      return;
    }
    setError(undefined);
    if (!shifted) return void save();
    if (previewCurrent || preview.isError) {
      if (adoptTotal > 0) goAdopt();
      else void save();
    } else setWaiting(true);
  }

  const choices = groupedOptions(categories, trackers, (c) => ({
    value: c.id,
    label: `${c.emoji} ${c.name}`,
  }));
  // A saved rule's category that is no longer offered (archived, or in an archived tracker)
  // stays an option, named so: the select must never show, and save, another category.
  const kept = start.categoryIds
    .map((id) => allCategories.find((c) => c.id === id))
    .filter(
      (c): c is NonNullable<typeof c> =>
        !!c && !categories.some((k) => k.id === c.id),
    )
    .map((c) => {
      const tr = everyTracker.find((x) => x.id === c.tracker_id);
      return {
        value: c.id,
        label: `${tr ? `${tr.name} › ` : ""}${c.emoji} ${t("expenses.outcome.archived", { name: c.name })}`,
      };
    });
  const categoryOptions = [...choices.options, ...kept];
  const prefixed = (o: { value: string; label: string }) => ({
    ...o,
    value: `c:${o.value}`,
  });
  const outcomeOptions = [
    ...categoryOptions.map(prefixed),
    { value: "transfer", label: `⇄ ${t("expenses.picker.transfer")}` },
    { value: "exclude", label: `⊘ ${t("expenses.picker.exclude")}` },
  ];
  const firstValue =
    action === "categorise" ? `c:${categoryIds[0] ?? ""}` : action;
  // Only a recurring bill in one expense category has a schedule; a link always is one.
  const chosen = categoryIds.filter(Boolean);
  const scheduleShown =
    !!linkMode ||
    (recurring &&
      action === "categorise" &&
      chosen.length === 1 &&
      allCategories.find((c) => c.id === chosen[0])?.kind !== "income");
  const scheduleToSend = scheduleShown ? toSchedule(schedule) : MONTHLY;
  const scheduleMissing = scheduleShown && scheduleToSend === null;

  function setFirst(value: string) {
    // The shift fields go with a category and come back with it: an error they showed
    // before waits for a blur or Save again.
    if (value.startsWith("c:") !== (action === "categorise"))
      setShiftChecked(false);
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
      // A save waiting on the preview was for the values before this edit.
      setWaiting(false);
      set(v);
    };

  function chooseAmountMode(next: AmountMode) {
    edit(setAmountMode)(next);
    setAmountMissing(false);
    setAmountChecked(false);
    if (next !== "any") setFocusAmount((n) => n + 1);
  }

  function typeAmount(text: string) {
    edit(setAmountText)(text);
    setAmountMissing(false);
    // An error already showing stays while the value is still wrong, so it doesn't flicker.
    if (parseUnsigned(text.trim())) setAmountChecked(false);
  }

  const shiftValid = (kind: ShiftKind, text: string) => {
    const v = /^\d+$/.test(text) ? Number.parseInt(text, 10) : NaN;
    return kind === "earlier" ? v >= 1 && v <= 12 : v >= 2 && v <= 31;
  };
  const typeShift = (set: (v: string) => void) => (text: string) => {
    edit(set)(text);
    if (shiftValid(shiftKind, text)) setShiftChecked(false);
  };
  const leaveShift = () => {
    if (typed.trim()) setShiftChecked(true);
  };

  function takeEntryAmount(value: string) {
    const parts = amountParts(value);
    // Choosing an exact mode moves focus to the amount.
    chooseAmountMode(parts.amountMode);
    typeAmount(parts.amount);
  }

  async function saveLink(link: LinkMode, adoptIds?: string[]) {
    const body: BillLinkIn = {
      ...(adoptIds ? { adopt_ids: adoptIds } : {}),
      transaction_id: link.row.id,
      rule_id: link.kind === "merge" ? link.rule.id : null,
      pattern: pattern.trim(),
      category_ids: [linkCategory],
      label: label.trim() || null,
      schedule: scheduleToSend ?? MONTHLY,
      month_shift,
      apply,
    };
    try {
      const out = await linkSave.save(link.bill, body);
      onLinked?.();
      close();
      // After the dialogs close, so the toast lands on the page.
      linkSave.announce(link.bill, link.row.id, out);
    } catch (e) {
      if (isApiError(e) && e.status === 422 && e.detail === PATTERN_REFUSED) {
        setStep("form");
        setPatternRefused(true);
        patternRef.current?.focus();
      } else setError(errorMessage(e, t));
    }
  }

  async function save(adoptIds?: string[]) {
    setError(undefined);
    if (linkMode) return saveLink(linkMode, adoptIds);
    const body = {
      ...(adoptIds ? { adopt_ids: adoptIds } : {}),
      pattern: pattern.trim(),
      action,
      category_ids: action === "categorise" ? categoryIds.filter(Boolean) : [],
      is_recurring: recurring,
      schedule: scheduleToSend ?? MONTHLY,
      apply,
      month_shift,
      label: label.trim() || null,
      amount,
    };
    try {
      const saved =
        mode.kind === "edit"
          ? await update.mutateAsync({ id: mode.rule.id, patch: body })
          : await create.mutateAsync({ ...body, enabled: true });
      onSaved?.(saved.rule);
      const told = savedToast(saved, Number(month.slice(0, 4)), t);
      toast.push({
        kind: "success",
        message: told.message,
        ...(told.year !== undefined && {
          action: {
            label: told.view ?? t("expenses.remember.view"),
            onClick: () =>
              // The Transactions tab by name: a rule is also saved from the Rules tab. Rule
              // mode for the year the toast counted, the list the Rules tab's count opens.
              navigate({
                to: "/expenses",
                search: (prev) => ({
                  ...prev,
                  view: undefined,
                  rule: saved.rule.id,
                  year: told.year,
                }),
              }),
          },
        }),
      });
      close();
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
      onClose={close}
      closeDisabled={busy}
      initialFocus={patternRef}
      size="md"
      title={
        step === "adopt"
          ? t("expenses.remember.adoptTitle", {
              count: offer?.total ?? adoptTotal,
            })
          : mode.kind === "link"
            ? t("expenses.remember.linkTitle", { bill: mode.bill.label })
            : mode.kind === "merge"
              ? t("expenses.remember.mergeTitle", { bill: mode.bill.label })
              : t(
                  mode.kind === "edit"
                    ? "expenses.remember.editTitle"
                    : "expenses.remember.title",
                )
      }
    >
      {step === "adopt" && offer ? (
        <div className="flex flex-col gap-4">
          <p id={bodyId} className="max-w-prose text-sm text-text">
            {t("expenses.remember.adoptBody", {
              count: offer.total,
              shift:
                shiftKind === "earlier"
                  ? t("expenses.remember.adoptShiftEarlier", { count: n })
                  : t("expenses.remember.adoptShiftNext", { day: n }),
            })}
          </p>
          <div className="rounded-md bg-surface-subtle p-3 text-sm text-text">
            <ul
              aria-label={t("expenses.remember.adoptListLabel")}
              className="max-h-60 divide-y divide-border overflow-y-auto"
            >
              {offer.rows.map((r) => (
                <li
                  key={r.id}
                  className="grid grid-cols-[3.5rem_1fr_auto] items-baseline gap-x-3 py-1 tabular-nums"
                >
                  <span>
                    {sampleDate.format(
                      new Date(`${r.effective_date}T00:00:00Z`),
                    )}
                  </span>
                  <span className="truncate" title={r.description}>
                    {r.description}
                  </span>
                  <span className="text-right">
                    {formatMoney(r.amount, r.currency, householdLocale, {
                      signDisplay: "exceptZero",
                    })}
                  </span>
                </li>
              ))}
            </ul>
            {offer.total > offer.rows.length && (
              <p className="mt-2 border-t border-border pt-2 text-xs text-text">
                {t("expenses.remember.adoptMore", {
                  count: offer.total - offer.rows.length,
                })}
              </p>
            )}
          </div>
          {error && (
            <Alert tone="danger" role="alert" className="max-w-prose">
              {error}
            </Alert>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            <Button
              variant="secondary"
              className="w-full sm:w-auto"
              disabled={busy}
              onClick={() => {
                cameBack.current = true;
                setWaiting(false);
                setError(undefined);
                setStep("form");
              }}
            >
              {t("common.back")}
            </Button>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button
                variant="secondary"
                className="w-full sm:w-auto"
                loading={busy && choice === "keep"}
                disabled={busy && choice !== "keep"}
                onClick={() => void settle("keep", [])}
              >
                {t("expenses.remember.adoptKeep", { count: offer.total })}
              </Button>
              <Button
                ref={takeRef}
                className="w-full sm:w-auto"
                aria-describedby={bodyId}
                loading={busy && choice === "take"}
                disabled={busy && choice !== "take"}
                onClick={() => void settle("take", offer.ids)}
              >
                {t("expenses.remember.adoptTake", { count: offer.total })}
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {linkMode && (
            <p className="max-w-prose text-sm text-text">
              {linkMode.kind === "merge"
                ? t("expenses.remember.mergeIntro", {
                    rule: ruleName(linkMode.rule),
                    bill: linkMode.bill.label,
                  })
                : t("expenses.remember.linkIntro", {
                    bill: linkMode.bill.label,
                  })}
            </p>
          )}
          <div className="w-full max-w-sm">
            <Input
              label={t("expenses.remember.pattern")}
              hint={t("expenses.remember.patternHint")}
              error={patternError}
              value={pattern}
              ref={patternRef}
              onChange={(e) => {
                const next = e.target.value;
                edit(setPattern)(next);
                setPatternRefused(false);
                // An error already showing stays while the words are still wrong.
                if (inPayment(next, paymentText)) setPatternChecked(false);
              }}
              onBlur={() => {
                if (linkMode && pattern.trim()) setPatternChecked(true);
              }}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.nativeEvent.isComposing &&
                  !e.repeat
                ) {
                  e.preventDefault();
                  onSave();
                }
              }}
            />
          </div>
          {!linkMode && (
            <div className="flex flex-col items-start gap-2">
              <div className="flex w-full flex-wrap items-start gap-3">
                <div className="w-full sm:w-56">
                  <Select
                    label={t("expenses.remember.amountMode")}
                    hint={
                      amountMode === "any"
                        ? t("expenses.remember.amountModeHint")
                        : undefined
                    }
                    value={amountMode}
                    onChange={(e) =>
                      chooseAmountMode(e.target.value as AmountMode)
                    }
                    options={[
                      { value: "any", label: t("expenses.remember.amountAny") },
                      {
                        value: "out",
                        label: t("expenses.remember.amountOut"),
                        disabled: !amountCurrency,
                      },
                      {
                        value: "in",
                        label: t("expenses.remember.amountIn"),
                        disabled: !amountCurrency,
                      },
                    ]}
                    className="w-full"
                  />
                </div>
                {amountMode !== "any" && (
                  <div className="w-full sm:w-40">
                    <Input
                      ref={amountRef}
                      label={t("expenses.remember.exactAmount", {
                        currency: amountCurrency ?? "",
                      })}
                      hint={t("expenses.remember.exactAmountHint")}
                      error={
                        amountError ??
                        (amountMissing
                          ? t("expenses.remember.amountMissing")
                          : undefined)
                      }
                      type="text"
                      inputMode="decimal"
                      autoComplete="off"
                      value={amountText}
                      onChange={(e) => typeAmount(e.target.value)}
                      onBlur={() => {
                        if (amountText.trim()) setAmountChecked(true);
                      }}
                    />
                  </div>
                )}
              </div>
              {mode.kind === "create" && sign(mode.row.amount) !== 0 && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => takeEntryAmount(mode.row.amount)}
                >
                  {t("expenses.remember.useAmount", {
                    amount: formatMoney(
                      mode.row.amount,
                      mode.row.currency,
                      householdLocale,
                      { signDisplay: "exceptZero" },
                    ),
                  })}
                </Button>
              )}
            </div>
          )}
          <div className="flex flex-col gap-2">
            <div className="w-full max-w-sm">
              {linkMode ? (
                <Select
                  ref={categoryRef}
                  label={t("expenses.remember.outcome")}
                  value={linkCategory}
                  error={
                    categoryMissing
                      ? t("expenses.remember.categoryMissing")
                      : undefined
                  }
                  onChange={(e) => {
                    edit(setCategoryIds)([e.target.value]);
                    if (e.target.value) setCategoryMissing(false);
                  }}
                  options={[
                    ...(linkCategory
                      ? []
                      : [
                          {
                            value: "",
                            label: t("expenses.remember.chooseCategory"),
                          },
                        ]),
                    ...billOptions,
                  ]}
                  className="w-full"
                />
              ) : (
                <Select
                  label={t("expenses.remember.outcome")}
                  value={firstValue}
                  onChange={(e) => {
                    setError(undefined);
                    setFirst(e.target.value);
                  }}
                  options={outcomeOptions}
                  groups={choices.groups.map((g) => ({
                    ...g,
                    options: g.options.map(prefixed),
                  }))}
                  className="w-full"
                />
              )}
            </div>
            {!linkMode &&
              categoryIds.slice(1).map((id, n) => (
                <div key={n} className="w-full max-w-sm">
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
                    groups={choices.groups}
                    className="w-full"
                  />
                </div>
              ))}
            {!linkMode &&
              action === "categorise" &&
              categoryIds.length < 9 &&
              !(scheduleShown && schedule.frequency !== "monthly") && (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Plus aria-hidden className="h-4 w-4" />}
                  className="self-start"
                  onClick={() => edit(setCategoryIds)([...categoryIds, ""])}
                >
                  {t("expenses.remember.another")}
                </Button>
              )}
          </div>
          {action === "categorise" && (
            <div className="flex flex-col gap-2">
              <div className="w-full max-w-sm">
                <Select
                  label={t("expenses.remember.countsIn")}
                  hint={t("expenses.remember.countsInHint")}
                  value={shiftKind}
                  onChange={(e) => {
                    edit(setShiftKind)(e.target.value as ShiftKind);
                    setShiftChecked(false);
                  }}
                  options={[
                    { value: "own", label: t("expenses.remember.countsOwn") },
                    {
                      value: "earlier",
                      label: t("expenses.remember.countsEarlier"),
                    },
                    { value: "next", label: t("expenses.remember.countsNext") },
                  ]}
                  className="w-full"
                />
              </div>
              {shiftKind === "earlier" && (
                <div className="w-full max-w-xs">
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={12}
                    step={1}
                    label={t("expenses.remember.monthsEarlier")}
                    hint={t("expenses.remember.monthsEarlierHint")}
                    ref={shiftRef}
                    error={shiftChecked ? shiftError : undefined}
                    value={earlier}
                    onChange={(e) => typeShift(setEarlier)(e.target.value)}
                    onBlur={leaveShift}
                    className="w-32"
                  />
                </div>
              )}
              {shiftKind === "next" && (
                <div className="w-full max-w-xs">
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={2}
                    max={31}
                    step={1}
                    label={t("expenses.remember.fromDay")}
                    hint={t("expenses.remember.fromDayHint")}
                    ref={shiftRef}
                    error={shiftChecked ? shiftError : undefined}
                    value={day}
                    onChange={(e) => typeShift(setDay)(e.target.value)}
                    onBlur={leaveShift}
                    className="w-32"
                  />
                </div>
              )}
            </div>
          )}
          <div className="w-full max-w-sm">
            <Input
              label={t("expenses.remember.label")}
              hint={t("expenses.remember.labelHint")}
              value={label}
              maxLength={80}
              autoComplete="off"
              onChange={(e) => edit(setLabel)(e.target.value)}
            />
          </div>
          <div>
            {/* A link is always a recurring bill: no switch, its schedule shows directly. */}
            {!linkMode && (
              <>
                <Switch
                  label={t("expenses.remember.recurring")}
                  checked={recurring}
                  onChange={edit(setRecurring)}
                />
                <p className="mt-1 pl-14 text-xs text-text-muted">
                  {t("expenses.remember.recurringHint")}
                </p>
              </>
            )}
            {scheduleShown && (
              <div
                ref={scheduleRef}
                className={`flex flex-col gap-4 ${linkMode ? "" : "mt-3 sm:pl-14"}`}
              >
                <ScheduleFields
                  idPrefix={`${bodyId}-schedule`}
                  value={schedule}
                  onChange={(d) => {
                    edit(setSchedule)(d);
                    if (toSchedule(d)) setScheduleChecked(false);
                  }}
                  error={
                    scheduleChecked && scheduleMissing
                      ? scheduleError(schedule, t)
                      : undefined
                  }
                />
              </div>
            )}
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
              {p.moves_month > 0 && (
                <p>
                  {t("expenses.remember.movesMonth", { count: p.moves_month })}
                </p>
              )}
              {shifted && p.adoptable_total > 0 && (
                <p>
                  {t("expenses.remember.adoptable", {
                    count: p.adoptable_total,
                  })}
                </p>
              )}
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
                  {o.label?.trim() || !o.amount
                    ? t("expenses.remember.overlap", { pattern: ruleName(o) })
                    : t("expenses.remember.overlapAmount", {
                        pattern: o.pattern,
                        amount: ruleAmount(o.amount, householdLocale),
                      })}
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
            <Button variant="secondary" onClick={close}>
              {t("common.cancel")}
            </Button>
            <Button
              ref={saveRef}
              onClick={onSave}
              loading={busy || waiting}
              disabled={!pattern.trim()}
            >
              {t("expenses.remember.save")}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
