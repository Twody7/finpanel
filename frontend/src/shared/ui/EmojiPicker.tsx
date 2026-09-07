import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@/shared/ui/Dialog";
import { EMOJI } from "@/shared/ui/emoji";

type Props = { value: string; onChange: (v: string) => void; label: string };

export function EmojiPicker({ value, onChange, label }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const filtered = EMOJI.filter((e) =>
    e.name.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <>
      <button
        type="button"
        aria-label={label}
        onClick={() => setOpen(true)}
        className="flex h-9 w-9 items-center justify-center rounded border border-text-muted/30 bg-surface text-lg"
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
          className="rounded border border-text-muted/30 bg-surface px-3 py-2 text-sm outline-none focus:border-accent"
          autoFocus
        />
        <div className="grid max-h-64 grid-cols-8 gap-1 overflow-y-auto">
          {filtered.map((e) => (
            <button
              key={e.char}
              type="button"
              aria-label={e.name}
              onClick={() => {
                onChange(e.char);
                setOpen(false);
              }}
              className="flex h-9 w-9 items-center justify-center rounded text-lg hover:bg-surface-muted"
            >
              {e.char}
            </button>
          ))}
        </div>
      </Dialog>
    </>
  );
}
