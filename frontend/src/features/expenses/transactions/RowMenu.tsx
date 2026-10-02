import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Txn } from "../api";

type Props = {
  row: Txn;
  onEditRule?: (row: Txn) => void;
  onRemember?: (row: Txn) => void;
  onUnpair?: (row: Txn) => void;
  onClear?: (row: Txn) => void;
};

export function RowMenu({
  row,
  onEditRule,
  onRemember,
  onUnpair,
  onClear,
}: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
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
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  if (items.length === 0) return null;
  return (
    <div
      ref={root}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          e.preventDefault();
          setOpen(false);
          button.current?.focus();
        }
      }}
    >
      <button
        ref={button}
        type="button"
        tabIndex={-1}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("expenses.menu.label", { description: row.description })}
        onClick={() => setOpen((o) => !o)}
        className="rounded px-2 py-1 text-text-muted hover:bg-surface hover:text-text"
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open && (
        <ul
          role="menu"
          className="absolute right-0 z-20 mt-1 min-w-48 rounded-lg bg-surface p-1 shadow-lg ring-1 ring-text-muted/20"
        >
          {items.map((i) => (
            <li key={i.key} role="none">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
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
