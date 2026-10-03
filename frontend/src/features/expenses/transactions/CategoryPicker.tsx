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
import { ArrowLeftRight, Ban } from "lucide-react";
import { SelectChevron } from "@/shared/ui/Select";
import type { PickerOption } from "./pickerOptions";

// The popover's tallest: the list's max-h-72 (18rem) plus the filter line and padding.
const POPOVER_HEIGHT = 340;

type Props = {
  id: string;
  label: string;
  display: ReactNode;
  /** The full text of `display`, for when the trigger truncates it. */
  displayTitle?: string;
  options: PickerOption[];
  open: boolean;
  query: string;
  activeOption: number;
  tabIndex: 0 | -1;
  onToggle: () => void;
  onPick: (o: PickerOption) => void;
  onHover?: (index: number) => void;
  /**
   * A row that is already sorted: the trigger drops its outline until hovered, focused or
   * open, so a sorted list reads as chips and the rows still to do stand out as controls.
   */
  quiet?: boolean;
};

const MARK = "flex w-5 shrink-0 items-center justify-center text-text-muted";

/**
 * A select-only ARIA 1.2 combobox. Focus never leaves the button: typing filters (the table
 * owns the query), the listbox's active option is exposed through aria-activedescendant.
 */
export const CategoryPicker = forwardRef<HTMLButtonElement, Props>(
  function CategoryPicker(p, ref) {
    const { t } = useTranslation();
    const listId = `${p.id}-list`;
    const optionId = (n: number) => `${p.id}-opt-${n}`;
    const button = useRef<HTMLButtonElement>(null);
    useImperativeHandle(ref, () => button.current as HTMLButtonElement);
    // Near the bottom of the viewport the list opens upwards rather than off the screen.
    const [up, setUp] = useState(false);
    useLayoutEffect(() => {
      if (!p.open || !button.current) return;
      const r = button.current.getBoundingClientRect();
      setUp(
        window.innerHeight - r.bottom < POPOVER_HEIGHT &&
          r.top > POPOVER_HEIGHT,
      );
    }, [p.open]);
    return (
      <div className="relative w-full">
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
          tabIndex={p.tabIndex}
          onClick={p.onToggle}
          // The same chevron as every Select, inset like the text.
          className={`relative flex min-h-8 w-full items-center rounded-md border py-1 pl-2.5 pr-8 text-left text-sm transition-colors ${
            p.quiet
              ? "border-transparent hover:border-input hover:bg-surface focus-visible:border-input focus-visible:bg-surface aria-expanded:border-input aria-expanded:bg-surface"
              : "border-input bg-surface text-text-muted hover:border-text-muted"
          }`}
        >
          <span className="block min-w-0 truncate" title={p.displayTitle}>
            {p.display}
          </span>
          <SelectChevron />
        </button>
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
              className="max-h-72 overflow-y-auto"
            >
              {p.options.map((o, n) => {
                const prev = p.options[n - 1];
                const divider =
                  prev?.kind === "category" &&
                  prev.group === "shortlist" &&
                  !(o.kind === "category" && o.group === "shortlist");
                return (
                  <Fragment key={o.key}>
                    {/* Suggestions above, everything else below. Hidden from assistive
                        tech: a listbox may only hold options. */}
                    {divider && (
                      <li
                        aria-hidden="true"
                        className="mx-1 my-1 h-px bg-border"
                      />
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
                      className={`flex min-h-9 cursor-pointer items-center gap-2 rounded px-2.5 text-sm text-text ${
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
                      {(o.kind === "transfer" ||
                        o.kind === "possible_transfer") && (
                        <span aria-hidden="true" className={MARK}>
                          <ArrowLeftRight className="h-4 w-4" />
                        </span>
                      )}
                      {o.kind === "excluded" && (
                        <span aria-hidden="true" className={MARK}>
                          <Ban className="h-4 w-4" />
                        </span>
                      )}
                      <span className="flex-1 truncate">{o.label}</span>
                      {o.kind === "category" && o.shortcut && (
                        <kbd className="kbd">{o.shortcut}</kbd>
                      )}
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
          </div>
        )}
      </div>
    );
  },
);
