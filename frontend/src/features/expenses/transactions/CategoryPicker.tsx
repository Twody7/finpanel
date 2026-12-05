import {
  Fragment,
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeftRight, Ban, Check, ChevronDown, Zap } from "lucide-react";
import { SelectChevron } from "@/shared/ui/Select";
import { TrackerPrefix } from "./OutcomeTag";
import type { PickerOption } from "./pickerOptions";

// The popover's tallest: the list (7.5 rows of 36px) plus the filter line, the key strip
// and padding.
const POPOVER_HEIGHT = 352;
// A footnote under the options: up to four lines of text-xs (16px each) plus its 16px of
// padding, at the popover's narrowest (a 16rem Category column).
const NOTE_HEIGHT = 80;

type Props = {
  id: string;
  label: string;
  display: ReactNode;
  /** A tracker's name, read before `display` and the first to truncate. */
  prefix?: string;
  /** The full text of `display`, for when the trigger truncates it. */
  displayTitle?: string;
  /** A sorted row's emoji or icon, in front of `display`. */
  mark?: ReactNode;
  /** Why the row has its outcome (the rule that set it), read after the label. */
  description?: string;
  /** The open popover's closing line of keys, for sighted keyboard users. */
  keysHint?: string;
  /**
   * Why the options are fewer than usual (a dateless entry from a shared account): a muted
   * footnote under them, and part of the trigger's description.
   */
  note?: string;
  options: PickerOption[];
  open: boolean;
  query: string;
  activeOption: number;
  tabIndex: 0 | -1;
  onToggle: () => void;
  onPick: (o: PickerOption) => void;
  onHover?: (index: number) => void;
  /**
   * A row that is already sorted: the trigger is a filled neutral chip sized to its content,
   * so a sorted list reads as chips and the rows still to do stand out as outlined fields.
   */
  quiet?: boolean;
  /** The row's own keys besides the picker's (O opens the row's view), as `aria-keyshortcuts`. */
  keyShortcuts?: string;
};

const MARK = "flex w-5 shrink-0 items-center justify-center text-text-muted";

// Sorted: the button is the chip, content-sized in a full-width wrapper (the popover keeps
// the cell's width). Body text on the quiet fill; muted text there would miss AA.
const CHIP =
  "group inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-md bg-surface-subtle px-2 text-left text-sm text-text ring-1 ring-inset ring-border transition-colors hover:bg-surface hover:ring-border-strong aria-expanded:bg-surface aria-expanded:ring-primary";
// Still to sort: an outlined field like every Select, which is what asks to be filled in.
const FIELD =
  "relative flex h-8 w-full items-center rounded-md border border-input bg-surface pl-2.5 pr-8 text-left text-sm text-text-muted transition-colors hover:border-text-muted aria-expanded:border-primary";

/**
 * A select-only ARIA 1.2 combobox. Focus never leaves the button: typing filters (the table
 * owns the query), the listbox's active option is exposed through aria-activedescendant.
 */
export const CategoryPicker = forwardRef<HTMLButtonElement, Props>(
  function CategoryPicker(p, ref) {
    const { t } = useTranslation();
    const listId = `${p.id}-list`;
    const descId = `${p.id}-desc`;
    const noteId = `${p.id}-note`;
    const describedBy =
      [p.description && descId, p.note && noteId].filter(Boolean).join(" ") ||
      undefined;
    const optionId = (n: number) => `${p.id}-opt-${n}`;
    const button = useRef<HTMLButtonElement>(null);
    useImperativeHandle(ref, () => button.current as HTMLButtonElement);
    // Near the bottom of the viewport the list opens upwards rather than off the screen.
    const [up, setUp] = useState(false);
    useLayoutEffect(() => {
      if (!p.open || !button.current) return;
      const r = button.current.getBoundingClientRect();
      const height = POPOVER_HEIGHT + (p.note ? NOTE_HEIGHT : 0);
      setUp(window.innerHeight - r.bottom < height && r.top > height);
    }, [p.open, p.note]);
    const isSuggestion = (o: PickerOption | undefined) =>
      o?.kind === "category" && o.group === "shortlist";
    const divided =
      p.options.some(isSuggestion) && p.options.some((o) => !isSuggestion(o));
    const cleared = p.options[0]?.kind === "none";
    // Seven and a half rows, plus each 9px divider above them: the suggestions' and No
    // category's.
    const listHeight = [
      "max-h-[16.875rem]",
      "max-h-[17.4375rem]",
      "max-h-[18rem]",
    ][Number(divided) + Number(cleared)];
    // A tracker's options sit together under its name; the rest stand alone.
    type Segment =
      | { kind: "one"; o: PickerOption; n: number }
      | {
          kind: "group";
          trackerId: string;
          name: string;
          items: { o: PickerOption; n: number }[];
        };
    const segments: Segment[] = [];
    p.options.forEach((o, n) => {
      if (o.kind === "category" && o.group === "tracker" && o.trackerId) {
        const last = segments[segments.length - 1];
        if (last?.kind === "group" && last.trackerId === o.trackerId)
          last.items.push({ o, n });
        else
          segments.push({
            kind: "group",
            trackerId: o.trackerId,
            name: o.trackerName ?? "",
            items: [{ o, n }],
          });
      } else segments.push({ kind: "one", o, n });
    });
    const renderOption = (o: PickerOption, n: number) => {
      const prev = p.options[n - 1];
      const inGroup = o.kind === "category" && o.group === "tracker";
      // After No category, after the suggestions, and after the last tracker group; a group
      // brings its own.
      const divider =
        (prev?.kind === "none" && !inGroup) ||
        (prev?.kind === "category" &&
          !inGroup &&
          (prev.group === "tracker" ||
            (prev.group === "shortlist" &&
              !(o.kind === "category" && o.group === "shortlist"))));
      return (
        <Fragment key={o.key}>
          {/* Suggestions above, everything else below. Hidden from assistive
                        tech: a listbox may only hold options. */}
          {divider && (
            <li aria-hidden="true" className="mx-1 my-1 h-px bg-border" />
          )}
          <li
            id={optionId(n)}
            role="option"
            // Long names truncate; the full one stays on hover.
            title={o.label}
            aria-selected={n === p.activeOption}
            onMouseDown={(e) => {
              e.preventDefault();
              p.onPick(o);
            }}
            onMouseEnter={() => p.onHover?.(n)}
            // No category is no outcome: muted, like the field's placeholder; in body text on
            // the highlight, as the other options' muted parts are.
            className={`flex min-h-9 cursor-pointer items-center gap-2 rounded px-2.5 text-sm ${o.kind === "none" && n !== p.activeOption ? "text-text-muted" : "text-text"} ${
              n === p.activeOption
                ? "bg-primary-subtle"
                : "hover:bg-surface-subtle"
            }`}
          >
            {o.kind === "category" && (
              <span aria-hidden="true" className={MARK}>
                {o.emoji}
              </span>
            )}
            {(o.kind === "transfer" || o.kind === "possible_transfer") && (
              <span aria-hidden="true" className={MARK}>
                <ArrowLeftRight className="h-4 w-4" />
              </span>
            )}
            {o.kind === "excluded" && (
              <span aria-hidden="true" className={MARK}>
                <Ban className="h-4 w-4" />
              </span>
            )}
            <span className="flex-1 truncate">
              {o.label}
              {o.kind === "category" && o.trackerName && (
                <span className="sr-only">
                  {t("expenses.picker.inTracker", {
                    tracker: o.trackerName,
                  })}
                </span>
              )}
            </span>
            {/* Against the money's direction: allowed, and said what it means.
                          The space keeps the words apart in the option's name; flex layout
                          drops it on screen. */}
            {o.kind === "category" && o.against && " "}
            {o.kind === "category" && o.against && (
              <span
                className={`shrink-0 text-xs ${n === p.activeOption ? "" : "text-text-muted"}`}
              >
                {t(
                  o.against === "refund"
                    ? "expenses.picker.asRefund"
                    : "expenses.picker.reducesIncome",
                )}
              </span>
            )}
            {/* Suggested by the rule that matched this entry: the lightning that
                          marks rule-set rows and the Rules tab, muted off the highlight. */}
            {o.kind === "category" && o.group === "shortlist" && (
              <span
                className={`flex shrink-0 items-center ${n === p.activeOption ? "" : "text-text-muted"}`}
              >
                <Zap aria-hidden="true" className="h-3.5 w-3.5" />
                <span className="sr-only">
                  {t("expenses.picker.suggestedSr")}
                </span>
              </span>
            )}
            {/* What the row already has: picking it again only closes the list.
                          A check alone, muted off the highlight; assistive tech hears
                          ", current" in the name. */}
            {o.current && (
              <span
                className={`flex shrink-0 items-center ${n === p.activeOption ? "" : "text-text-muted"}`}
              >
                <Check aria-hidden="true" className="h-4 w-4" />
                <span className="sr-only">
                  {t("expenses.picker.currentSr")}
                </span>
              </span>
            )}
          </li>
        </Fragment>
      );
    };
    return (
      // Flex, so a content-sized chip sits on no text baseline that would add height below it.
      <div className="relative flex w-full">
        <button
          ref={button}
          type="button"
          role="combobox"
          aria-label={p.label}
          aria-haspopup="listbox"
          aria-expanded={p.open}
          aria-controls={listId}
          aria-activedescendant={
            p.open && p.options.length ? optionId(p.activeOption) : undefined
          }
          aria-describedby={describedBy}
          aria-keyshortcuts={p.keyShortcuts}
          tabIndex={p.tabIndex}
          onClick={p.onToggle}
          className={p.quiet ? CHIP : FIELD}
        >
          {p.quiet ? (
            <>
              {p.prefix && (
                <TrackerPrefix name={p.prefix} title={p.displayTitle} />
              )}
              {p.mark && (
                <span
                  aria-hidden="true"
                  className="emoji shrink-0 items-center"
                >
                  {p.mark}
                </span>
              )}
              <span className="min-w-0 truncate" title={p.displayTitle}>
                {p.display}
              </span>
              <ChevronDown
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 text-text-muted transition-[color,transform] group-hover:text-text group-aria-expanded:rotate-180 group-aria-expanded:text-text motion-reduce:transition-none"
              />
            </>
          ) : (
            <>
              <span className="block min-w-0 truncate" title={p.displayTitle}>
                {p.display}
              </span>
              {/* The same chevron as every Select, inset like the text. */}
              <SelectChevron />
            </>
          )}
        </button>
        {p.description && (
          <span id={descId} className="sr-only">
            {p.description}
          </span>
        )}
        {p.note && (
          <span id={noteId} className="sr-only">
            {p.note}
          </span>
        )}
        {p.open && (
          // The trigger's width, under (or over) it: the Amount column to its left stays visible.
          <div
            className={`absolute left-0 z-20 w-full rounded-md border border-border bg-surface p-1 shadow-md ${up ? "bottom-full mb-1" : "top-full mt-1"}`}
          >
            {p.query && (
              <p className="px-2.5 pb-1 pt-1.5 text-xs text-text-muted">
                {t("expenses.picker.filter", { query: p.query })}
              </p>
            )}
            <ul
              role="listbox"
              id={listId}
              aria-label={p.label}
              // Seven and a half rows (plus the dividers): the half row at the bottom says the
              // list goes on, where a whole number of rows would end flush and look complete.
              className={`overflow-y-auto ${listHeight}`}
            >
              {segments.map((seg) => {
                if (seg.kind === "one") return renderOption(seg.o, seg.n);
                const labelId = `${p.id}-grp-${seg.trackerId}`;
                const prev = p.options[seg.items[0]!.n - 1];
                return (
                  <Fragment key={`g:${seg.trackerId}`}>
                    {/* Set off from what is above, the suggestions included. */}
                    {prev && (
                      <li
                        aria-hidden="true"
                        className="mx-1 my-1 h-px bg-border"
                      />
                    )}
                    <li role="group" aria-labelledby={labelId}>
                      <span
                        id={labelId}
                        className="block px-2.5 pb-1 pt-2 text-xs font-medium text-text-muted"
                      >
                        {seg.name}
                      </span>
                      <ul role="presentation">
                        {seg.items.map((it) => renderOption(it.o, it.n))}
                      </ul>
                    </li>
                  </Fragment>
                );
              })}
              {p.options.length === 0 && (
                <li className="px-2.5 py-2 text-sm text-text-muted">
                  {t("expenses.picker.noMatch")}
                </li>
              )}
            </ul>
            {/* Seen under the options; heard as the trigger's description. */}
            {p.note && (
              <p
                aria-hidden="true"
                className="px-2.5 py-2 text-xs text-text-muted"
              >
                {p.note}
              </p>
            )}
            {/* The keys that work in here, for sighted keyboard users; assistive tech has
                the combobox's own semantics. */}
            {p.keysHint && (
              <p
                aria-hidden="true"
                className="mt-1 border-t border-border px-2.5 pb-1 pt-2 text-xs leading-5 text-text-muted"
              >
                {p.keysHint}
              </p>
            )}
          </div>
        )}
      </div>
    );
  },
);
