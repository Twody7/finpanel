import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { Category, CategoryIn } from "./useCategories";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Switch } from "@/shared/ui/Switch";
import { EmojiPicker } from "@/shared/ui/EmojiPicker";

type Props = {
  /** Every category, archived ones included; the editor splits them itself. */
  categories: Category[];
  onCreate: (c: CategoryIn) => void;
  onUpdate: (id: string, patch: Partial<CategoryIn>) => void;
  onArchive: (id: string) => void;
  onRestore: (id: string) => void;
  onReorder: (ids: string[]) => void;
};

export function CategoryEditor({
  categories,
  onCreate,
  onUpdate,
  onArchive,
  onRestore,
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
  const active = categories.filter((c) => c.archived_at === null);
  const archived = categories.filter((c) => c.archived_at !== null);
  const ids = active.map((c) => c.id);

  // Pointer drag for the mouse; Space/Enter + arrow keys on the handle for the keyboard.
  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );
  const onDragEnd = ({ active: a, over }: DragEndEvent) => {
    if (!over || a.id === over.id) return;
    const from = ids.indexOf(String(a.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    onReorder(arrayMove(ids, from, to));
  };

  return (
    <div className="flex w-full max-w-3xl flex-col gap-3">
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={onDragEnd}
      >
        {/* Six columns do not fit a phone; scroll the table rather than the page body. */}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-text-muted">
                <th className="w-8">
                  <span className="sr-only">{t("categories.order")}</span>
                </th>
                <th>{t("categories.emoji")}</th>
                <th className="w-full min-w-[10rem]">{t("categories.name")}</th>
                <th>{t("categories.kind")}</th>
                <th>{t("categories.utility")}</th>
                <th />
              </tr>
            </thead>
            <SortableContext items={ids} strategy={verticalListSortingStrategy}>
              <tbody>
                {active.map((c) => (
                  <SortableRow
                    key={c.id}
                    category={c}
                    onUpdate={onUpdate}
                    onArchive={onArchive}
                  />
                ))}
              </tbody>
            </SortableContext>
          </table>
        </div>
      </DndContext>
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
      {archived.length > 0 && (
        <details className="rounded border border-text-muted/20 p-3 text-sm">
          <summary className="cursor-pointer font-medium">
            {t("categories.archivedCount", { count: archived.length })}
          </summary>
          <p className="mt-2 text-text-muted">{t("categories.archivedHint")}</p>
          <ul className="mt-2 flex flex-col gap-1">
            {archived.map((c) => (
              <li key={c.id} className="flex items-center gap-2">
                <span aria-hidden="true">{c.emoji}</span>
                <span className="flex-1">{c.name}</span>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label={t("categories.restoreNamed", { name: c.name })}
                  onClick={() => onRestore(c.id)}
                >
                  {t("categories.restore")}
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function SortableRow({
  category: c,
  onUpdate,
  onArchive,
}: {
  category: Category;
  onUpdate: Props["onUpdate"];
  onArchive: Props["onArchive"];
}) {
  const { t } = useTranslation();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: c.id });
  return (
    <tr
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`border-t border-text-muted/10 ${isDragging ? "relative z-10 bg-surface-muted" : ""}`}
    >
      <td>
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={t("categories.dragHandle", { name: c.name })}
          title={t("categories.dragHint")}
          className="cursor-grab touch-none rounded p-1 text-text-muted hover:text-text active:cursor-grabbing"
        >
          <GripIcon />
        </button>
      </td>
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
          onCommit={(name) => name !== c.name && onUpdate(c.id, { name })}
        />
      </td>
      <td>
        <select
          aria-label={t("categories.kind")}
          value={c.kind}
          onChange={(e) =>
            onUpdate(c.id, { kind: e.target.value as "expense" | "income" })
          }
          className="rounded border border-transparent bg-surface px-2 py-1 outline-none hover:border-text-muted/30 focus-visible:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        >
          <option value="expense">{t("categories.expense")}</option>
          <option value="income">{t("categories.income")}</option>
        </select>
      </td>
      <td>
        <Switch
          label={t("categories.utility")}
          hideLabel
          checked={c.is_utility}
          onChange={(v) => onUpdate(c.id, { is_utility: v })}
        />
      </td>
      <td className="text-right">
        <Button
          variant="ghost"
          aria-label={t("categories.archiveNamed", { name: c.name })}
          title={t("categories.archiveHint")}
          onClick={() => onArchive(c.id)}
          className="inline-flex items-center gap-1"
        >
          <ArchiveIcon />
          {/* The icon keeps the aria-label above; the word costs width a phone hasn't got. */}
          <span className="hidden sm:inline">{t("categories.archive")}</span>
        </Button>
      </td>
    </tr>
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
      // A resting border plus a hover one so the cell reads as editable before it is touched.
      className="w-full rounded border border-transparent bg-transparent px-2 py-1 outline-none hover:border-text-muted/30 focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
    />
  );
}

function GripIcon() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="currentColor"
    >
      <circle cx="9" cy="6" r="1.6" />
      <circle cx="15" cy="6" r="1.6" />
      <circle cx="9" cy="12" r="1.6" />
      <circle cx="15" cy="12" r="1.6" />
      <circle cx="9" cy="18" r="1.6" />
      <circle cx="15" cy="18" r="1.6" />
    </svg>
  );
}

function ArchiveIcon() {
  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8" />
      <path d="M10 12h4" />
    </svg>
  );
}
