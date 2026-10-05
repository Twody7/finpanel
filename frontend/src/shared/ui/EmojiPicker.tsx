import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@/shared/ui/Dialog";
import { EMOJI } from "@/shared/ui/emoji";
import { CONTROL } from "@/shared/ui/field";

type Props = { value: string; onChange: (v: string) => void; label: string };

const COLUMNS = 8;

export function EmojiPicker({ value, onChange, label }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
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
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-input bg-surface text-lg transition-colors hover:border-text-muted"
      >
        {value}
      </button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t("categories.pickEmoji")}
        initialFocus={search}
      >
        {/* Mounted only while open: closed, every row would hold a whole emoji grid. */}
        {open && (
          <>
            <input
              aria-label={t("categories.searchEmoji")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className={CONTROL}
              ref={search}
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
                    <div
                      key={row}
                      role="row"
                      className="grid grid-cols-8 gap-1"
                    >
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
                                className="flex h-9 w-9 items-center justify-center rounded-md text-lg transition-colors hover:bg-surface-subtle"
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
          </>
        )}
      </Dialog>
    </>
  );
}
