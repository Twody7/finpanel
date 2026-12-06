import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, CheckCircle2, Search, Zap } from "lucide-react";
import { errorMessage } from "@/shared/api/errorMessage";
import { useToast } from "@/shared/ui/Toast";
import { useCategories } from "@/features/categories/useCategories";
import { groupedOptions } from "@/features/trackers/grouping";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { Button, buttonClass } from "@/shared/ui/Button";
import { CARD } from "@/shared/ui/Card";
import { Input } from "@/shared/ui/Input";
import { Delayed } from "@/shared/ui/Delayed";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Select } from "@/shared/ui/Select";
import { TH } from "@/shared/ui/Table";
import { TableSkeleton } from "@/shared/ui/TableSkeleton";
import { BulkBar } from "./BulkBar";
import { MonthDialog } from "./MonthDialog";
import { RememberDialog, type RememberMode } from "../RememberDialog";
import { canLinkBill } from "./canLinkBill";
import { ChooseBillDialog } from "./ChooseBillDialog";
import {
  expensesKeys,
  useCounts,
  usePlannedBills,
  useRules,
  useSummary,
  type Outcome,
  useTransactions,
  type Txn,
  type TxnParams,
} from "../api";
import { monthLabel, monthName } from "../month";
import type { ExpensesView } from "../search";
import { initialGrid, reduce, type Command, type GridState } from "./gridKeys";
import {
  filterOptions,
  landingOption,
  optionsForRow,
  outcomeOf,
  type PickerOption,
} from "./pickerOptions";
import { MobileList } from "./MobileList";
import { BackToMonth, ruleModeTitle, type RuleMode } from "./RuleMode";
import { ruleName } from "../rules/ruleName";
import { TriageRow } from "./TriageRow";
import { WebSearchDialog } from "./WebSearchDialog";
import { ManualEntryDialog } from "./ManualEntryDialog";
import { TransactionView } from "./TransactionView";
import { AddEntryButton } from "./AddEntryButton";
import { useManualEntries } from "./useManualEntries";
import { remPx, useElementWidth } from "@/shared/useElementWidth";
import { useContentAtLeast } from "@/shared/contentWidth";
import { amountTone } from "./OutcomeTag";
import { useAllTrackers } from "./trackerRows";
import {
  monthChangeDrops,
  useTriageActions,
  type RuleAction,
} from "./useTriageActions";

/**
 * A tracker's page (UX §2.6, owner choice 5): the tracker's entries for a period instead of a
 * month's, with no views and nothing to work through. An entry on its own accounts takes its
 * categories only; one from another account may also move to a household category (UX
 * §2.6.3). Transfers, exclusions and pending entries step back, bills are never linked here,
 * and Add transaction adds to it.
 */
export type TrackerScope = {
  id: string;
  name: string;
  /** "all" or a counts-in year. */
  period: "all" | number;
  kind: "in" | "out" | "both";
  /** Followed by its total: Add transaction may leave the date empty. */
  followBy: "time" | "total";
  ownAccountIds: string[];
  /** Switches the page to another year (an entry added there: its toast's Show). */
  onShowYear: (year: number) => void;
};

type Props = {
  /**
   * The month the page is on. In rule mode, the month its Back returns to; on a tracker's
   * page, this month (the dialogs that need one start from it).
   */
  month: string;
  view: ExpensesView;
  /**
   * The rule's entries for a year instead of the month's: its title and Back take the views'
   * place, and Add transaction (which adds to a month) is left out.
   */
  ruleMode?: RuleMode;
  oldestFirst: boolean;
  onOrderChange: (oldestFirst: boolean) => void;
  onViewChange: (view: ExpensesView) => void;
  /** The category filter to start from (the URL's), and told when the person changes it. */
  category?: string;
  onCategoryChange?: (category: string | undefined) => void;
  accounts: { id: string; display_name: string }[];
  /** An entry just added from the empty month: once the list holds it, focus goes to it. */
  focusEntry?: string;
  /** Called once that focus has been placed (or the entry wasn't in the list). */
  onEntryFocused?: () => void;
  tracker?: TrackerScope;
};

/** The outcome a sorted row currently has, in the shape the Remember dialog starts from. */
function rowOutcome(row: Txn): Outcome | null {
  if (row.classification === "categorised" && row.category_id)
    return { kind: "category", category_id: row.category_id };
  if (row.classification === "transfer") return { kind: "transfer" };
  if (row.classification === "excluded") return { kind: "excluded" };
  return null;
}

const VIEWS: ExpensesView[] = ["triage", "rule", "all"];

/** The tracker page's Category filter value for its own accounts' entries with no category. */
const NO_CATEGORY = "none";

/** A stable empty list: a tracker's page starts with no accounts seen. */
const NO_ACCOUNTS: { id: string; display_name: string }[] = [];

// TH without its padding, for the columns whose padding lines the header up with a control
// (the checkbox, the picker, the menu button) rather than with plain text.
const HEAD = "h-10 text-xs font-medium text-text-muted whitespace-nowrap";

/**
 * The table's columns as a grid template, so the filter row above it puts each control over
 * its column: select, date, web search, description (the rest), amount, category, by rule,
 * actions. Keep in step with the <th> widths below (a test checks it).
 */
export const TABLE_COLUMNS =
  "grid-cols-[2.5rem_7rem_2.25rem_minmax(0,1fr)_11rem_16rem_5rem_2.75rem]";

/**
 * The toolbar's placements over those columns, with the web search column (Expenses) and
 * without it (a tracker's page: its entries are mostly typed by hand, so there is nothing to
 * look up). Literal strings, so Tailwind finds every class.
 */
const GRID = {
  search: {
    columns: TABLE_COLUMNS,
    left: "col-span-4",
    description: "col-start-4",
    category: "col-start-6",
  },
  plain: {
    columns: "grid-cols-[2.5rem_7rem_minmax(0,1fr)_11rem_16rem_5rem_2.75rem]",
    left: "col-span-3",
    description: "col-start-3",
    category: "col-start-5",
  },
} as const;

/**
 * The card width (rem) from which the toolbar is one row; below it, two rows. Measured with
 * Hide categorised showing, in Inter at 14px:
 *   pl-4 16 + views 344 + gap 12 + Hide 180 + gap 12 + search 184 (its placeholder whole)
 *   + pr-3 12 = 760px in the left cell; plus the Amount to actions columns' 556px (34.75rem)
 *   = 1316px, so 83rem (1328px). The account filter adds gap 12 + 176 = 1504px, so 95rem
 *   (1520px).
 * Each key is the threshold both ways: the container queries below, which Tailwind only
 * emits when written out in full, and the measured width that places Add transaction.
 */
export const ONE_ROW = {
  // One account shown: no account filter.
  83: {
    flex: "[@container(min-width:83rem)]:flex",
    block: "[@container(min-width:83rem)]:block",
    contents: "[@container(min-width:83rem)]:contents",
    hidden: "[@container(min-width:83rem)]:hidden",
    px0: "[@container(min-width:83rem)]:px-0",
    searchMin: "[@container(min-width:83rem)]:min-w-[11.5rem]",
  },
  95: {
    flex: "[@container(min-width:95rem)]:flex",
    block: "[@container(min-width:95rem)]:block",
    contents: "[@container(min-width:95rem)]:contents",
    hidden: "[@container(min-width:95rem)]:hidden",
    px0: "[@container(min-width:95rem)]:px-0",
    searchMin: "[@container(min-width:95rem)]:min-w-[11.5rem]",
  },
  // A tracker's page has no views (derived, not measured: UX §2.6.1 ⚠): pl-4 16 + search
  // 184 + pr-3 12 = 212px in the left cell, plus the 556px of Amount to actions = 768px,
  // so 48rem; the account filter adds gap 12 + 176 = 956px, so 60rem.
  48: {
    flex: "[@container(min-width:48rem)]:flex",
    block: "[@container(min-width:48rem)]:block",
    contents: "[@container(min-width:48rem)]:contents",
    hidden: "[@container(min-width:48rem)]:hidden",
    px0: "[@container(min-width:48rem)]:px-0",
    searchMin: "[@container(min-width:48rem)]:min-w-[11.5rem]",
  },
  60: {
    flex: "[@container(min-width:60rem)]:flex",
    block: "[@container(min-width:60rem)]:block",
    contents: "[@container(min-width:60rem)]:contents",
    hidden: "[@container(min-width:60rem)]:hidden",
    px0: "[@container(min-width:60rem)]:px-0",
    searchMin: "[@container(min-width:60rem)]:min-w-[11.5rem]",
  },
} as const;

export function TriageTable({
  month,
  view,
  ruleMode,
  oldestFirst,
  onOrderChange,
  onViewChange,
  category,
  onCategoryChange,
  accounts: accountsProp,
  focusEntry,
  onEntryFocused,
  tracker,
}: Props) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const locale = useLocale();
  const words = displayLocale(i18n.language, locale);
  // What the list shows the month for; nothing in rule mode, which spans a year, nor on a
  // tracker's page, which spans a period.
  const listMonth = ruleMode || tracker ? undefined : month;
  // Neither has the month's views, counts or totals.
  const monthly = !ruleMode && !tracker;
  const summaryQuery = useSummary(month, monthly);
  // A tracker's page lists the accounts its entries came from, as they show up: the filter
  // and the rows' account appear once there are two.
  const [seenAccounts, setSeenAccounts] = useState(NO_ACCOUNTS);
  const accounts = tracker ? seenAccounts : accountsProp;
  // The table's fixed columns need ~550px with the page's padding round them. The page
  // column decides, not the window: the sidebar and a docked guide panel take from it.
  // 49rem is the narrowest column the old 1024px viewport rule gave it (sidebar pinned);
  // narrower columns, tablets included, get the touch list.
  const wide = useContentAtLeast(49, "(min-width: 1024px)");
  const oneRowAt = tracker
    ? accounts.length > 1
      ? 60
      : 48
    : accounts.length > 1
      ? 95
      : 83;
  const one = ONE_ROW[oneRowAt];
  // The same threshold, measured: Add transaction's place in the DOM follows its place on
  // screen, so the tab order is the reading order in both layouts.
  const [toolbarRef, toolbarWidth] = useElementWidth<HTMLDivElement>();
  const oneRow =
    toolbarWidth !== undefined && toolbarWidth >= oneRowAt * remPx();
  // Held here, not in the button: the button moves between the layouts, and a dialog it
  // owned would close, typed entry and all, when the width crossed the threshold.
  const [adding, setAdding] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const trackerId = tracker?.id;
  // Web search is Expenses': a tracker's page lists entries a person mostly typed.
  const webSearch = !tracker;
  const cols = GRID[webSearch ? "search" : "plain"];
  const categoryData = useCategories(true, { includeTrackers: true }).data;
  const trackerList = useAllTrackers();
  // Named on the rows only in Expenses: a tracker's page is the tracker.
  const rowTrackers = trackerId ? undefined : trackerList;
  // On a tracker's page, the household's categories and this tracker's (never another
  // tracker's): what the rows' chips name and what an entry from a shared account may be
  // moved to (UX §2.6.3). Expenses: the household's alone, as the API lists them.
  const categories = useMemo(
    () =>
      (categoryData ?? []).filter(
        (c) => !trackerId || !c.tracker_id || c.tracker_id === trackerId,
      ),
    [categoryData, trackerId],
  );
  // The tracker's own categories: the filter, the bulk bar and Add transaction offer
  // nothing else, and neither does the picker on an entry from its own accounts.
  const scopeCategories = useMemo(
    () =>
      trackerId
        ? categories.filter((c) => c.tracker_id === trackerId)
        : categories,
    [categories, trackerId],
  );
  const ownAccountIds = tracker?.ownAccountIds;
  // A dateless entry from a shared account is here through one of the tracker's categories
  // and can only stay in one (UX §3.1): no household category, transfer, exclusion or No
  // category.
  const trackerName = tracker?.name;
  // The phone's sheet is already the entry's view: its note points at the pencil above it.
  const datelessNote = useCallback(
    (row: Txn, key: "datelessPicker" | "datelessPickerSheet") =>
      trackerId && !row.date_known && !ownAccountIds?.includes(row.account_id)
        ? t(`trackers.entries.${key}`, { name: trackerName })
        : undefined,
    [trackerId, trackerName, ownAccountIds, t],
  );
  const trackerOnly = useCallback(
    (row: Txn) => datelessNote(row, "datelessPicker"),
    [datelessNote],
  );
  const trackerOnlySheet = useCallback(
    (row: Txn) => datelessNote(row, "datelessPickerSheet"),
    [datelessNote],
  );
  // An entry on a tracker's own account takes that tracker's categories and nothing of the
  // household's (the API refuses anything else); any other entry, the household's and every
  // tracker's (a tracker's page: this one's). On a tracker's page a dateless entry, from any
  // account, takes the tracker's alone.
  const pickFrom = useCallback(
    (row: Txn) => {
      if (trackerId)
        return ownAccountIds?.includes(row.account_id) || !row.date_known
          ? scopeCategories
          : categories;
      const own = trackerList.find((tr) =>
        tr.account_ids.includes(row.account_id),
      );
      return own
        ? categories.filter((c) => c.tracker_id === own.id)
        : categories;
    },
    [trackerId, ownAccountIds, scopeCategories, categories, trackerList],
  );
  const rowOptions = useCallback(
    (row: Txn) =>
      optionsForRow({
        row,
        categories: pickFrom(row),
        trackers: trackerList,
        locale,
        t,
        categoriesOnly: !!trackerOnly(row),
      }),
    [pickFrom, trackerList, locale, t, trackerOnly],
  );
  const [categoryId, setCategoryId] = useState(category);
  // A link or Back to another category is a new filter; the person's own pick comes back
  // through here as the same value.
  useEffect(() => setCategoryId(category), [category]);
  const [accountId, setAccountId] = useState<string>();
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState<string>();
  const [grid, setGrid] = useState<GridState>(initialGrid);
  const [announcement, setAnnouncement] = useState("");
  // Focus anywhere in the grid: the keys act on it, so the active row's bar and the footer's
  // key line show.
  const [focused, setFocused] = useState(false);
  const [menuRow, setMenuRow] = useState<string>();
  const [remember, setRemember] = useState<{
    mode: RememberMode;
    n: number;
  } | null>(null);
  const [monthRow, setMonthRow] = useState<Txn>();
  // The row whose in-app web results are open (only when a Brave key is set).
  const [searchRow, setSearchRow] = useState<Txn>();
  const rules = useRules().data;
  const bills = usePlannedBills().data;
  const [linkRow, setLinkRow] = useState<Txn>();
  // Never on a tracker's page, nor on a tracker's own account in Expenses: linking puts the
  // bill's household category on the entry, which takes it off the tracker (and is refused
  // on its own account).
  const linkable = (row: Txn) =>
    !tracker &&
    !trackerList.some((tr) => tr.account_ids.includes(row.account_id)) &&
    canLinkBill(row, bills, rules);
  const openRemember = (mode: RememberMode) =>
    setRemember((r) => ({ mode, n: (r?.n ?? 0) + 1 }));
  const tableRef = useRef<HTMLTableElement>(null);
  const sortedRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = setTimeout(() => setQ(search), 300);
    return () => clearTimeout(id);
  }, [search]);
  // A new filter is a new list: start at its first page and its first row.
  useEffect(() => {
    setCursor(undefined);
    setGrid(initialGrid);
  }, [
    month,
    view,
    categoryId,
    accountId,
    ruleMode?.rule.id,
    ruleMode?.year,
    tracker?.id,
    tracker?.period,
    q,
    oldestFirst,
  ]);

  // A page is a new list: land on its first row with nothing selected.
  const goPage = (next: string | undefined) => {
    setCursor(next);
    setGrid((g) => ({
      ...g,
      row: 0,
      selected: new Set(),
      anchor: null,
      open: false,
      query: "",
      option: 0,
    }));
  };

  const params: TxnParams = tracker
    ? {
        trackerId: tracker.id,
        period: String(tracker.period),
        // "none": the own accounts' entries with no category.
        categoryId: categoryId === NO_CATEGORY ? undefined : categoryId,
        noCategory: categoryId === NO_CATEGORY || undefined,
        accountId,
        q,
        cursor,
        order: oldestFirst ? "asc" : undefined,
      }
    : {
        month: listMonth,
        year: ruleMode?.year,
        view,
        categoryId,
        // A category's list is what its month total sums: not the greyed rows counted
        // elsewhere.
        countingOnly: !!categoryId,
        accountId,
        ruleId: ruleMode?.rule.id,
        q,
        cursor,
        order: oldestFirst ? "asc" : undefined,
      };
  const list = useTransactions(params);
  // The month's view counts; rule mode lists a year and shows neither views nor "left".
  const countsQuery = useCounts(month, monthly);
  const labelFor = (outcome: Outcome | null, count: number, done: Txn[]) => {
    if (outcome === null) return t("expenses.undo.cleared");
    const name = outcomeName(outcome);
    if (count !== 1)
      return t("expenses.undo.assigned", { outcome: name, count });
    // Against the category's kind: say what the entry now counts as.
    const only = done[0];
    const against =
      only && outcome.kind === "category"
        ? amountTone(
            {
              ...only,
              classification: "categorised",
              category_id: outcome.category_id,
            },
            categories,
          ).against
        : null;
    return against === "refund"
      ? t("expenses.undo.assignedRefund", { outcome: name })
      : against === "reversal"
        ? t("expenses.undo.assignedReversal", { outcome: name })
        : t("expenses.undo.assignedOne", { outcome: name });
  };
  const outcomeName = (outcome: Outcome) =>
    outcome.kind === "category"
      ? (categories.find((c) => c.id === outcome.category_id)?.name ?? "")
      : outcome.kind === "transfer"
        ? t("expenses.picker.transfer")
        : t("expenses.picker.exclude");
  const actions = useTriageActions(
    expensesKeys.txns(params),
    labelFor,
    listMonth,
  );
  const rows = useMemo(() => list.data?.items ?? [], [list.data]);
  useEffect(() => {
    if (!trackerId) return;
    setSeenAccounts((seen) => {
      const added = rows
        .filter(
          (r, i) =>
            !seen.some((a) => a.id === r.account_id) &&
            rows.findIndex((x) => x.account_id === r.account_id) === i,
        )
        .map((r) => ({ id: r.account_id, display_name: r.account_name }));
      return added.length ? [...seen, ...added] : seen;
    });
  }, [rows, trackerId]);
  const manual = useManualEntries(month);
  // Set while a deleted entry is still in the list: once it leaves, the keys go to the row
  // that took its place, or to the table when none did.
  const leaving = useRef<string>();
  const removeEntry = (row: Txn) => {
    const at = rows.findIndex((r) => r.id === row.id);
    const left = rows.length - 1;
    // Set before the delete: the list that no longer holds the row arrives before `remove`
    // resolves, and the effect below must already know which row is leaving.
    leaving.current = row.id;
    void manual.remove(row).then((gone) => {
      if (!gone) {
        if (leaving.current === row.id) leaving.current = undefined;
        return;
      }
      setGrid((g) => ({
        ...g,
        // The same index, or the one before when it was the last row.
        row: at === -1 ? g.row : Math.max(Math.min(at, left - 1), 0),
        open: false,
        query: "",
        option: 0,
      }));
    });
  };
  const focusRefs = useRef<(HTMLElement | null)[]>([]);
  // Set when a month change took the row out of the list: the dialog's focus return has
  // nowhere to go, so the row now at its index (or the table) takes it.
  const focusAfterMonth = useRef(false);

  // The row whose view is open. It follows the list by id while the list holds it, and keeps
  // its last copy once it doesn't. After an edit's Save it is the saved entry (`savedAt`)
  // until the list has read again: the list's copy from before the save is never shown.
  const [viewing, setViewing] = useState<{ row: Txn; savedAt?: number }>();
  const listedView =
    viewing &&
    (!viewing.savedAt || list.dataUpdatedAt > viewing.savedAt) &&
    !list.isPlaceholderData
      ? rows.find((r) => r.id === viewing.row.id)
      : undefined;
  const viewRow = listedView ?? viewing?.row;
  useEffect(() => {
    if (listedView && viewing && listedView !== viewing.row)
      setViewing({ row: listedView });
  }, [listedView, viewing]);
  const openView = (row: Txn) => {
    setGrid((g) => ({ ...g, open: false, query: "", option: 0 }));
    setMenuRow(undefined);
    setViewing({ row });
  };
  // Read when the view has closed: the list and the active row as they are then.
  const viewReturn = useRef({ rows, row: grid.row });
  viewReturn.current = { rows, row: grid.row };
  // The keys go back to the row the view came from; if an edit took it out of the list, to
  // the row now at its place, or to the table when none is.
  const returnFocusTo = (id: string) => () => {
    const { rows: now, row } = viewReturn.current;
    const at = now.findIndex((r) => r.id === id);
    const target = at !== -1 ? at : Math.min(row, now.length - 1);
    if (target < 0) {
      tableRef.current?.focus();
      return;
    }
    setGrid((g) => (g.row === target ? g : { ...g, row: target }));
    (focusRefs.current[target] ?? tableRef.current)?.focus();
  };

  const active: Txn | undefined = rows[grid.row];
  const options = useMemo(
    () => (active ? rowOptions(active) : []),
    [active, rowOptions],
  );
  const filtered = useMemo(
    () => filterOptions(options, grid.query),
    [options, grid.query],
  );
  // A list that opens, or refilters, lands past the outcome the row already has.
  const landing = (rowOptions: PickerOption[], query: string) =>
    landingOption(filterOptions(rowOptions, query));

  // Follow the active row with focus, unless the person is typing in a filter field or is
  // on one of the header's controls (the Date order, select all), which keep it.
  useEffect(() => {
    const here = document.activeElement;
    const el = focusRefs.current[grid.row];
    if (
      el &&
      (here === document.body ||
        here === null ||
        (tableRef.current?.contains(here) && !here.closest("thead")))
    )
      el.focus();
  }, [grid.row, rows]);

  useEffect(() => {
    const id = leaving.current;
    if (!id || rows.some((r) => r.id === id)) return;
    leaving.current = undefined;
    const here = document.activeElement;
    if (here === document.body || here === null)
      (rows.length ? focusRefs.current[grid.row] : tableRef.current)?.focus();
  }, [rows, grid.row]);

  useEffect(() => {
    if (!focusAfterMonth.current || monthRow) return;
    focusAfterMonth.current = false;
    (rows.length ? focusRefs.current[grid.row] : tableRef.current)?.focus();
  }, [monthRow, rows, grid.row]);

  // The entry just added from the empty month: the button that opened its dialog left with
  // that state, so the keys land on the new row's picker, or on the table when it isn't on
  // this page. The phone list does the same for its row (below).
  // An entry just added from a tracker's page, while it counts in the period shown: the list
  // re-reads with it, then it takes focus like the empty month's.
  const [addedEntry, setAddedEntry] = useState<string>();
  const focusTarget = focusEntry ?? addedEntry;
  const listed =
    !!list.data &&
    !list.isPlaceholderData &&
    // Not the list from before the add, still on screen while it re-reads.
    !(addedEntry && list.isFetching);
  const entryFocused = useRef(onEntryFocused);
  entryFocused.current = () => {
    setAddedEntry(undefined);
    onEntryFocused?.();
  };
  useEffect(() => {
    if (!focusTarget || !wide || !listed) return;
    entryFocused.current?.();
    const at = rows.findIndex((r) => r.id === focusTarget);
    if (at === -1) {
      (tableRef.current ?? sortedRef.current)?.focus();
      return;
    }
    setGrid((g) => ({ ...g, row: at }));
    (focusRefs.current[at] ?? tableRef.current)?.focus();
  }, [focusTarget, wide, listed, rows]);

  // Click away from an open picker closes it.
  useEffect(() => {
    if (!grid.open) return;
    const close = (e: MouseEvent) => {
      if (!tableRef.current?.contains(e.target as Node))
        setGrid((g) => ({ ...g, open: false, query: "", option: 0 }));
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [grid.open]);

  const nextUnsorted = (from: number) => {
    const i = rows.findIndex(
      (r, n) => n > from && r.classification === null && r.status === "booked",
    );
    return i === -1 ? from : i;
  };

  const selectedBooked = () =>
    rows.filter((r) => grid.selected.has(r.id) && r.status === "booked");
  const fail = (e: unknown) =>
    toast.push({ kind: "error", message: errorMessage(e, t) });
  const announce = (outcome: Outcome, count: number) =>
    setAnnouncement(
      !monthly
        ? t("expenses.announce.assignedOnly", {
            outcome: outcomeName(outcome),
          })
        : t("expenses.announce.assigned", {
            outcome: outcomeName(outcome),
            count: Math.max((countsQuery.data?.triage ?? 1) - count, 0),
          }),
    );

  async function assignSelected(outcome: Outcome) {
    const targets = selectedBooked();
    if (!targets.length) return;
    setGrid((g) => ({ ...g, selected: new Set(), anchor: null }));
    try {
      await actions.assign(targets, outcome);
      announce(outcome, targets.length);
    } catch (e) {
      fail(e);
    }
  }

  /**
   * What the assignment toast (and ⇧↵) offers for one row: Create rule for a row chosen by
   * hand; Edit rule for one a rule had set, starting from the new outcome; nothing for one
   * the transfer matcher paired.
   */
  function ruleActionFor(
    row: Txn,
    outcome: Outcome,
  ): { run: () => void; action: RuleAction } | undefined {
    if (row.triage_source === "transfer_match") return undefined;
    // A pick among a rule's suggestions is that rule's: there is nothing to learn.
    if (
      outcome.kind === "category" &&
      row.suggested_rule &&
      row.shortlist.includes(outcome.category_id)
    )
      return undefined;
    // Set by a rule, or one suggests here: a different choice changes that rule, never a
    // second rule on the same words.
    const owner = row.triage_source === "rule" ? row.rule : row.suggested_rule;
    if (owner) {
      const rule = rules?.find((r) => r.id === owner.id);
      if (!rule) return undefined;
      const run = () => openRemember({ kind: "edit", rule, outcome });
      return {
        run,
        action: { label: t("expenses.remember.editRule"), onClick: run },
      };
    }
    const run = () => openRemember({ kind: "create", row, outcome });
    return { run, action: run };
  }

  /** `target` is a row the phone list chose; on the table the active row is the target. */
  async function pick(
    option: PickerOption,
    andRemember = false,
    target = active,
  ) {
    if (!target) return;
    // No category takes this row's outcome away, as ⌫ does: the same call, toast and Undo.
    if (option.kind === "none") {
      setGrid((g) => ({ ...g, open: false, query: "", option: 0 }));
      void actions.clear(target).catch(fail);
      return;
    }
    const picked = target === active ? selectedBooked() : [];
    const targets = picked.length ? picked : [target];
    const outcome = outcomeOf(option);
    // The outcome it already has: nothing to send, nothing to undo. ⇧↵ still opens the rule.
    if (option.current && targets.length === 1) {
      setGrid((g) => ({ ...g, open: false, query: "", option: 0 }));
      if (andRemember) ruleActionFor(target, outcome)?.run();
      return;
    }
    const from = grid.row;
    setGrid((g) => ({
      ...g,
      open: false,
      query: "",
      option: 0,
      selected: new Set(),
      anchor: null,
      row: target === active ? nextUnsorted(from) : g.row,
    }));
    const only = targets.length === 1 ? targets[0] : undefined;
    const learn = only ? ruleActionFor(only, outcome) : undefined;
    try {
      await actions.assign(targets, outcome, learn?.action);
      announce(outcome, targets.length);
      // ⇧↵ is assign-then-rule, for a single entry.
      if (andRemember) learn?.run();
    } catch (e) {
      fail(e);
    }
  }

  function rememberFromMenu(row: Txn) {
    const outcome = rowOutcome(row);
    if (outcome) openRemember({ kind: "create", row, outcome });
  }

  function editRuleOf(row: Txn) {
    const rule = rules?.find((r) => r.id === row.rule?.id);
    if (rule) openRemember({ kind: "edit", rule });
  }

  function run(command: Command) {
    switch (command.type) {
      case "assign": {
        const option = filtered[command.option];
        if (option) void pick(option, command.remember);
        return;
      }
      case "clear": {
        if (!active) return;
        // A dateless entry from a shared account must keep a tracker's category (its picker
        // has no No category either): say why instead of asking for the server's refusal.
        const kept = trackerOnly(active);
        if (kept) setAnnouncement(kept);
        else void actions.clear(active).catch(fail);
        return;
      }
      case "undo":
        actions.undo();
        return;
      case "open":
        if (active) openView(active);
        return;
      case "page":
        if (list.data?.next_cursor) goPage(list.data.next_cursor);
        return;
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTableElement>) {
    // The header's controls answer their own keys; the grid's are for the rows.
    if ((e.target as HTMLElement).closest("thead")) return;
    const result = reduce(
      grid,
      {
        key: e.key,
        shift: e.shiftKey,
        mod: e.metaKey || e.ctrlKey,
        alt: e.altKey,
        composing: e.nativeEvent.isComposing,
      },
      {
        rowIds: rows.map((r) => r.id),
        optionCount: filtered.length,
        sortable: active?.status === "booked",
      },
    );
    if (!result.handled) return;
    e.preventDefault();
    const next = result.state;
    const relisted =
      next.open &&
      next.option === 0 &&
      (!grid.open || next.query !== grid.query);
    setGrid(
      relisted ? { ...next, option: landing(options, next.query) } : next,
    );
    // Esc can drop a long selection in one press: say so, the rows' ticks alone are silent.
    if (grid.selected.size > 0 && next.selected.size === 0)
      setAnnouncement(t("expenses.announce.selectionCleared"));
    if (result.command) run(result.command);
  }

  // While the sorted card stands in for the table it still takes ⌘Z: the last pick can
  // always be undone.
  function onSortedKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) {
      e.preventDefault();
      actions.undo();
    }
  }

  // The open picker's key strip: ⇧↵ creates a rule, edits the one that set the row, or is
  // left out - for a pair the transfer matcher made, and for a pick that lands on several
  // selected entries (a rule is learned from one).
  const keysHint = (row: Txn) => {
    const highlighted = filtered[grid.option];
    const suggestion =
      !!row.suggested_rule &&
      highlighted?.kind === "category" &&
      highlighted.group === "shortlist";
    return t(
      row.triage_source === "transfer_match" ||
        selectedBooked().length > 1 ||
        suggestion
        ? "expenses.picker.keys.plain"
        : row.triage_source === "rule" || row.suggested_rule
          ? "expenses.picker.keys.edit"
          : "expenses.picker.keys.create",
    );
  };

  const data = list.data;
  const viewCount = (v: ExpensesView) => countsQuery.data?.[v] ?? 0;

  const clearSelection = () =>
    setGrid((g) => ({ ...g, selected: new Set(), anchor: null }));
  const bulkBar = (
    <BulkBar
      count={grid.selected.size}
      categories={scopeCategories}
      trackers={rowTrackers}
      onAssign={(o) => void assignSelected(o)}
      onClear={clearSelection}
    />
  );
  // Over their columns on the wide table, the labels are for assistive tech only and the
  // placeholder and empty options say what is shown; the phone's disclosure keeps its labels.
  const categoryChoices = groupedOptions(scopeCategories, rowTrackers, (c) => ({
    value: c.id,
    // A tracker's archived categories stay, named so, for the entries they hold.
    label: `${c.emoji} ${
      tracker && c.archived_at
        ? t("expenses.outcome.archived", { name: c.name })
        : c.name
    }`,
  }));
  const categoryFilter = (
    <Select
      label={t("expenses.table.filters.category")}
      hideLabel={wide}
      value={categoryId ?? ""}
      onChange={(e) => {
        const next = e.target.value || undefined;
        setCategoryId(next);
        onCategoryChange?.(next);
      }}
      options={[
        { value: "", label: t("expenses.table.filters.allCategories") },
        // A tracker with accounts of its own: the entries on them with no category (a
        // link may carry it after the last account left, so it stays while chosen).
        ...(tracker &&
        (tracker.ownAccountIds.length > 0 || categoryId === NO_CATEGORY)
          ? [{ value: NO_CATEGORY, label: t("trackers.entries.noCategory") }]
          : []),
        ...categoryChoices.options,
      ]}
      groups={categoryChoices.groups}
      className="w-full"
    />
  );
  // Over Description on the wide table (an entry's account is part of its meta): beside the
  // search, or under it while the two-row toolbar's Description column is under 28rem
  // (74.5rem: those 28rem plus the table's 46.5rem of fixed columns).
  const accountFilter = accounts.length > 1 && (
    <div
      className={
        wide
          ? "w-full max-w-[22rem] shrink-0 [@container(min-width:74.5rem)]:w-44"
          : "w-full"
      }
    >
      <Select
        label={t("expenses.table.filters.account")}
        hideLabel={wide}
        value={accountId ?? ""}
        onChange={(e) => setAccountId(e.target.value || undefined)}
        options={[
          { value: "", label: t("expenses.table.filters.allAccounts") },
          ...accounts.map((a) => ({ value: a.id, label: a.display_name })),
        ]}
        className="w-full"
      />
    </div>
  );
  // Capped at 22rem: a wide Description column leaves the rest empty, not the search.
  const searchFilter = (
    <div
      className={`relative ${wide ? `min-w-0 max-w-[22rem] flex-1 ${one.searchMin}` : "w-full"}`}
    >
      <Input
        ref={searchRef}
        label={t("expenses.table.filters.search")}
        hideLabel={wide}
        type="search"
        placeholder={t("expenses.table.filters.searchPlaceholder")}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="w-full pl-9"
      />
      {/* Pinned to the control's own 40px at the bottom, below the label when one shows. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute bottom-0 left-3 flex h-10 items-center text-text-muted"
      >
        <Search className="h-4 w-4" />
      </span>
    </div>
  );
  const counted = countsQuery.data;
  const allSorted =
    view === "triage" && !!counted && counted.triage === 0 && counted.all > 0;
  const sortedOnPage = rows.filter((r) => r.classification !== null).length;
  // The list keeps rows where they are once sorted; this is how a person lets them go.
  // Right after the views in both layouts; its arrival moves the filters after it.
  const hideSorted = view === "triage" && sortedOnPage > 0 && !allSorted && (
    // Secondary, not ghost: anything clickable looks like a button.
    <Button
      variant="secondary"
      className={wide ? "shrink-0" : "min-h-11"}
      onClick={() =>
        void qc.invalidateQueries({ queryKey: expensesKeys.txns(params) })
      }
    >
      {t("expenses.empty.hideSorted", { count: sortedOnPage })}
    </Button>
  );
  const latest = counted?.latest_unsorted_month;
  const nextMonth = latest && latest !== month ? latest : undefined;
  // Its own counts, so the link can say how much is waiting there.
  const nextCounts = useCounts(
    nextMonth,
    nextMonth !== undefined && monthly,
  ).data;
  // The row that had focus is gone; keep the keyboard on the card that replaced it.
  useEffect(() => {
    const here = document.activeElement;
    if (allSorted && (here === document.body || here === null))
      sortedRef.current?.focus();
  }, [allSorted]);
  // The card gave way to the table again (an undo): focus fell to the body, so put it back on
  // the restored row, or the first one, or the keys would do nothing until a click.
  useEffect(() => {
    if (allSorted) return;
    const here = document.activeElement;
    if (here === document.body || here === null)
      (focusRefs.current[grid.row] ?? focusRefs.current[0])?.focus();
    // Only when the card leaves; row moves are followed by the effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allSorted]);
  const sortedCard = allSorted && (
    <div
      ref={sortedRef}
      tabIndex={-1}
      onKeyDown={onSortedKeyDown}
      className="outline-none"
    >
      <EmptyState
        variant="inline"
        icon={<CheckCircle2 />}
        title={t(
          summaryQuery.data
            ? "expenses.empty.sorted"
            : "expenses.empty.sortedNoSpent",
          {
            month: monthName(month, words),
            count: counted.all,
            spent: summaryQuery.data
              ? formatMoney(
                  summaryQuery.data.spent,
                  summaryQuery.data.currency,
                  locale,
                )
              : "",
          },
        )}
        action={
          <div className="flex flex-col items-center gap-3">
            <Link
              to="/expenses/{-$tab}"
              params={{ tab: "overview" }}
              search={{ month }}
              className={buttonClass("primary")}
            >
              {t("expenses.empty.seeOverview")}
            </Link>
            {nextMonth && (
              <Link
                to="/expenses/{-$tab}"
                params={{ tab: undefined }}
                search={{ month: nextMonth, view: "triage" }}
                className="link text-sm"
              >
                {t("expenses.empty.nextToSort", {
                  month: nextCounts
                    ? `${monthName(nextMonth, words)} (${nextCounts.triage})`
                    : monthName(nextMonth, words),
                })}
              </Link>
            )}
          </div>
        }
      />
    </div>
  );
  // A segmented control: the chosen view is raised onto the surface, ringed and set in a
  // heavier weight, so it never rests on the tint alone. Every label stays in body text
  // because muted text on the subtle fill falls short of AA.
  const presets = (
    <div
      // A 2px gap keeps a hovered segment off the selected one; the segments' corners follow
      // the frame's, inset by its 1px border and 2px padding.
      className={`flex gap-0.5 rounded-md border border-border bg-surface-subtle p-0.5 ${wide ? "h-10 shrink-0" : "w-full"}`}
      role="group"
      aria-label={t("expenses.table.views")}
    >
      {VIEWS.map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === view}
          onClick={() => onViewChange(v)}
          className={`flex items-center justify-center whitespace-nowrap rounded-[calc(var(--radius-md)-3px)] text-sm text-text transition-colors ${wide ? "px-3" : "min-h-11 min-w-0 flex-auto flex-wrap gap-x-1 px-1.5"} ${v === view ? "bg-surface font-medium shadow-sm ring-1 ring-border" : "hover:bg-surface/60"}`}
        >
          {t(`expenses.views.${v}`)}
          {/* A pill, so "By rule 46" never reads as a rule called 46. White off the
              selected segment, where muted text on the grey would miss AA. */}
          <span
            aria-hidden="true"
            className={`${wide ? "ml-1.5" : ""} rounded-full px-1.5 text-xs tabular-nums ${v === view ? "bg-primary-subtle text-primary-subtle-text" : "bg-surface text-text-muted"}`}
          >
            {viewCount(v)}
          </span>
          {/* Heard as "By rule, 46". */}
          <span className="sr-only">{`, ${viewCount(v)}`}</span>
        </button>
      ))}
    </div>
  );
  // Rule mode: what the list holds, and the way back, where the views stand otherwise. The
  // count is the list's total, so with no filter it is the Rules tab's figure. On the table
  // the title truncates (its full text in `title`); on the phone it wraps over Back.
  const ruleTitle =
    ruleMode && data ? ruleModeTitle(ruleMode, data.total, locale, t) : "";
  const ruleHeading = ruleMode && (
    <div
      className={
        wide
          ? "flex min-w-0 flex-1 items-center gap-3"
          : "flex flex-col items-start gap-2"
      }
    >
      <p
        className={`min-h-5 text-sm font-medium text-text ${wide ? "min-w-0 truncate" : "break-words"}`}
        title={ruleTitle}
      >
        {ruleTitle}
      </p>
      <BackToMonth month={month} size={wide ? "sm" : "touch"} />
    </div>
  );
  // What leads the toolbar: rule mode's title and Back, Expenses' views, or (a tracker's
  // page) nothing.
  const heading = ruleHeading || (tracker ? null : presets);
  // A tracker's filters that match nothing: say so, and clear them in one press.
  const filtersEmpty =
    !!tracker &&
    listed &&
    !list.isFetching &&
    rows.length === 0 &&
    !!(categoryId || accountId || q);
  const clearFilters = () => {
    setCategoryId(undefined);
    onCategoryChange?.(undefined);
    setAccountId(undefined);
    setSearch("");
    setQ("");
    if (!wide) setFiltersOpen(true);
    // After the filters re-render: the phone's search lives in the disclosure.
    setTimeout(() => searchRef.current?.focus());
  };
  const noMatch = filtersEmpty && (
    <EmptyState
      variant="inline"
      title={t("trackers.entries.filtersEmpty")}
      action={
        <Button variant="secondary" onClick={clearFilters}>
          {t("trackers.entries.clearFilters")}
        </Button>
      }
    />
  );
  // No entry the rule set that year is left: every one was categorised differently since, or
  // none was ever shown (a filter narrowing to nothing keeps the toolbar, so it can be undone).
  const ruleEmpty =
    !!ruleMode &&
    !!data &&
    !list.isPlaceholderData &&
    data.total === 0 &&
    !search &&
    !q &&
    !categoryId &&
    !accountId;
  // The phone has no key hint, so with nothing to page through it has no footer at all.
  const footer = (wide || (!!data && data.total > 0)) && (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 border-t border-border text-xs text-text-muted ${wide ? "px-4 py-3" : "-mx-4 mt-3 px-4 pt-3"}`}
    >
      {wide && (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {/* How to start, until the grid has focus; then what the keys do. The one place
              the keys are described. */}
          <span>
            {t(
              focused
                ? "expenses.table.hintFocused"
                : "expenses.table.hintIdle",
            )}
          </span>
        </div>
      )}
      {data && data.total > 0 && (
        <div className="ml-auto flex items-center gap-2">
          <span className="tabular-nums">
            {t("expenses.table.range", {
              from: data.start_index + 1,
              to: data.start_index + data.items.length,
              total: data.total,
            })}
          </span>
          <Button
            variant="secondary"
            size={wide ? "sm" : "md"}
            className={wide ? "" : "min-h-11"}
            disabled={!data.prev_cursor}
            onClick={() => goPage(data.prev_cursor ?? undefined)}
          >
            {t("expenses.table.previous")}
          </Button>
          <Button
            variant="secondary"
            size={wide ? "sm" : "md"}
            className={wide ? "" : "min-h-11"}
            disabled={!data.next_cursor}
            onClick={() => goPage(data.next_cursor ?? undefined)}
          >
            {t("expenses.table.next")}
          </Button>
        </div>
      )}
    </div>
  );
  const entryScope = tracker && {
    id: tracker.id,
    name: tracker.name,
    kind: tracker.kind,
    followBy: tracker.followBy,
    ownAccountIds: tracker.ownAccountIds,
    categories: scopeCategories,
    year: tracker.period === "all" ? undefined : tracker.period,
    showYear: tracker.onShowYear,
  };
  const dialogs = (
    <>
      <div role="status" aria-live="polite" className="sr-only">
        {announcement}
      </div>
      {monthRow && (
        <MonthDialog
          key={monthRow.id}
          open
          row={monthRow}
          onClose={() => setMonthRow(undefined)}
          onSave={async (m) => {
            const at = rows.findIndex((r) => r.id === monthRow.id);
            const leaves = monthChangeDrops(monthRow, m, listMonth, rules);
            await actions.setMonth(monthRow, m);
            setMonthRow(undefined);
            if (leaves && at !== -1) {
              const left = rows.length - 1;
              setGrid((g) => ({
                ...g,
                row: Math.max(Math.min(at, left - 1), 0),
                open: false,
                query: "",
                option: 0,
              }));
              focusAfterMonth.current = true;
            }
            setAnnouncement(
              m
                ? t("expenses.month.saved", {
                    description: monthRow.description,
                    month: monthLabel(m, words),
                  })
                : t("expenses.month.resetDone", {
                    description: monthRow.description,
                  }),
            );
          }}
        />
      )}
      {remember && (
        <RememberDialog
          key={remember.n}
          open
          onClose={() => setRemember(null)}
          month={month}
          mode={remember.mode}
        />
      )}
      {linkRow && bills && (
        <ChooseBillDialog
          key={linkRow.id}
          open
          onClose={() => setLinkRow(undefined)}
          bills={bills}
          row={linkRow}
          month={month}
        />
      )}
      {searchRow && (
        <WebSearchDialog
          key={searchRow.id}
          row={searchRow}
          onClose={() => setSearchRow(undefined)}
        />
      )}
      {adding && (
        <ManualEntryDialog
          month={month}
          tracker={entryScope}
          onAdded={
            tracker
              ? (entry) => {
                  const year = Number(entry.counts_in_month.slice(0, 4));
                  // One with no date is listed under All time only, in its No date group.
                  if (
                    tracker.period === "all" ||
                    (entry.date_known && year === tracker.period)
                  )
                    setAddedEntry(entry.id);
                }
              : undefined
          }
          onClose={() => setAdding(false)}
        />
      )}
      {viewing && viewRow && (
        <TransactionView
          key={viewing.row.id}
          row={viewRow}
          categories={categories}
          trackers={rowTrackers}
          allTrackers={trackerList}
          noneLabel={tracker ? t("trackers.entries.noCategory") : undefined}
          onClose={() => setViewing(undefined)}
          returnFocus={returnFocusTo(viewing.row.id)}
          renderEditor={
            viewRow.source === "manual"
              ? (back) => (
                  <ManualEntryDialog
                    entry={viewRow}
                    month={month}
                    tracker={entryScope}
                    onSaved={(entry) =>
                      setViewing({ row: entry, savedAt: Date.now() })
                    }
                    onClose={back}
                  />
                )
              : undefined
          }
        />
      )}
    </>
  );

  if (ruleMode && ruleEmpty) {
    return (
      <div className={CARD}>
        <EmptyState
          variant="inline"
          titleAs="h2"
          icon={<Zap />}
          title={t("expenses.ruleMode.emptyTitle", {
            name: ruleName(ruleMode.rule),
            year: ruleMode.year,
          })}
          body={t("expenses.ruleMode.emptyBody", { year: ruleMode.year })}
          action={<BackToMonth month={month} size={wide ? "md" : "touch"} />}
        />
        {dialogs}
      </div>
    );
  }

  if (!wide) {
    const filterCount = [categoryId, accountId, q].filter(Boolean).length;
    const leaveSelect = () => {
      setSelectMode(false);
      setGrid((g) => ({ ...g, selected: new Set(), anchor: null }));
    };
    return (
      <div className={`${CARD} p-4`}>
        {heading}
        {hideSorted && <div className="mt-2">{hideSorted}</div>}
        {/* Not on the views' row: the three segments already take a phone's width. */}
        <div
          className={`${heading ? "mt-3" : ""} flex items-center justify-between gap-2`}
        >
          <Button
            variant="secondary"
            className="min-h-11"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((o) => !o)}
          >
            {t("expenses.mobile.filters", { count: filterCount })}
          </Button>
          <div className="flex gap-2">
            <Button
              variant={selectMode ? "primary" : "secondary"}
              className="min-h-11"
              aria-pressed={selectMode}
              onClick={() => (selectMode ? leaveSelect() : setSelectMode(true))}
            >
              {selectMode
                ? t("expenses.mobile.done")
                : t("expenses.mobile.select")}
            </Button>
            {tracker ? (
              <AddEntryButton
                month={month}
                touch
                available
                onOpen={() => setAdding(true)}
              />
            ) : (
              !ruleMode && <AddEntryButton month={month} touch />
            )}
          </div>
        </div>
        {/* In a row's reading order: its description, its account, then its category. */}
        {filtersOpen && (
          <div className="mt-3 flex flex-col gap-3">
            {searchFilter}
            {accountFilter}
            {categoryFilter}
          </div>
        )}
        {sortedCard}
        {list.isPending && (
          <Delayed>
            <div className="mt-3">
              <TableSkeleton rows={6} />
            </div>
          </Delayed>
        )}
        {noMatch}
        {!allSorted && !filtersEmpty && (
          <MobileList
            rows={rows}
            markDone={view === "triage"}
            recede={tracker ? "excluded-only" : "sorted"}
            noneLabel={tracker ? t("trackers.entries.noCategory") : undefined}
            trackerOnly={tracker ? trackerOnlySheet : undefined}
            hasPreviousPage={!!data?.prev_cursor}
            categories={categories}
            categoriesFor={pickFrom}
            trackers={rowTrackers}
            pickerTrackers={trackerList}
            showAccount={accounts.length > 1}
            onPick={(row, o) => void pick(o, false, row)}
            onRemember={(row, o) => void pick(o, true, row)}
            onClear={(row) => void actions.clear(row).catch(fail)}
            canLinkBill={linkable}
            onLinkBill={setLinkRow}
            onCountMonth={setMonthRow}
            onSearch={webSearch ? setSearchRow : undefined}
            focusRow={listed ? focusTarget : undefined}
            onRowFocused={() => entryFocused.current?.()}
            renderEditor={(row, ends) => (
              <ManualEntryDialog
                key={row.id}
                entry={row}
                month={month}
                tracker={entryScope}
                {...ends}
              />
            )}
            onDeleteEntry={removeEntry}
            selectMode={selectMode}
            selected={grid.selected}
            onToggleSelect={(row) =>
              setGrid((g) => {
                const selected = new Set(g.selected);
                if (selected.has(row.id)) selected.delete(row.id);
                else selected.add(row.id);
                return { ...g, selected };
              })
            }
          />
        )}
        {selectMode && grid.selected.size > 0 && (
          // Floats just above the bottom edge while the list scrolls under it.
          <div
            data-testid="bulk-dock"
            className="sticky bottom-0 z-10 pb-3 pt-3"
          >
            <div className="rounded-lg border border-border bg-surface p-3 shadow-md">
              <BulkBar
                layout="dock"
                count={grid.selected.size}
                categories={scopeCategories}
                trackers={rowTrackers}
                onAssign={(o) => void assignSelected(o)}
                onClear={clearSelection}
              />
            </div>
          </div>
        )}
        {dialogs}
        {footer}
      </div>
    );
  }

  // Dateless rows come last (the server's order); a header sets them apart once dated rows
  // came before them, on this page or an earlier one. A list of them alone needs none.
  const split = rows.findIndex((r) => !r.date_known);
  const grouped = split > 0 || (split === 0 && !!data?.prev_cursor);
  const renderRow = (r: Txn, i: number) => (
    <TriageRow
      key={r.id}
      ref={(el) => {
        focusRefs.current[i] = el;
      }}
      row={r}
      active={i === grid.row}
      focused={focused}
      keysHint={keysHint(r)}
      selected={grid.selected.has(r.id)}
      done={view === "triage" && r.classification !== null}
      recede={tracker ? "excluded-only" : "sorted"}
      noneLabel={tracker ? t("trackers.entries.noCategory") : undefined}
      trackerOnly={trackerOnly(r)}
      showAccount={accounts.length > 1}
      categories={categories}
      trackers={rowTrackers}
      options={i === grid.row ? filtered : []}
      open={i === grid.row && grid.open}
      query={grid.query}
      activeOption={Math.min(grid.option, Math.max(filtered.length - 1, 0))}
      onActivate={() => setGrid((g) => (g.row === i ? g : { ...g, row: i }))}
      onRowClick={() => focusRefs.current[i]?.focus()}
      onOpen={() => openView(r)}
      onToggleSelect={() =>
        setGrid((g) => {
          const selected = new Set(g.selected);
          if (selected.has(r.id)) selected.delete(r.id);
          else selected.add(r.id);
          return { ...g, selected, anchor: i };
        })
      }
      onTogglePicker={() =>
        setGrid((g) => ({
          ...g,
          row: i,
          open: !(g.open && g.row === i),
          query: "",
          option: landing(rowOptions(r), ""),
        }))
      }
      onPick={(o) => void pick(o)}
      menuOpen={menuRow === r.id}
      onMenuOpenChange={(o) => setMenuRow(o ? r.id : undefined)}
      onClear={() => void actions.clear(r).catch(fail)}
      onEditRule={() => editRuleOf(r)}
      onRemember={() => rememberFromMenu(r)}
      onLinkBill={linkable(r) ? () => setLinkRow(r) : undefined}
      onCountIn={() => setMonthRow(r)}
      onSearch={webSearch ? setSearchRow : undefined}
      onDeleteEntry={() => removeEntry(r)}
      onHoverOption={(n) => setGrid((g) => ({ ...g, option: n }))}
    />
  );
  const bulk = grid.selected.size > 0;
  // Last on the views' row on two rows, last of all on one; the bulk bar stands in for it.
  const addEntry = !bulk && !ruleMode && (
    <AddEntryButton
      month={month}
      className={oneRow ? "shrink-0" : "ml-auto"}
      available={tracker ? true : undefined}
      onOpen={() => setAdding(true)}
    />
  );
  return (
    <div className={CARD}>
      {/* While rows are selected the header takes their tint and stays in view, so the bulk
          actions are at hand however far down the selection went. */}
      <div
        className={`border-b border-border ${bulk ? "sticky top-0 z-20 rounded-t-lg bg-primary-subtle" : ""}`}
      >
        {/* The card's width picks the layout (see ONE_ROW). Each control is rendered once
            and only its classes change, so focus and typed text survive a resize; only Add
            transaction, which holds nothing typed, moves to keep the tab order. */}
        <div ref={toolbarRef} className="[container-type:inline-size]">
          {/* The table's own columns, with no padding of its own (the table has none), so
              each filter sits over the column it filters.
              - One row: views, Hide categorised, search and account over select to
                Description; Amount empty; the category filter and Add over Category to the
                actions. The bulk bar takes the whole row, Add included.
              - Two rows (the cells are `contents`, their controls placed on this grid):
                views, Hide categorised and Add across the first; then search and account
                over Description, the category filter over Category. The bulk bar takes the
                first row.
              The filters leave with the table when the sorted card stands in for it. */}
          <div
            data-testid="table-toolbar"
            className={`grid ${cols.columns} items-center gap-y-3 py-3`}
          >
            {bulk && (
              <div className="col-span-full row-start-1 flex min-h-10 items-center px-4">
                {bulkBar}
              </div>
            )}
            <div
              className={`contents ${cols.left} min-w-0 items-center gap-3 pl-4 pr-3 ${bulk ? one.hidden : one.flex}`}
            >
              {!bulk && (
                <div
                  className={`col-span-full row-start-1 flex flex-wrap items-center gap-3 px-4 ${one.contents}`}
                >
                  {heading}
                  {hideSorted}
                  {!oneRow && addEntry}
                </div>
              )}
              {/* cols.description is the Description column. */}
              {!allSorted && (
                <div
                  className={`${cols.description} row-start-2 flex min-w-0 flex-col gap-3 px-3 [@container(min-width:74.5rem)]:flex-row ${one.contents}`}
                >
                  {searchFilter}
                  {accountFilter}
                </div>
              )}
            </div>
            {!bulk && <div className={`hidden ${one.block}`} />}
            <div
              className={`contents col-span-3 min-w-0 items-center justify-end gap-2 pl-2 pr-3 ${bulk ? one.hidden : one.flex}`}
            >
              {!allSorted && (
                // cols.category is the Category column. px-2 on two rows, like the
                // Category header; on one row the cell's pl-2. Either way level with the
                // pickers' left edge.
                <div
                  className={`${cols.category} row-start-2 min-w-0 flex-1 self-start px-2 ${one.px0}`}
                >
                  {categoryFilter}
                </div>
              )}
              {oneRow && addEntry}
            </div>
          </div>
        </div>
      </div>
      {sortedCard}
      {noMatch}
      {!allSorted && !filtersEmpty && (
        <table
          ref={tableRef}
          role="grid"
          // Not a tab stop: only where focus lands when the list empties under it.
          tabIndex={-1}
          aria-label={t("expenses.table.label")}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null))
              setFocused(false);
          }}
          // Fixed layout: sorting or selecting a row never moves a column.
          className="w-full table-fixed text-sm"
        >
          <thead className="text-left">
            {/* Sticky per cell (Safari ignores it on <thead>); the inset line keeps the
                header's edge once the rows' own top borders have scrolled away under it. */}
            <tr className="[&>th]:sticky [&>th]:top-0 [&>th]:z-10 [&>th]:bg-surface [&>th]:shadow-[inset_0_-1px_0_rgb(var(--border))]">
              <th scope="col" className={`${HEAD} w-10 pl-4 pr-2`}>
                <span className="flex items-center">
                  <SelectAll
                    ids={rows.map((r) => r.id)}
                    selected={grid.selected}
                    onChange={(selected) => {
                      setGrid((g) => ({ ...g, selected, anchor: null }));
                      setAnnouncement(
                        selected.size
                          ? t("expenses.announce.selected", {
                              count: selected.size,
                            })
                          : t("expenses.announce.selectionCleared"),
                      );
                    }}
                  />
                </span>
              </th>
              <th
                scope="col"
                aria-sort={oldestFirst ? "ascending" : "descending"}
                className={`${HEAD} w-28 px-2`}
              >
                {/* The one column that reorders: its arrow always shows which way it runs.
                    The name says the order in words, never "sort". */}
                <button
                  type="button"
                  onClick={() => {
                    onOrderChange(!oldestFirst);
                    setAnnouncement(
                      t(
                        oldestFirst
                          ? "expenses.announce.newestFirst"
                          : "expenses.announce.oldestFirst",
                      ),
                    );
                  }}
                  className="inline-flex h-6 cursor-pointer items-center gap-1 rounded px-1 transition-colors hover:text-text"
                >
                  {t("expenses.table.date")}
                  <span className="sr-only">
                    {t(
                      oldestFirst
                        ? "expenses.table.oldestFirst"
                        : "expenses.table.newestFirst",
                    )}
                  </span>
                  {oldestFirst ? (
                    <ArrowUp aria-hidden="true" className="h-3.5 w-3.5" />
                  ) : (
                    <ArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
                  )}
                </button>
              </th>
              {/* The rows' web search, before their description (Expenses only). */}
              {webSearch && (
                <th scope="col" className={`${HEAD} w-9 px-0.5`}>
                  <span className="sr-only">
                    {t("expenses.table.webSearch")}
                  </span>
                </th>
              )}
              <th scope="col" className={TH}>
                {t("expenses.table.description")}
              </th>
              {/* Wide enough for a signed five-figure amount plus the "refund" / "reversal" word. */}
              <th scope="col" className={`${TH} w-44 text-right`}>
                {t("expenses.table.amount")}
              </th>
              {/* Lined up with the trigger's left edge, field or chip. Wide enough for a
                  name and its Rule badge side by side. */}
              <th scope="col" className={`${HEAD} w-64 px-2`}>
                {t("expenses.table.category")}
              </th>
              {/* Beside the ⋯ that edits the rule its lightning names. */}
              <th scope="col" className={`${HEAD} w-20 px-2 text-center`}>
                {t("expenses.table.byRule")}
              </th>
              <th scope="col" className={`${HEAD} w-11 pr-3`}>
                <span className="sr-only">{t("expenses.table.actions")}</span>
              </th>
            </tr>
          </thead>
          {!grouped ? (
            <tbody>{rows.map(renderRow)}</tbody>
          ) : (
            <>
              {split > 0 && (
                <tbody>{rows.slice(0, split).map(renderRow)}</tbody>
              )}
              {/* After every dated row, in both orders (the server's): a group of their
                  own, under a header that is no grid row for the keys (UX §3.2). */}
              <tbody>
                <tr className="border-t border-border">
                  <th
                    scope="rowgroup"
                    colSpan={webSearch ? 8 : 7}
                    className="h-10 bg-surface-subtle px-4 text-left text-xs font-medium text-text-muted"
                  >
                    {t("trackers.entries.noDate")}
                  </th>
                </tr>
                {rows.slice(split).map((r, i) => renderRow(r, split + i))}
              </tbody>
            </>
          )}
        </table>
      )}
      {list.isPending && (
        <Delayed>
          <div className="px-4 py-3">
            <TableSkeleton rows={6} />
          </div>
        </Delayed>
      )}
      {dialogs}
      {footer}
    </div>
  );
}

/**
 * The header's box over the rows' boxes: ticks every row on this page, or clears them once
 * all are ticked; part-way it shows a dash. Its name stays put while its state changes.
 */
function SelectAll({
  ids,
  selected,
  onChange,
}: {
  ids: string[];
  selected: ReadonlySet<string>;
  onChange: (selected: Set<string>) => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLInputElement>(null);
  const ticked = ids.filter((id) => selected.has(id)).length;
  const all = ids.length > 0 && ticked === ids.length;
  const some = ticked > 0 && !all;
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = some;
  }, [some]);
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={all}
      aria-checked={some ? "mixed" : all}
      disabled={ids.length === 0}
      onChange={() => onChange(all ? new Set() : new Set(ids))}
      aria-label={t("expenses.table.selectAll")}
    />
  );
}
