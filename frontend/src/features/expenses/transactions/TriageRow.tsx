import { forwardRef } from "react";
import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Category } from "@/features/categories/useCategories";
import { useLocale } from "@/features/household/useLocale";
import { displayLocale, formatMoney } from "@/shared/format";
import { Badge } from "@/shared/ui/Badge";
import { Tooltip } from "@/shared/ui/Tooltip";
import { useRowOpen } from "@/shared/ui/rowOpen";
import type { Tracker } from "@/features/trackers/api";
import type { Txn } from "../api";
import { ruleName } from "../rules/ruleName";
import { CategoryPicker } from "./CategoryPicker";
import {
  amountTone,
  SetByBadge,
  useOutcomeParts,
  useSetBy,
} from "./OutcomeTag";
import type { PickerOption } from "./pickerOptions";
import { useCountsIn } from "./countsIn";
import { NO_FACTS, trackerFacts } from "./trackerRows";
import { rawText } from "./rawText";
import { RowMenu, type MenuItem } from "./RowMenu";
import { WebSearchControl } from "./WebSearchControl";

type Props = {
  /** Called for a click on the row's own surface (no control): puts keyboard focus on the row. */
  onRowClick?: () => void;
  /** Opens the row's view: a click on its date, description, amount or By rule. */
  onOpen?: () => void;
  row: Txn;
  active: boolean;
  /** The table has focus: only then does the active row show its bar. */
  focused: boolean;
  selected: boolean;
  /** To categorise view only: this row is categorised and stays in place, marked done. */
  done?: boolean;
  showAccount: boolean;
  categories: Category[];
  /**
   * Every tracker, in Expenses: a tracker's category reads with its name in front, an
   * uncounted one says so, and an entry on a tracker's own account names the tracker. Left
   * out on a tracker's own page, which is the tracker.
   */
  trackers?: Tracker[];
  options: PickerOption[];
  open: boolean;
  query: string;
  activeOption: number;
  onActivate: () => void;
  onToggleSelect: () => void;
  onTogglePicker: () => void;
  onPick: (o: PickerOption) => void;
  onHoverOption: (n: number) => void;
  onClear: () => void;
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  onEditRule?: () => void;
  onRemember?: () => void;
  /** Offered only when the entry can be linked to a recurring bill. */
  onLinkBill?: () => void;
  onCountIn?: () => void;
  /** Search this row on the web: the in-app results, when a Brave key is set. */
  onSearch?: (row: Txn) => void;
  /** Entries added by hand only: they are the household's to delete. */
  onDeleteEntry?: () => void;
  /** The open picker's key strip: what ⇧↵ does on this row decides its wording. */
  keysHint?: string;
  /**
   * Which rows step back. "sorted" (Expenses): every categorised row, pending and those
   * counted elsewhere, so the ones still to do lead. "excluded-only" (a tracker's page,
   * where categorised rows are the content and a category is optional): only transfers,
   * exclusions and pending entries.
   */
  recede?: "sorted" | "excluded-only";
  /** What an uncategorised row's picker reads; Expenses' "Choose…" by default. */
  noneLabel?: string;
  /**
   * A dateless entry from a shared account on a tracker's page (UX §3.1): it can only be in
   * one of the tracker's categories, so it offers no Clear, and this note ends its picker.
   */
  trackerOnly?: string;
};

export const TriageRow = forwardRef<HTMLElement, Props>(
  function TriageRow(p, ref) {
    const { t, i18n } = useTranslation();
    const householdLocale = useLocale();
    const words = displayLocale(i18n.language, householdLocale);
    const r = p.row;
    // A dateless entry's effective date is only the day it was added: never shown.
    const dated = r.date_known;
    const date = new Intl.DateTimeFormat(words, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    }).format(new Date(`${r.effective_date}T00:00:00Z`));
    const amount = formatMoney(r.amount, r.currency, householdLocale, {
      signDisplay: "exceptZero",
    });
    const pending = r.status === "pending";
    const sorted = r.classification !== null;
    const label = t("expenses.picker.label", {
      description: r.description,
      amount,
      date: dated ? date : t("trackers.entries.noDateLower"),
    });
    // Web search is the row's own control, before the description: never a menu item.
    const menuItems: MenuItem[] = [];
    if (r.rule && p.onEditRule)
      menuItems.push({
        // The rule's name in the item: keyboard users reach it here, not by hovering.
        label: t("expenses.menu.editRule", { pattern: ruleName(r.rule) }),
        onSelect: p.onEditRule,
      });
    // Never a second rule beside the one (or the transfer matcher) that already decides it.
    const setAutomatically =
      r.triage_source === "rule" || r.triage_source === "transfer_match";
    if (sorted && r.status === "booked" && !setAutomatically && p.onRemember)
      menuItems.push({
        label: t("expenses.menu.remember"),
        onSelect: p.onRemember,
      });
    if (p.onLinkBill)
      menuItems.push({
        label: t("expenses.menu.linkBill"),
        onSelect: p.onLinkBill,
      });
    // A dateless entry has no month to move.
    if (r.status === "booked" && dated && p.onCountIn)
      menuItems.push({
        label: t("expenses.menu.countInMonth"),
        onSelect: p.onCountIn,
      });
    // Unpair is the picker's No category: the API releases the peer along with the outcome.
    // Taking any other outcome away is the picker's alone.
    if (r.transfer_peer)
      menuItems.push({
        label: t("expenses.menu.unpair"),
        onSelect: p.onClear,
      });
    // Last, and in plain text: a delete can be undone. Synced rows never offer it. An entry
    // added by hand is edited from its view's pencil, never from here.
    if (r.source === "manual" && p.onDeleteEntry)
      menuItems.push({
        label: t("expenses.manual.delete"),
        onSelect: p.onDeleteEntry,
      });
    const outcome = useOutcomeParts(r, p.categories, p.trackers);
    const facts = p.trackers
      ? trackerFacts(r, p.categories, p.trackers)
      : NO_FACTS;
    const ownTracker = facts.uncategorisedIn;
    // A rule or the transfer matcher set it: the lightning in the By rule column says so,
    // and the picker's description names the rule, so the reason is heard with the outcome.
    const setBy = useSetBy(r);
    // Sorted and pending rows step back so the ones still to do lead; a selected row keeps
    // body text, because muted text on the primary tint falls short of AA.
    // An entry counted in another month steps back the same way, by text colour only.
    const steppedBack =
      p.recede === "excluded-only"
        ? pending ||
          r.classification === "transfer" ||
          r.classification === "excluded"
        : sorted || pending || r.counted_elsewhere;
    const recede = steppedBack && !p.selected;
    // Bold marks what is still to categorise; on a tracker's page nothing has to be.
    const bold = p.recede !== "excluded-only" && !steppedBack;
    const monthNote = useCountsIn(r, date);
    // No month, so nothing counts elsewhere.
    const countsIn = dated ? monthNote : null;
    // A done row (To categorise view) wears a success fill and a check instead of the
    // checkbox; the checkbox stays in the DOM, unseen, so its label and Space still work.
    const marked = !!p.done && !p.selected;
    const barShown = p.active && p.focused;
    // Date, meta and the pending note are muted, except on a selected row (see above).
    const muted = p.selected ? "" : "text-text-muted";
    // Short facts only: where a hand-added entry came from, then the account when several
    // are shown. The bank's raw text never shows on the row; it is in the hover title.
    const meta = [
      r.source === "manual" && t("expenses.manual.byHand"),
      p.showAccount && r.account_name,
    ]
      .filter(Boolean)
      .join(" · ");
    const fullText = [
      r.description,
      facts.notCounted && t("expenses.outcome.notCounted"),
      rawText(r),
      meta,
    ]
      .filter(Boolean)
      .join(" · ");
    const tone = amountTone(r, p.categories);
    const pendingHelpId = `pending-${r.id}`;
    const opener = useRowOpen(() => p.onOpen?.());
    return (
      <tr
        aria-selected={p.selected}
        onMouseDown={opener.onMouseDown}
        onClick={(e) => {
          p.onActivate();
          // A click on the row itself (not on a control in it) hands it the keyboard; a
          // control keeps the focus it just took. A near miss in a control cell does only
          // that; anywhere else the view opens too (`rowOpen`'s rule), and gives the
          // keyboard back to the row when it closes.
          const target = e.target as HTMLElement;
          if (!target.closest("button, a, input, select, textarea, label"))
            p.onRowClick?.();
          opener.onClick(e);
        }}
        // Focus landing anywhere in a row (Tab, a click, a test's .focus()) makes it the active row.
        onFocus={p.onActivate}
        // The active row (the one the keys act on) carries a primary bar on its leading edge,
        // whether or not it is also selected - while the table has focus, when the keys
        // would act on it.
        // One fixed 48px line: every cell centred and truncating, its full text in a title.
        className={`h-12 cursor-pointer border-t border-border transition-colors first:border-t-0 ${p.selected ? "bg-primary-subtle" : marked ? "bg-success/10" : "hover:bg-surface-subtle/60"} ${marked ? "group" : ""} ${barShown ? "shadow-[inset_3px_0_0_rgb(var(--primary))]" : ""} ${recede ? "text-text-muted" : "text-text"}`}
      >
        <td
          role="gridcell"
          data-row-control
          className="cursor-default pl-4 pr-2 align-middle"
        >
          <span className="flex items-center">
            {marked && (
              <>
                <span
                  className={`flex h-4 w-4 items-center text-success group-focus-within:hidden group-hover:hidden ${barShown ? "hidden" : ""}`}
                >
                  <Check
                    aria-hidden="true"
                    className="h-4 w-4"
                    strokeWidth={3}
                  />
                </span>
                <span className="sr-only">
                  {t("expenses.table.categorised")}
                </span>
              </>
            )}
            {/* On a done row the real checkbox waits in a visually hidden wrapper (still
                focusable and named) and shows at its normal size on hover, focus or the bar. */}
            <span
              className={
                marked
                  ? `sr-only group-focus-within:not-sr-only group-hover:not-sr-only ${barShown ? "not-sr-only" : ""}`
                  : "contents"
              }
            >
              <input
                type="checkbox"
                tabIndex={-1}
                checked={p.selected}
                onChange={p.onToggleSelect}
                aria-label={t("expenses.table.select", {
                  description: r.description,
                })}
              />
            </span>
          </span>
        </td>
        {!dated ? (
          <td
            role="gridcell"
            title={t("trackers.entries.noDate")}
            className={`truncate px-3 align-middle text-xs leading-5 ${muted}`}
          >
            <span aria-hidden="true">—</span>
            <span className="sr-only">{t("trackers.entries.noDate")}</span>
          </td>
        ) : countsIn ? (
          // Two text-xs lines are 32px: the row stays 48px.
          <td
            role="gridcell"
            title={countsIn.title}
            className={`px-3 align-middle text-xs tabular-nums ${muted}`}
          >
            <span className="block truncate leading-4">{date}</span>
            <span className="block truncate leading-4">{countsIn.note}</span>
          </td>
        ) : (
          <td
            role="gridcell"
            title={date}
            className={`truncate px-3 align-middle text-xs leading-5 tabular-nums ${muted}`}
          >
            {date}
          </td>
        )}
        {/* Its own narrow column, so the icons form one line and every description starts
            at the same place; a row with nothing to search keeps the empty cell. First of the
            row's tab stops: search, then the picker, then the menu. */}
        <td
          role="gridcell"
          data-row-control
          className="cursor-default px-0.5 align-middle"
        >
          {r.search_text && p.onSearch && (
            <span className="flex">
              <WebSearchControl
                row={r}
                tabbable={p.active}
                onOpenResults={p.onSearch}
              />
            </span>
          )}
        </td>
        <td role="gridcell" className="px-3 align-middle">
          {/* The meta shares the line and gives way first: the description keeps up to
              ~65% of the cell before it truncates too. */}
          <div
            className="flex min-w-0 max-w-[48rem] items-center gap-2 leading-5"
            title={fullText}
          >
            <span
              className={`truncate ${meta || facts.notCounted ? "max-w-[65%] shrink-0" : ""} ${bold ? "font-medium" : ""} ${p.done ? "text-text" : ""}`}
            >
              {r.description}
            </span>
            {/* Before the meta, and never truncated: the meta gives way first. */}
            {facts.notCounted && (
              <span className="shrink-0">
                <Badge>{t("expenses.outcome.notCounted")}</Badge>
              </span>
            )}
            {meta && (
              <span className={`min-w-0 truncate text-xs ${muted}`}>
                {meta}
              </span>
            )}
          </div>
        </td>
        <td
          role="gridcell"
          title={
            facts.notCounted && p.trackers
              ? t("expenses.outcome.notCountedTitle", {
                  amount,
                  tracker: p.trackers.find(
                    (tr) =>
                      tr.id ===
                      p.categories.find((c) => c.id === r.category_id)
                        ?.tracker_id,
                  )?.name,
                })
              : amount
          }
          className="truncate px-3 text-right align-middle font-medium leading-5 tabular-nums"
        >
          {/* The bank's sign stays; against the category's kind, a word says what it means. */}
          {tone.against && (
            <span className={`mr-1.5 text-xs font-normal ${muted}`}>
              {t(`expenses.outcome.${tone.against}`)}
            </span>
          )}
          <span
            className={
              // Receded rows (pending) are never green; transfers and excluded entries
              // are no income (`amountTone`).
              tone.income &&
              !pending &&
              !r.counted_elsewhere &&
              !facts.notCounted
                ? "text-success"
                : ""
            }
          >
            {amount}
          </span>
        </td>
        <td
          role="gridcell"
          data-row-control
          className="cursor-default px-2 align-middle"
        >
          {pending ? (
            <>
              {/* Why it waits, on hover or focus; assistive tech hears it as the
                  description. */}
              <Tooltip label={t("expenses.outcome.pendingHelp")} side="top">
                <span
                  ref={ref}
                  tabIndex={p.active ? 0 : -1}
                  aria-describedby={pendingHelpId}
                  aria-keyshortcuts="O"
                  className={`flex h-8 cursor-help items-center gap-2 whitespace-nowrap rounded-md px-0.5 text-xs ${muted}`}
                >
                  <Badge tone="warning">{t("expenses.outcome.pending")}</Badge>
                  <span className="min-w-0 truncate">
                    {t("expenses.outcome.sortOnceBooked")}
                  </span>
                </span>
              </Tooltip>
              <span id={pendingHelpId} className="sr-only">
                {t("expenses.outcome.pendingHelp")}
              </span>
            </>
          ) : (
            <CategoryPicker
              ref={ref as React.Ref<HTMLButtonElement>}
              id={`pick-${r.id}`}
              label={label}
              description={setBy?.description}
              keysHint={p.keysHint}
              note={p.trackerOnly}
              mark={sorted ? outcome?.mark : undefined}
              prefix={sorted ? outcome?.prefix : undefined}
              display={
                sorted
                  ? outcome?.text
                  : (ownTracker?.name ??
                    p.noneLabel ??
                    t("expenses.picker.choose"))
              }
              displayTitle={sorted ? outcome?.title : undefined}
              quiet={sorted || !!ownTracker}
              options={p.options}
              open={p.open}
              query={p.query}
              activeOption={p.activeOption}
              tabIndex={p.active ? 0 : -1}
              keyShortcuts="O"
              onToggle={p.onTogglePicker}
              onPick={p.onPick}
              onHover={p.onHoverOption}
            />
          )}
        </td>
        <td role="gridcell" className="px-2 text-center align-middle">
          {setBy && <SetByBadge words={setBy} />}
        </td>
        <td
          role="gridcell"
          data-row-control
          className="cursor-default pr-3 align-middle"
        >
          <RowMenu
            label={t("expenses.menu.label", { description: r.description })}
            items={menuItems}
            tabbable={p.active}
            open={p.menuOpen}
            onOpenChange={p.onMenuOpenChange}
          />
        </td>
      </tr>
    );
  },
);
