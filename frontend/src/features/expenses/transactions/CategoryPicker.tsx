import { forwardRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { PickerOption } from "./pickerOptions";

type Props = {
  id: string;
  label: string;
  display: ReactNode;
  options: PickerOption[];
  open: boolean;
  query: string;
  activeOption: number;
  tabIndex: 0 | -1;
  onToggle: () => void;
  onPick: (o: PickerOption) => void;
  onHover?: (index: number) => void;
};

/**
 * A select-only ARIA 1.2 combobox. Focus never leaves the button: typing filters (the table
 * owns the query), the listbox's active option is exposed through aria-activedescendant.
 */
export const CategoryPicker = forwardRef<HTMLButtonElement, Props>(
  function CategoryPicker(p, ref) {
    const { t } = useTranslation();
    const listId = `${p.id}-list`;
    const optionId = (n: number) => `${p.id}-opt-${n}`;
    return (
      <div className="relative w-60">
        <button
          ref={ref}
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
          className="flex w-full items-center justify-between gap-2 rounded border border-text-muted/30 bg-surface px-2 py-1 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        >
          <span className="truncate">{p.display}</span>
          <span aria-hidden="true" className="text-text-muted">
            ▾
          </span>
        </button>
        {p.open && (
          <div className="absolute right-0 z-20 mt-1 w-72 rounded-lg bg-surface shadow-lg ring-1 ring-text-muted/20">
            {p.query && (
              <p className="px-3 pt-2 text-xs text-text-muted">
                {t("expenses.picker.filter", { query: p.query })}
              </p>
            )}
            <ul
              role="listbox"
              id={listId}
              aria-label={p.label}
              className="max-h-72 overflow-y-auto py-1"
            >
              {p.options.map((o, n) => {
                const prev = p.options[n - 1];
                const divider =
                  prev?.kind === "category" &&
                  prev.group === "shortlist" &&
                  !(o.kind === "category" && o.group === "shortlist");
                return (
                  <li
                    key={o.key}
                    id={optionId(n)}
                    role="option"
                    aria-selected={n === p.activeOption}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      p.onPick(o);
                    }}
                    onMouseEnter={() => p.onHover?.(n)}
                    className={`flex cursor-pointer items-center gap-2 px-3 py-1.5 text-sm ${divider ? "border-t border-text-muted/20" : ""} ${
                      n === p.activeOption
                        ? "bg-accent/15"
                        : "hover:bg-surface-muted"
                    }`}
                  >
                    {o.kind === "category" && (
                      <span aria-hidden="true">{o.emoji}</span>
                    )}
                    {o.kind === "transfer" && <span aria-hidden="true">⇄</span>}
                    {o.kind === "possible_transfer" && (
                      <span aria-hidden="true">⇄</span>
                    )}
                    {o.kind === "excluded" && <span aria-hidden="true">⊘</span>}
                    <span className="flex-1 truncate">{o.label}</span>
                    {o.kind === "category" && o.shortcut && (
                      <kbd className="rounded bg-surface-muted px-1 text-xs text-text-muted">
                        {o.shortcut}
                      </kbd>
                    )}
                  </li>
                );
              })}
              {p.options.length === 0 && (
                <li className="px-3 py-2 text-sm text-text-muted">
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
