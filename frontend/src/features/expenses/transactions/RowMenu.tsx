import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { Txn } from "../api";

type Props = {
  row: Txn;
  /** Tabbable only on the active row, like the picker. */
  tabbable: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEditRule?: (row: Txn) => void;
  onRemember?: (row: Txn) => void;
  onUnpair?: (row: Txn) => void;
  onClear?: (row: Txn) => void;
};

export function RowMenu({
  row,
  tabbable,
  open,
  onOpenChange,
  onEditRule,
  onRemember,
  onUnpair,
  onClear,
}: Props) {
  const { t } = useTranslation();
  const menuId = useId();
  const change = useRef(onOpenChange);
  change.current = onOpenChange;
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const sorted = row.classification !== null;
  const items: { key: string; label: string; run: () => void }[] = [];
  if (row.rule && onEditRule)
    items.push({
      key: "editRule",
      label: t("expenses.menu.editRule"),
      run: () => onEditRule(row),
    });
  if (sorted && row.status === "booked" && onRemember)
    items.push({
      key: "remember",
      label: t("expenses.menu.remember"),
      run: () => onRemember(row),
    });
  // Unpair and Clear are the same call: the API releases the peer along with the outcome.
  if (row.transfer_peer && onUnpair)
    items.push({
      key: "unpair",
      label: t("expenses.menu.unpair"),
      run: () => onUnpair(row),
    });
  if (sorted && onClear)
    items.push({
      key: "clear",
      label: t("expenses.menu.clear"),
      run: () => onClear(row),
    });

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) change.current(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  // Opening moves focus into the menu, onto its first item.
  useEffect(() => {
    if (open) itemRefs.current[0]?.focus();
  }, [open]);

  function onKeyDown(e: KeyboardEvent) {
    // Nothing typed in here is the grid's: Enter, Space, Delete and letters stay with the menu.
    e.stopPropagation();
    const at = itemRefs.current.indexOf(e.target as HTMLButtonElement);
    const focusItem = (n: number) => {
      e.preventDefault();
      itemRefs.current[(n + items.length) % items.length]?.focus();
    };
    if (!open) {
      if (e.key === "ArrowDown" && e.target === button.current) {
        e.preventDefault();
        onOpenChange(true);
      }
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        return focusItem(at + 1);
      case "ArrowUp":
        return focusItem(at === -1 ? items.length - 1 : at - 1);
      case "Home":
        return focusItem(0);
      case "End":
        return focusItem(items.length - 1);
      case "Escape":
        e.preventDefault();
        onOpenChange(false);
        button.current?.focus();
        return;
      case "Tab":
        // Leave the menu from the trigger, so Tab continues from the row rather than from nowhere.
        button.current?.focus();
        onOpenChange(false);
        return;
    }
  }

  if (items.length === 0) return null;
  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        tabIndex={tabbable ? 0 : -1}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={t("expenses.menu.label", { description: row.description })}
        onClick={() => onOpenChange(!open)}
        className="rounded px-2 py-1 text-text-muted hover:bg-surface hover:text-text"
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open && (
        <ul
          id={menuId}
          role="menu"
          className="absolute right-0 z-20 mt-1 min-w-48 rounded-lg bg-surface p-1 shadow-lg ring-1 ring-text-muted/20"
        >
          {items.map((i, n) => (
            <li key={i.key} role="none">
              <button
                ref={(el) => {
                  itemRefs.current[n] = el;
                }}
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  onOpenChange(false);
                  button.current?.focus();
                  i.run();
                }}
                className="w-full rounded px-3 py-1.5 text-left text-sm hover:bg-surface-muted"
              >
                {i.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
