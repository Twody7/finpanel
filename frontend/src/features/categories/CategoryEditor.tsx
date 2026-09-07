import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Category, CategoryIn } from "./useCategories";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Switch } from "@/shared/ui/Switch";
import { EmojiPicker } from "@/shared/ui/EmojiPicker";

type Props = {
  categories: Category[];
  onCreate: (c: CategoryIn) => void;
  onUpdate: (id: string, patch: Partial<CategoryIn>) => void;
  onArchive: (id: string) => void;
  onReorder: (ids: string[]) => void;
};

export function CategoryEditor({
  categories,
  onCreate,
  onUpdate,
  onArchive,
  onReorder,
}: Props) {
  const { t } = useTranslation();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<CategoryIn>({
    name: "",
    emoji: "🏷️",
    kind: "expense",
    is_utility: false,
  });
  const ids = categories.map((c) => c.id);
  const move = (i: number, d: -1 | 1) => {
    const n = [...ids];
    const [x] = n.splice(i, 1);
    n.splice(i + d, 0, x!);
    onReorder(n);
  };

  return (
    <div className="flex flex-col gap-3">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-text-muted">
            <th>{t("categories.emoji")}</th>
            <th>{t("categories.name")}</th>
            <th>{t("categories.kind")}</th>
            <th>{t("categories.utility")}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {categories.map((c, i) => (
            <tr key={c.id} className="border-t border-text-muted/10">
              <td>
                <EmojiPicker
                  label={t("categories.changeEmoji", { name: c.name })}
                  value={c.emoji}
                  onChange={(emoji) => onUpdate(c.id, { emoji })}
                />
              </td>
              <td>
                <NameCell
                  name={c.name}
                  onCommit={(name) =>
                    name !== c.name && onUpdate(c.id, { name })
                  }
                />
              </td>
              <td>
                <select
                  aria-label={t("categories.kind")}
                  value={c.kind}
                  onChange={(e) =>
                    onUpdate(c.id, {
                      kind: e.target.value as "expense" | "income",
                    })
                  }
                  className="rounded bg-surface px-2 py-1"
                >
                  <option value="expense">{t("categories.expense")}</option>
                  <option value="income">{t("categories.income")}</option>
                </select>
              </td>
              <td>
                <Switch
                  label={t("categories.utility")}
                  checked={c.is_utility}
                  onChange={(v) => onUpdate(c.id, { is_utility: v })}
                />
              </td>
              <td className="flex gap-1">
                <Button
                  variant="ghost"
                  aria-label={t("categories.moveUp")}
                  disabled={i === 0}
                  onClick={() => move(i, -1)}
                >
                  ↑
                </Button>
                <Button
                  variant="ghost"
                  aria-label={t("categories.moveDown")}
                  disabled={i === ids.length - 1}
                  onClick={() => move(i, 1)}
                >
                  ↓
                </Button>
                <Button
                  variant="ghost"
                  aria-label={t("categories.archive")}
                  onClick={() => onArchive(c.id)}
                >
                  🗄️
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {adding ? (
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            onCreate(draft);
            setAdding(false);
            setDraft({ ...draft, name: "" });
          }}
        >
          <EmojiPicker
            label={t("categories.newEmoji")}
            value={draft.emoji}
            onChange={(emoji) => setDraft({ ...draft, emoji })}
          />
          <Input
            label={t("categories.newName")}
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            required
            autoFocus
          />
          <Button type="submit">{t("common.save")}</Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => setAdding(false)}
          >
            {t("common.cancel")}
          </Button>
        </form>
      ) : (
        <Button variant="secondary" onClick={() => setAdding(true)}>
          {t("categories.add")}
        </Button>
      )}
    </div>
  );
}

function NameCell({
  name,
  onCommit,
}: {
  name: string;
  onCommit: (v: string) => void;
}) {
  const { t } = useTranslation();
  const [v, setV] = useState(name);
  return (
    <input
      aria-label={t("categories.name")}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => onCommit(v.trim())}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onCommit(v.trim());
        }
      }}
      className="w-full rounded bg-transparent px-2 py-1 focus:bg-surface"
    />
  );
}
