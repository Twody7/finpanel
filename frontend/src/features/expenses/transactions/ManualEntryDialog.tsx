import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useAccounts, type Account } from "@/features/accounts/useAccounts";
import {
  useCategories,
  type Category,
} from "@/features/categories/useCategories";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Delete } from "lucide-react";
import { Dialog } from "@/shared/ui/Dialog";
import { IconButton } from "@/shared/ui/IconButton";
import { FieldError } from "@/shared/ui/field";
import { Input } from "@/shared/ui/Input";
import { useTrackers } from "@/features/trackers/api";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale } from "@/shared/format";
import { groupedOptions } from "@/features/trackers/grouping";
import { Select } from "@/shared/ui/Select";
import { useSummary, type Txn } from "../api";
import {
  directionAndAmount,
  parseUnsigned,
  signedAmount,
  type Direction,
} from "../amountInput";
import { monthLabel, todayIso } from "../month";
import { useManualEntries, useShownAccounts } from "./useManualEntries";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Adding from a tracker's page (UX §2.8): its own accounts first, then those Expenses shows
 * that aren't another tracker's; only its categories. On its own account a category can
 * wait; anywhere else one is required, or the entry would belong to no tracker.
 */
export type TrackerEntryScope = {
  id: string;
  name: string;
  /** A tracker counting one side only adds that side: the direction isn't offered. */
  kind: "in" | "out" | "both";
  /** Followed by its total: every entry added there may go without a date. */
  followBy: "time" | "total";
  ownAccountIds: string[];
  /** The tracker's categories; archived ones are not offered. */
  categories: Category[];
  /** The year the page shows; undefined for All time. */
  year?: number;
  /** Switches the page to the year an entry was added to (the toast's Show). */
  showYear: (year: number) => void;
};

type Props = {
  /** The entry to edit; without one, the dialog adds a new entry. */
  entry?: Txn;
  /** The month being viewed: where a new entry's date starts, and what its toast compares. */
  month: string;
  onClose: () => void;
  /** Its × and backdrop, when they do more than Cancel (close the phone's sheet too). */
  onDismiss?: () => void;
  /** Add mode: the entry just added, before the dialog closes. */
  onAdded?: (entry: Txn) => void;
  /** Edit mode: the entry as saved, before the dialog closes (a view shows it). */
  onSaved?: (entry: Txn) => void;
  tracker?: TrackerEntryScope;
};

/**
 * Add a transaction by hand, or edit one (`entry`). Mount it while open. In add mode it waits
 * for the accounts, so the field it focuses first is there when it opens.
 */
export function ManualEntryDialog(p: Props) {
  const shown = useShownAccounts();
  const all = useAccounts().data;
  if (p.tracker) {
    if (!p.entry && !all) return null;
    const ownIds = p.tracker.ownAccountIds;
    const own = (all ?? []).filter(
      (a) => !a.archived_at && a.kind !== "exchange" && ownIds.includes(a.id),
    );
    const others = (shown ?? []).filter(
      (a) => !ownIds.includes(a.id) && !a.tracker_id,
    );
    return (
      <EntryForm
        {...p}
        accounts={[...own, ...others]}
        ownIds={own.map((a) => a.id)}
      />
    );
  }
  if (!p.entry && !shown) return null;
  return <EntryForm {...p} accounts={shown ?? []} ownIds={[]} />;
}

/**
 * Today when the month being viewed is this one (or later), or one imported as totals, where
 * entries can't go; else its 1st, so the new entry shows in the list being looked at.
 */
function startDay(month: string, imported: boolean) {
  const today = todayIso();
  return imported || month >= today.slice(0, 7) ? today : `${month}-01`;
}

function EntryForm({
  entry,
  month,
  onClose,
  onDismiss,
  onAdded,
  onSaved,
  accounts,
  ownIds,
  tracker,
}: Props & { accounts: Account[]; ownIds: string[] }) {
  const { t, i18n } = useTranslation();
  const words = displayLocale(i18n.language, useLocale());
  // Expenses: the household's categories and every active tracker's, in groups.
  const household = useCategories(false, { includeTrackers: !tracker }).data;
  // Archived ones too: whether an entry's tracker is followed by its total.
  const anyTracker = useTrackers(true).data;
  const activeTrackers = anyTracker?.filter((tr) => !tr.archived_at);
  const categories = (tracker?.categories ?? household ?? []).filter(
    (c) => !c.archived_at,
  );
  const choices = groupedOptions(
    categories,
    tracker ? undefined : (activeTrackers ?? []),
    (c) => ({ value: c.id, label: `${c.emoji} ${c.name}` }),
  );
  const imported =
    useSummary(month, !tracker).data?.source === "imported" && !tracker;
  const { add, edit } = useManualEntries(
    tracker ? undefined : month,
    tracker ? { year: tracker.year, show: tracker.showYear } : undefined,
  );
  const dirId = useId();
  const dateId = useId();
  const accountRef = useRef<HTMLSelectElement>(null);
  const descriptionRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const categoryRef = useRef<HTMLSelectElement>(null);
  // Hand entries are mostly cash: the first account kept by hand, else the first shown. A
  // tracker's own account comes before either.
  const [accountId, setAccountId] = useState(
    () =>
      ownIds[0] ?? (accounts.find((a) => a.kind !== "bank") ?? accounts[0])?.id,
  );
  const account = accounts.find((a) => a.id === accountId);
  // Off a tracker's own accounts, its entry joins it only through a category.
  const categoryRequired = !!tracker && !ownIds.includes(accountId ?? "");
  const [start] = useState(() =>
    entry ? directionAndAmount(entry.amount) : null,
  );
  // A money-in or money-out tracker adds its own side only. Editing an entry that went the
  // other way (a refund) still offers the choice, so it can be corrected.
  const oneSide: Direction | null =
    tracker && tracker.kind !== "both" ? tracker.kind : null;
  const offerDirection =
    !oneSide || (start !== null && start.direction !== oneSide);
  const [direction, setDirection] = useState<Direction>(
    start?.direction ?? oneSide ?? "out",
  );
  const [amount, setAmount] = useState(start?.amount ?? "");
  // What the person typed (stored as the counterparty), not the list's cleaned-up text: a
  // save sends the field back whole, so starting from "Shop" would lose "CRDT Shop".
  const [description, setDescription] = useState(
    (entry?.source === "manual" ? entry.counterparty_name : null) ??
      entry?.description ??
      "",
  );
  // Unset until the person picks a date, so the start follows the month's summary as it loads.
  // "" is a date emptied (or an entry that has none: its stored day is only when it was added).
  const [typedDay, setTypedDay] = useState<string>();
  const day =
    typedDay ??
    (entry
      ? entry.date_known
        ? entry.effective_date
        : ""
      : startDay(month, imported));
  // A day typed only in part reads as "" too: it is unfinished, not emptied. The browser may
  // not report it as it is typed, so a blur and Add look again.
  const [partDay, setPartDay] = useState(false);
  const unfinished = () => !!dateRef.current?.validity?.badInput;
  const empty = day === "" && !partDay;
  // A native date input clears segment by segment: once the first is gone its value is "", so
  // React reports no change when the rest go. The input's own events say when it is empty.
  useEffect(() => {
    const el = dateRef.current;
    if (!el) return;
    const sync = () => {
      if (el.value === "") setPartDay(!!el.validity?.badInput);
    };
    el.addEventListener("input", sync);
    el.addEventListener("keyup", sync);
    return () => {
      el.removeEventListener("input", sync);
      el.removeEventListener("keyup", sync);
    };
  }, []);
  const [categoryId, setCategoryId] = useState("");
  // Owner's choice B: the date may be left empty for an entry of a tracker followed by its
  // total (UX §5.2), and stays optional on an entry that already has none.
  const totalTracker = (id: string | null | undefined) => {
    if (!id) return undefined;
    if (tracker?.id === id)
      return tracker.followBy === "total" ? tracker : undefined;
    const found = anyTracker?.find((tr) => tr.id === id);
    return found?.follow_by === "total" ? found : undefined;
  };
  const dateless = entry && !entry.date_known;
  const noDateIn = entry
    ? totalTracker(entry.tracker_id)
    : tracker
      ? totalTracker(tracker.id)
      : totalTracker(categories.find((c) => c.id === categoryId)?.tracker_id);
  const dateOptional = !!dateless || !!noDateIn;
  const [errors, setErrors] = useState<{
    account?: string;
    description?: string;
    amount?: string;
    day?: string;
    category?: string;
  }>({});
  const [failure, setFailure] = useState<string>();
  const pending = add.isPending || edit.isPending;
  const currency = entry?.currency ?? account?.currency ?? "";

  // Focus goes back where it came from (Add transaction, or the row's ⋯): the dialog leaves
  // the page by unmounting, which hands focus to nothing on its own.
  const [opener] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      if (
        opener instanceof HTMLElement &&
        opener !== document.body &&
        opener.isConnected
      )
        opener.focus();
    },
    [opener],
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    const magnitude = parseUnsigned(amount);
    const part = unfinished();
    setPartDay(part);
    const emptied = day === "" && !part;
    const next = {
      // Only when every account was hidden or archived while the dialog was open.
      account:
        !entry && !account ? t("expenses.manual.accountError") : undefined,
      description: description.trim()
        ? undefined
        : t("expenses.manual.descriptionError"),
      amount: magnitude ? undefined : t("expenses.manual.amountError"),
      day:
        (emptied && dateOptional) || (DAY.test(day) && day <= todayIso())
          ? undefined
          : t("expenses.manual.dayError"),
      category:
        !entry && categoryRequired && !categoryId
          ? t("trackers.manual.categoryRequired", { name: tracker?.name })
          : undefined,
    };
    setErrors(next);
    // The first field to fix, in the order the form reads.
    const first = next.description
      ? descriptionRef
      : next.amount
        ? amountRef
        : next.day
          ? dateRef
          : next.category
            ? categoryRef
            : null;
    if (first || !magnitude || next.account) {
      first?.current?.focus();
      return;
    }
    const fields = {
      effective_date: emptied ? null : day,
      amount: signedAmount(direction, magnitude),
      description: description.trim(),
    };
    setFailure(undefined);
    try {
      if (entry) {
        const saved = await edit.mutateAsync({
          id: entry.id,
          // An entry with no date that stays so: the date is left out, never sent as null.
          body:
            dateless && emptied
              ? { amount: fields.amount, description: fields.description }
              : fields,
        });
        onSaved?.(saved.entry);
      } else if (account) {
        // Awaited first: inside `onAdded?.(…)` the save would be skipped without a callback.
        const added = await add.mutateAsync({
          account_id: account.id,
          ...fields,
          category_id: categoryId || null,
          ...(tracker ? { tracker_id: tracker.id } : {}),
        });
        onAdded?.(added);
      }
      onClose();
    } catch (err) {
      setFailure(errorMessage(err, t));
    }
  }

  // Both choices in view and one tap apart, like the table's view presets.
  const directionField = (
    <div className="flex flex-col gap-1.5">
      <span id={dirId} className="text-sm font-medium text-text">
        {t("expenses.manual.direction")}
      </span>
      <div
        role="group"
        aria-labelledby={dirId}
        className="flex h-10 gap-0.5 rounded-md border border-border bg-surface-subtle p-0.5"
      >
        {(["out", "in"] as const).map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={direction === d}
            onClick={() => setDirection(d)}
            className={`flex flex-1 items-center justify-center whitespace-nowrap rounded-[calc(var(--radius-md)-3px)] px-3 text-sm text-text transition-colors ${direction === d ? "bg-surface font-medium shadow-sm ring-1 ring-border" : "hover:bg-surface/60"}`}
          >
            {t(`expenses.manual.${d}`)}
          </button>
        ))}
      </div>
    </div>
  );
  const amountField = (
    <Input
      ref={amountRef}
      label={t("expenses.manual.amount", { currency })}
      hint={t("expenses.manual.amountHint")}
      error={errors.amount}
      type="text"
      inputMode="decimal"
      autoComplete="off"
      value={amount}
      onChange={(e) => {
        setAmount(e.target.value);
        setErrors((x) => ({ ...x, amount: undefined }));
      }}
    />
  );
  // What the date's hint says: that it may be emptied, what an empty one means, or (where it
  // can't be) why an empty one won't do.
  const dropsMonth =
    entry?.date_known && entry.counts_in_source
      ? ` ${t("trackers.manual.noDateDropsMonth", {
          month: monthLabel(entry.counts_in_month, words, "short"),
        })}`
      : "";
  const dateHint = !dateOptional
    ? undefined
    : !empty
      ? t("trackers.manual.dateOptional")
      : (tracker || !noDateIn
          ? t("trackers.manual.noDateOn")
          : t("trackers.manual.noDateOnNamed", { name: noDateIn.name })) +
        dropsMonth;
  // Its error stays until the person fixes the date, or a category makes an empty one fine.
  const dayError = empty && dateOptional ? undefined : errors.day;
  // Said only where going without a date exists at all: an active tracker followed by its total.
  const unavailable =
    empty &&
    !dateOptional &&
    !!activeTrackers?.some((tr) => tr.follow_by === "total");
  function clearDate() {
    const el = dateRef.current;
    // A half-typed day lives only in the native control: React's "" → "" would leave it.
    if (el) {
      el.value = "";
      // Focus first: the button disables itself once the date is empty.
      el.focus();
    }
    setTypedDay("");
    setPartDay(false);
    setErrors((x) => ({ ...x, day: undefined }));
  }
  const dateField = (
    <div className="flex flex-col gap-1.5">
      <Input
        ref={dateRef}
        type="date"
        label={t("expenses.manual.date")}
        max={todayIso()}
        error={dayError}
        hint={dateHint}
        value={day}
        describedBy={unavailable ? `${dateId}-why` : undefined}
        // A native date input has no clear of its own in most browsers: one press empties it.
        // Kept in place, disabled, once there is nothing to clear, so nothing shifts.
        trailing={
          dateOptional ? (
            <IconButton
              variant="secondary"
              label={t("trackers.manual.clearDate")}
              icon={<Delete aria-hidden="true" className="h-4 w-4" />}
              disabled={empty}
              onClick={clearDate}
            />
          ) : null
        }
        onChange={(e) => {
          setTypedDay(e.target.value);
          setPartDay(!!e.target.validity?.badInput);
          setErrors((x) => ({ ...x, day: undefined }));
        }}
        onBlur={(e) => {
          const part = !!e.target.validity?.badInput;
          setPartDay(part);
          // Errors show on blur or submit, never while typing.
          if (!e.target.value && (part || !dateOptional))
            setErrors((x) => ({ ...x, day: t("expenses.manual.dayError") }));
        }}
      />
      {unavailable && (
        <p id={`${dateId}-why`} className="text-xs text-text-muted">
          {t("trackers.manual.noDateUnavailable")}
        </p>
      )}
    </div>
  );
  // A row's category has its own picker: only a new entry sets one here.
  const categoryField = !entry && (
    <Select
      ref={categoryRef}
      label={t("expenses.manual.category")}
      value={categoryId}
      error={errors.category}
      onChange={(e) => {
        setCategoryId(e.target.value);
        setErrors((x) => ({ ...x, category: undefined }));
      }}
      options={[
        {
          value: "",
          label: categoryRequired
            ? t("expenses.picker.choose")
            : t("expenses.manual.noCategory"),
        },
        ...choices.options,
      ]}
      groups={choices.groups}
    />
  );

  const accountName = entry ? entry.account_name : account?.display_name;
  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      onDismiss={onDismiss}
      closeDisabled={pending}
      initialFocus={!entry && accounts.length > 1 ? accountRef : descriptionRef}
      title={t(
        entry ? "expenses.manual.editTitle" : "expenses.manual.addTitle",
      )}
    >
      <form
        onSubmit={(e) => void submit(e)}
        noValidate
        className="flex flex-col gap-4"
      >
        {!entry && accounts.length > 1 ? (
          <Select
            ref={accountRef}
            label={t("expenses.manual.account")}
            value={account?.id ?? ""}
            onChange={(e) => {
              setAccountId(e.target.value);
              setErrors((x) => ({ ...x, category: undefined }));
            }}
            {...accountOptions(accounts, ownIds, tracker, t)}
          />
        ) : (
          // Nothing to choose: the account is named, not offered.
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium text-text">
              {t("expenses.manual.account")}
            </span>
            <span className="text-sm text-text">{accountName}</span>
            {errors.account && <FieldError>{errors.account}</FieldError>}
            {entry && (
              <p className="text-xs text-text-muted">
                {t("expenses.manual.accountFixed")}
              </p>
            )}
          </div>
        )}
        {/* Below the control just used, so nothing moves under the pointer. */}
        {!entry && account?.kind === "bank" && (
          <Alert tone="info" role="status">
            {t("expenses.manual.bankNote", { account: account.display_name })}
          </Alert>
        )}
        <Input
          ref={descriptionRef}
          label={t("expenses.manual.description")}
          hint={t("expenses.manual.descriptionHint")}
          error={errors.description}
          maxLength={140}
          autoComplete="off"
          value={description}
          onChange={(e) => {
            setDescription(e.target.value);
            setErrors((x) => ({ ...x, description: undefined }));
          }}
        />
        {offerDirection ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              {directionField}
              {amountField}
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              {dateField}
              {categoryField}
            </div>
          </>
        ) : (
          // One side only: the amount pairs with the date, so no half row is left empty.
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              {amountField}
              {dateField}
            </div>
            {categoryField}
          </>
        )}
        {failure && (
          <Alert tone="danger" role="alert">
            {failure}
          </Alert>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" loading={pending}>
            {t(entry ? "common.save" : "expenses.manual.addAction")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * The account select's options: flat, or on a tracker's page its own accounts and the
 * others under their own headings when there are both.
 */
function accountOptions(
  accounts: Account[],
  ownIds: string[],
  tracker: TrackerEntryScope | undefined,
  t: (key: string, o?: Record<string, unknown>) => string,
) {
  const option = (a: Account) => ({
    value: a.id,
    label: `${a.display_name} · ${a.currency}`,
  });
  const own = accounts.filter((a) => ownIds.includes(a.id));
  const others = accounts.filter((a) => !ownIds.includes(a.id));
  if (!tracker || !own.length || !others.length)
    return { options: accounts.map(option) };
  return {
    options: [],
    groups: [
      {
        label: t("trackers.manual.ownAccounts", { name: tracker.name }),
        options: own.map(option),
      },
      {
        label: t("trackers.manual.otherAccounts"),
        options: others.map(option),
      },
    ],
  };
}
