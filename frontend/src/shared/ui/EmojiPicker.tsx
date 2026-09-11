import { useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@/shared/ui/Dialog";
import { EMOJI } from "@/shared/ui/emoji";

type Props = { value: string; onChange: (v: string) => void; label: string };

const COLUMNS = 8;

export function EmojiPicker({ value, onChange, label }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const filtered = EMOJI.filter((e) =>
    e.name.toLowerCase().includes(query.trim().toLowerCase()),
  );

  // A grid of buttons needs grid keys, or reaching the last emoji means 200 Tab presses.
  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const delta =
      e.key === "ArrowRight"
        ? 1
        : e.key === "ArrowLeft"
          ? -1
          : e.key === "ArrowDown"
            ? COLUMNS
            : e.key === "ArrowUp"
              ? -COLUMNS
              : 0;
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? filtered.length - 1
          : delta && index + delta >= 0 && index + delta < filtered.length
            ? index + delta
            : -1;
    if (next < 0) return;
    e.preventDefault();
    e.currentTarget
      .closest('[role="grid"]')
      ?.querySelectorAll<HTMLButtonElement>('[role="gridcell"] > button')
      [next]?.focus();
  }

  return (
    <>
      <button
        type="button"
        aria-label={label}
        onClick={() => setOpen(true)}
        className="flex h-9 w-9 items-center justify-center rounded border border-text-muted/30 bg-surface text-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
      >
        {value}
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t("categories.pickEmoji")}
      >
        <input
          aria-label={t("categories.searchEmoji")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="rounded border border-text-muted/30 bg-surface px-3 py-2 text-sm outline-none focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
          autoFocus
        />
        {filtered.length === 0 ? (
          <p className="py-6 text-center text-sm text-text-muted">
            {t("categories.noEmoji")}
          </p>
        ) : (
          <div
            role="grid"
            aria-label={t("categories.pickEmoji")}
            className="max-h-64 overflow-y-auto"
          >
            {Array.from(
              { length: Math.ceil(filtered.length / COLUMNS) },
              (_, row) => (
                <div key={row} role="row" className="grid grid-cols-8 gap-1">
                  {filtered
                    .slice(row * COLUMNS, row * COLUMNS + COLUMNS)
                    .map((e, col) => {
                      const index = row * COLUMNS + col;
                      return (
                        <div key={e.char} role="gridcell">
                          <button
                            type="button"
                            aria-label={e.name}
                            tabIndex={index === 0 ? 0 : -1}
                            onKeyDown={(ev) => onKeyDown(ev, index)}
                            onClick={() => {
                              onChange(e.char);
                              setOpen(false);
                            }}
                            className="flex h-9 w-9 items-center justify-center rounded text-lg hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
                          >
                            {e.char}
                          </button>
                        </div>
                      );
                    })}
                </div>
              ),
            )}
          </div>
        )}
      </Dialog>
    </>
  );
}
