import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Check, Pencil, Zap } from "lucide-react";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { IconButton } from "@/shared/ui/IconButton";
import { Input } from "@/shared/ui/Input";
import { Switch } from "@/shared/ui/Switch";
import type { Tracker } from "@/features/trackers/api";
import type { Txn } from "../api";
import { ruleName } from "../rules/ruleName";
import { countsInNote } from "./countsIn";
import { BottomSheet } from "./BottomSheet";
import { rawText } from "./rawText";
import { NO_FACTS, trackerFacts } from "./trackerRows";
import {
  amountGreen,
  amountTone,
  OutcomeLabel,
  RuleBadge,
  setByWords,
} from "./OutcomeTag";
import {
  filterOptions,
  optionsForRow,
  type PickerOption,
} from "./pickerOptions";
import { useTransactionFacts } from "./transactionFacts";
import { WebSearchControl } from "./WebSearchControl";

/** How an entry's editor, handed over from its sheet, ends. */
export type EditorEnds = {
  /** The entry as saved: the sheet that comes back shows it. */
  onSaved: (entry: Txn) => void;
  /** Cancel, Escape, and after Save: back to the sheet, on the pencil. */
  onClose: () => void;
  /** Its × and backdrop: everything closes, and the keys go back to the row. */
  onDismiss: () => void;
};

type Props = {
  rows: Txn[];
  /** To categorise view only: categorised rows stay in place, marked done. */
  markDone?: boolean;
  categories: Category[];
  /** The categories a row's sheet offers, when they differ by row (a tracker's page). */
  categoriesFor?: (row: Txn) => Category[];
  /** Every tracker, in Expenses: as `TriageRow`'s. Left out on a tracker's own page. */
  trackers?: Tracker[];
  /** Every tracker, for grouping the sheet's categories (a tracker's page too). */
  pickerTrackers?: Tracker[];
  showAccount: boolean;
  onPick: (row: Txn, option: PickerOption) => void;
  onRemember: (row: Txn, option: PickerOption) => void;
  onClear: (row: Txn) => void;
  onCountMonth: (row: Txn) => void;
  /** Whether the sheet offers "Link to recurring bill" for this entry. */
  canLinkBill?: (row: Txn) => boolean;
  onLinkBill?: (row: Txn) => void;
  /** Search this row on the web: the in-app results, when a Brave key is set. */
  onSearch?: (row: Txn) => void;
  /** A row to put focus on once (an entry just added from the empty month); the first row
   *  when it isn't on this page. */
  focusRow?: string;
  onRowFocused?: () => void;
  /**
   * Entries added by hand only: they are the household's to edit or delete. Their editor
   * (`ManualEntryDialog`), opened from the sheet's pencil in its place.
   */
  renderEditor?: (row: Txn, ends: EditorEnds) => ReactNode;
  onDeleteEntry?: (row: Txn) => void;
  selectMode: boolean;
  selected: ReadonlySet<string>;
  onToggleSelect: (row: Txn) => void;
  /** Which rows step back: as `TriageRow`'s `recede`. */
  recede?: "sorted" | "excluded-only";
  /** What an uncategorised row says in place of the outcome; Expenses' hint by default. */
  noneLabel?: string;
  /** As `TriageRow`'s, per row: the note when the row may only take the tracker's categories. */
  trackerOnly?: (row: Txn) => string | undefined;
  /** An earlier page exists: dated rows came before this one's, whatever it starts with. */
  hasPreviousPage?: boolean;
};

/** Whether option `n` is the first of a tracker's group. */
const startsGroup = (options: PickerOption[], n: number) => {
  const o = options[n];
  const prev = options[n - 1];
  return (
    o?.kind === "category" &&
    o.group === "tracker" &&
    !(
      prev?.kind === "category" &&
      prev.group === "tracker" &&
      prev.trackerId === o.trackerId
    )
  );
};

const optionText = (o: PickerOption) =>
  o.kind === "category" ? `${o.emoji} ${o.label}` : o.label;

// One cell of the sheet's action grid: a long label wraps rather than widening its column.
const SHEET_ACTION = "w-full text-center";

/** The phone's transaction list: tap a row for the full picker, or a chip for a suggestion. */
export function MobileList({
  rows,
  markDone = false,
  categories,
  categoriesFor,
  trackers,
  pickerTrackers,
  showAccount,
  onPick,
  onRemember,
  onClear,
  onCountMonth,
  canLinkBill,
  onLinkBill,
  onSearch,
  focusRow,
  onRowFocused,
  renderEditor,
  onDeleteEntry,
  selectMode,
  selected,
  onToggleSelect,
  recede = "sorted",
  noneLabel,
  trackerOnly,
  hasPreviousPage = false,
}: Props) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const words = displayLocale(i18n.language, locale);
  // The entry whose sheet is open. It follows the list by id while the list holds it, and keeps
  // its last copy once it doesn't. After an edit's Save it is the saved entry (`savedIn`: the
  // list as it was then) until the list has read again: the copy from before is never shown.
  const [sheet, setSheet] = useState<{ row: Txn; savedIn?: Txn[] }>();
  // While the pencil's editor is open the sheet is closed, its entry kept to come back to.
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState("");
  const [learn, setLearn] = useState(false);
  const listedSheet =
    sheet && sheet.savedIn !== rows
      ? rows.find((r) => r.id === sheet.row.id)
      : undefined;
  const sheetRow = listedSheet ?? sheet?.row;
  useEffect(() => {
    if (listedSheet && sheet && listedSheet !== sheet.row)
      setSheet({ row: listedSheet });
  }, [listedSheet, sheet]);
  const sheetPending = sheetRow?.status === "pending";
  const offered = (row: Txn) => categoriesFor?.(row) ?? categories;
  const optionsOf = (row: Txn) =>
    optionsForRow({
      row,
      categories: offered(row),
      trackers: pickerTrackers ?? trackers,
      locale,
      t,
      categoriesOnly: !!trackerOnly?.(row),
    });
  const sheetNote = sheetRow && trackerOnly?.(sheetRow);
  // Cheap enough per render: one row's options, filtered.
  const sheetOptions = sheetRow
    ? filterOptions(optionsOf(sheetRow), query)
    : [];
  const rowButtons = useRef(new Map<string, HTMLButtonElement>());
  const rowFocused = useRef(onRowFocused);
  rowFocused.current = onRowFocused;
  useEffect(() => {
    if (!focusRow) return;
    rowFocused.current?.();
    const first = rows[0] && rowButtons.current.get(rows[0].id);
    (rowButtons.current.get(focusRow) ?? first)?.focus();
  }, [focusRow, rows]);
  // Back from the editor, focus lands on the pencil (as in a view dialog), not on Close.
  const pencilRef = useRef<HTMLButtonElement>(null);
  const [backFromEdit, setBackFromEdit] = useState(false);
  const close = () => {
    setEditing(false);
    setSheet(undefined);
  };
  // Closed by the person (× or Escape, here or in the editor): the keys go back to the row,
  // once nothing modal is left open over it. If an edit took it out of the list, to the row
  // now at its place, else the first (as `focusRow`).
  const openedAt = useRef(-1);
  const returnTo = useRef<string>();
  const closeAll = () => {
    returnTo.current = sheetRow?.id;
    close();
  };
  useLayoutEffect(() => {
    if (sheet || !returnTo.current) return;
    const button = (id?: string) =>
      id ? rowButtons.current.get(id) : undefined;
    (
      button(returnTo.current) ??
      button(rows[openedAt.current]?.id) ??
      button(rows[0]?.id)
    )?.focus();
    returnTo.current = undefined;
    // Only when the sheet has just closed: the rows as they are then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sheet]);
  const open = (row: Txn) => {
    openedAt.current = rows.findIndex((r) => r.id === row.id);
    setQuery("");
    setLearn(false);
    setBackFromEdit(false);
    setEditing(false);
    setSheet({ row });
  };
  // Read when the editor saves: the list as it is then.
  const latestRows = useRef(rows);
  latestRows.current = rows;
  const editorEnds: EditorEnds = {
    onSaved: (entry) => setSheet({ row: entry, savedIn: latestRows.current }),
    onClose: () => {
      setBackFromEdit(true);
      setEditing(false);
    },
    onDismiss: closeAll,
  };
  const canEdit =
    !!sheetRow &&
    !sheetPending &&
    sheetRow.source === "manual" &&
    renderEditor !== undefined;
  const choose = (row: Txn, option: PickerOption) => {
    close();
    // No category only takes the outcome away: there is nothing for a rule to learn.
    if (option.kind === "none") onClear(row);
    else if (learn) onRemember(row, option);
    else onPick(row, option);
  };

  const item = (r: Txn) => {
    const dated = r.date_known;
    const date = new Intl.DateTimeFormat(words, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${r.effective_date}T00:00:00Z`));
    const amount = formatMoney(r.amount, r.currency, locale, {
      signDisplay: "exceptZero",
    });
    const pending = r.status === "pending";
    const sorted = r.classification !== null;
    const isSelected = selectMode && selected.has(r.id);
    const done = markDone && sorted;
    const tone = amountTone(r, categories);
    const facts = trackers ? trackerFacts(r, categories, trackers) : NO_FACTS;
    const elsewhere = r.counted_elsewhere;
    const steppedBack =
      recede === "excluded-only"
        ? pending ||
          r.classification === "transfer" ||
          r.classification === "excluded"
        : sorted || pending || elsewhere;
    // Bold marks what is still to categorise; on a tracker's page nothing has to be.
    const bold = recede !== "excluded-only" && !steppedBack;
    // The third line: where the entry counts, and whether it was added by hand.
    const note = [
      dated && countsInNote(r, date, words, t)?.note,
      r.source === "manual" && t("expenses.manual.byHand"),
    ]
      .filter(Boolean)
      .join(" · ");
    const body = (
      <>
        <span className="flex items-baseline justify-between gap-3">
          <span className="flex min-w-0 items-baseline">
            {done && (
              <>
                <Check
                  aria-hidden="true"
                  className="mr-1.5 h-4 w-4 shrink-0 self-center text-success"
                  strokeWidth={3}
                />
                <span className="sr-only">
                  {t("expenses.table.categorised")}
                </span>
              </>
            )}
            <span
              className={`truncate ${bold ? "font-medium" : ""} ${done ? "text-text" : ""}`}
            >
              {r.description}
            </span>
            {/* Beside the description, never truncated. */}
            {facts.notCounted && (
              <span className="ml-2 shrink-0 self-center">
                <Badge>{t("expenses.outcome.notCounted")}</Badge>
              </span>
            )}
          </span>
          <span className="shrink-0 tabular-nums">
            {/* The bank's sign stays; against the category's kind, a word says
                      what it means. */}
            {tone.against && (
              <span
                className={`mr-1.5 text-xs ${isSelected ? "" : "text-text-muted"}`}
              >
                {t(`expenses.outcome.${tone.against}`)}
              </span>
            )}
            <span
              className={`font-medium ${amountGreen(r, categories, facts) ? "text-success" : ""}`}
            >
              {amount}
            </span>
          </span>
        </span>
        {/* Muted text falls short of AA on the selected tint, so a selected row's
                  details take the body colour. */}
        <span
          className={`flex min-w-0 items-center gap-2 text-xs ${isSelected ? "text-text" : "text-text-muted"}`}
        >
          <span className="shrink-0 tabular-nums">
            {/* In words: no column header here explains a dash. */}
            {dated ? date : t("trackers.entries.noDate")}
            {showAccount && ` · ${r.account_name}`}
          </span>
          {sorted && !pending ? (
            // A flex line, not a truncating text span: there the chip, one atomic
            // inline box, was cut whole to "✓ …"; here it shrinks and its own name
            // and tracker prefix truncate.
            <span className="flex min-w-0 items-center">
              <span aria-hidden="true" className="shrink-0 pr-1">
                ✓
              </span>
              <OutcomeLabel
                row={r}
                categories={categories}
                trackers={trackers}
              />
            </span>
          ) : (
            <span className="min-w-0 truncate">
              {pending ? (
                <>
                  <Badge tone="warning">{t("expenses.outcome.pending")}</Badge>{" "}
                  {t("expenses.outcome.sortOnceBooked")}
                </>
              ) : (
                // A hint, in the line's own muted colour: the whole row is the
                // button that opens the sheet, so nothing here looks like a link.
                <span>
                  {facts.uncategorisedIn?.name ??
                    noneLabel ??
                    t("expenses.mobile.chooseHint")}
                  <span aria-hidden="true"> ›</span>
                </span>
              )}
            </span>
          )}
          {!pending && <RuleBadge row={r} />}
        </span>
        {/* Its own line: the outcome chip above is the part that truncates. */}
        {note && (
          <span
            className={`text-xs ${isSelected ? "text-text" : "text-text-muted"}`}
          >
            {note}
          </span>
        )}
      </>
    );
    const chips = pending
      ? []
      : optionsOf(r).filter(
          (o) => o.kind === "category" && o.group === "shortlist",
        );
    return (
      <li
        key={r.id}
        className={`transition-colors ${isSelected ? "bg-primary-subtle" : done ? "bg-success/10" : ""}`}
      >
        {pending && selectMode ? (
          <div className="flex min-h-11 flex-col justify-center gap-1 px-4 py-2.5 text-sm text-text-muted">
            {body}
          </div>
        ) : selectMode ? (
          <label className="flex min-h-11 cursor-pointer items-center gap-3 px-4 py-2.5 text-sm text-text">
            <input
              type="checkbox"
              className="h-5 w-5 shrink-0"
              checked={selected.has(r.id)}
              onChange={() => onToggleSelect(r)}
              aria-label={t("expenses.table.select", {
                description: r.description,
              })}
            />
            <span className="flex min-w-0 flex-1 flex-col gap-1">{body}</span>
          </label>
        ) : (
          <button
            ref={(el) => {
              if (el) rowButtons.current.set(r.id, el);
              else rowButtons.current.delete(r.id);
            }}
            type="button"
            onClick={() => open(r)}
            // The row is the scroll box's full width: the ring goes inside it.
            // A pending row opens the sheet too: it says why the row waits.
            className={`flex min-h-11 w-full flex-col justify-center gap-1 px-4 py-2.5 text-left text-sm transition-colors hover:bg-surface-subtle/60 focus-visible:outline-offset-[-2px] ${steppedBack && !done ? "text-text-muted" : "text-text"}`}
          >
            {body}
          </button>
        )}
        {!selectMode && !sorted && chips.length > 0 && (
          <div className="flex flex-wrap gap-2 px-4 pb-3">
            {chips.map((o) => (
              <button
                key={o.key}
                type="button"
                onClick={() => onPick(r, o)}
                className="min-h-11 rounded-md border border-border-strong bg-surface px-3 text-sm text-text transition-colors hover:bg-surface-subtle"
              >
                {optionText(o)}
              </button>
            ))}
          </div>
        )}
      </li>
    );
  };
  // Dateless rows come after every dated one (the server's order): under their own heading
  // once dated rows came before them, on this page or an earlier one (UX §3.2).
  const split = rows.findIndex((r) => !r.date_known);
  const grouped = split !== -1 && (split > 0 || hasPreviousPage);
  // Edge to edge inside the card, so each row's tap target spans the full width.
  const LIST = "-mx-4 divide-y divide-border border-t border-border";

  return (
    <>
      {grouped ? (
        <>
          {split > 0 && (
            <section>
              <ul className={`mt-3 ${LIST}`}>
                {rows.slice(0, split).map(item)}
              </ul>
            </section>
          )}
          <section className={split > 0 ? "" : "mt-3"}>
            <h3 className="-mx-4 flex h-10 items-center border-t border-border bg-surface-subtle px-4 text-left text-xs font-medium text-text-muted">
              {t("trackers.entries.noDate")}
            </h3>
            <ul className={LIST}>{rows.slice(split).map(item)}</ul>
          </section>
        </>
      ) : (
        <ul className={`mt-3 ${LIST}`}>{rows.map(item)}</ul>
      )}
      <BottomSheet
        open={!!sheetRow && !editing}
        onClose={closeAll}
        title={sheetRow?.description ?? ""}
        initialFocus={backFromEdit ? pencilRef : undefined}
        // Left of Close, which keeps the outer corner: an entry added by hand is edited here.
        actions={
          canEdit && (
            <IconButton
              ref={pencilRef}
              variant="secondary"
              label={t("expenses.manual.edit")}
              onClick={() => setEditing(true)}
              className="h-11 w-11"
              icon={<Pencil aria-hidden="true" className="h-5 w-5" />}
            />
          )
        }
        // Left of the description, as in the table, never among the actions. The results
        // open over the sheet, which stays: closing them comes back here to pick the
        // category just looked up. A pending entry offers this alone; an entry typed by
        // hand has nothing to look up.
        leading={
          sheetRow &&
          onSearch &&
          sheetRow.source !== "manual" && (
            <WebSearchControl
              row={sheetRow}
              size="md"
              className="h-11 w-11"
              tabbable
              onOpenResults={onSearch}
            />
          )
        }
      >
        {sheetRow && (
          <SheetFacts
            row={sheetRow}
            categories={categories}
            trackers={trackers}
            allTrackers={pickerTrackers ?? trackers ?? []}
          />
        )}
        {sheetRow && !sheetPending && (
          <>
            {/* 16px text: anything smaller makes iOS zoom the page on focus. */}
            <Input
              type="search"
              label={t("expenses.mobile.search")}
              hideLabel
              placeholder={t("expenses.mobile.search")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="min-h-11 w-full text-base"
            />
            {/* The ⇧↵ of the phone: create a rule, or update the one that set this row.
                A pair the transfer matcher made gets neither. */}
            {sheetRow.triage_source !== "transfer_match" && (
              <Switch
                checked={learn}
                onChange={setLearn}
                label={
                  sheetRow.triage_source === "rule" && sheetRow.rule?.pattern
                    ? t("expenses.mobile.editRule", {
                        pattern: ruleName(sheetRow.rule),
                      })
                    : t("expenses.mobile.remember")
                }
              />
            )}
            <ul className="-mx-2 flex min-h-0 flex-1 flex-col overflow-y-auto">
              {sheetOptions.length === 0 && (
                <li className="px-3 py-2 text-sm text-text-muted">
                  {t("expenses.picker.noMatch")}
                </li>
              )}
              {sheetOptions.map((o, n) => (
                <li key={o.key}>
                  {/* A tracker's categories sit under its name. */}
                  {o.kind === "category" && startsGroup(sheetOptions, n) && (
                    <span className="block px-2 pb-1 pt-3 text-xs font-medium text-text-muted">
                      {o.trackerName}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => choose(sheetRow, o)}
                    // No category is no outcome: muted, like the table's.
                    className={`flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-left text-sm transition-colors hover:bg-surface-subtle focus-visible:outline-offset-[-2px] ${o.kind === "none" ? "text-text-muted" : "text-text"}`}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {optionText(o)}
                    </span>
                    {o.kind === "category" && o.against && " "}
                    {o.kind === "category" && o.against && (
                      <span className="shrink-0 text-xs text-text-muted">
                        {t(
                          o.against === "refund"
                            ? "expenses.picker.asRefund"
                            : "expenses.picker.reducesIncome",
                        )}
                      </span>
                    )}
                    {/* Suggested by the rule that matched this entry: the table's lightning. */}
                    {o.kind === "category" && o.group === "shortlist" && (
                      <span className="flex shrink-0 items-center text-text-muted">
                        <Zap aria-hidden="true" className="h-3.5 w-3.5" />
                        <span className="sr-only">
                          {t("expenses.picker.suggestedSr")}
                        </span>
                      </span>
                    )}
                    {/* What the row already has: tapping it again only closes the sheet. A
                        check alone; assistive tech hears ", current". */}
                    {o.current && (
                      <span className="flex shrink-0 items-center text-text-muted">
                        <Check aria-hidden="true" className="h-4 w-4" />
                        <span className="sr-only">
                          {t("expenses.picker.currentSr")}
                        </span>
                      </span>
                    )}
                  </button>
                  {/* No category stands apart from the outcomes below it. */}
                  {o.kind === "none" && (
                    <span
                      aria-hidden="true"
                      className="mx-2 my-1 block h-px bg-border"
                    />
                  )}
                </li>
              ))}
            </ul>
            {sheetNote && (
              // Flush with the options' text: their list's -mx-2 and their own px-2.
              <p className="py-2 text-xs text-text-muted">{sheetNote}</p>
            )}
          </>
        )}
        {/* The sheet's actions, in one compact group that leaves the category list the room:
            two columns, in pairs, in order. An odd last one keeps its column. Nothing to
            offer, no gap. */}
        {sheetRow && (
          <div className="grid grid-cols-2 gap-2 empty:hidden">
            {!sheetPending && onLinkBill && canLinkBill?.(sheetRow) && (
              <Button
                variant="secondary"
                onClick={() => {
                  close();
                  onLinkBill(sheetRow);
                }}
                className={SHEET_ACTION}
              >
                {t("expenses.menu.linkBill")}
              </Button>
            )}
            {!sheetPending &&
              sheetRow.status === "booked" &&
              sheetRow.date_known && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    close();
                    onCountMonth(sheetRow);
                  }}
                  className={SHEET_ACTION}
                >
                  {t("expenses.menu.countInMonth")}
                </Button>
              )}
            {!sheetPending && sheetRow.source === "manual" && onDeleteEntry && (
              <Button
                variant="secondary"
                onClick={() => {
                  close();
                  onDeleteEntry(sheetRow);
                }}
                className={SHEET_ACTION}
              >
                {t("expenses.manual.delete")}
              </Button>
            )}
          </div>
        )}
      </BottomSheet>
      {editing && sheetRow && renderEditor?.(sheetRow, editorEnds)}
    </>
  );
}

/**
 * The phone's view of an entry (row view dialog, spec §1.2), under the sheet's title and
 * before its search: the signed amount, its date and account, then only the facts there are.
 * The pencil, or why there is none, says what can be changed.
 */
function SheetFacts({
  row: r,
  categories,
  trackers,
  allTrackers,
}: {
  row: Txn;
  categories: Category[];
  trackers?: Tracker[];
  allTrackers: Tracker[];
}) {
  const { t } = useTranslation();
  const {
    words,
    pending,
    amount,
    against,
    green,
    date,
    shortDate,
    facts,
    notCounted,
    ownTracker,
    transfer,
    note,
  } = useTransactionFacts(r, { categories, trackers, allTrackers });
  const bankText = rawText(r);
  const setBy = setByWords(r, t);
  // "Booked 27 Sept · counts in October · set by hand": the row's note, in full.
  const countsIn = r.date_known
    ? countsInNote(r, shortDate(r.effective_date), words, t)?.title
    : undefined;
  return (
    <div data-testid="sheet-facts" className="flex flex-col gap-1 text-sm">
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="tabular-nums">
          {/* The bank's sign stays; against the category's kind, a word says what it means. */}
          {against && (
            <span className="mr-1.5 text-xs text-text-muted">
              {t(`expenses.outcome.${against}`)}
            </span>
          )}
          <span className={`font-medium ${green ? "text-success" : ""}`}>
            {amount}
          </span>
        </span>
        <span className="text-text-muted">
          {[date, r.account_name, ownTracker?.name].filter(Boolean).join(" · ")}
        </span>
      </p>
      {/* The bank's own words, which the row leaves out: what the description was
          cleaned from. */}
      {bankText && (
        <p className="line-clamp-3 break-words text-xs text-text-muted">
          {t("expenses.mobile.bankText", { text: bankText })}
        </p>
      )}
      {countsIn && <p className="text-text-muted">{countsIn}</p>}
      {transfer && <p className="text-text-muted">{transfer}</p>}
      {!pending && setBy && (
        <p className="text-text-muted">{setBy.description}</p>
      )}
      {facts.notCounted && (
        <p className="text-text-muted">
          <Badge>{t("expenses.outcome.notCounted")}</Badge> {notCounted}
        </p>
      )}
      {/* Why there is no pencil. A pending entry's reason is what the sheet is for: body text. */}
      {note && (
        <p className={pending ? "text-text" : "text-xs text-text-muted"}>
          {note}
        </p>
      )}
    </div>
  );
}
