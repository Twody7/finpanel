import { useState, type ReactNode } from "react";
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
  /**
   * Rendered inside the list card, below the table - the caller decides when (e.g. only
   * once the household has zero categories). Keeps "Seed defaults" off the bare page
   * background, per the rule that nothing in a tab sits directly on it.
   */
  emptyAction?: ReactNode;
  /** A create/update/archive/restore/reorder error, rendered inside the list card. */
  error?: string | null;
};

export function CategoryEditor({
  categories,
  onCreate,
  onUpdate,
  onArchive,
  onRestore,
  onReorder,
  emptyAction,
  error,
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
    // A grid of cards, not a stack: the list is one column, the Add/archived controls are
    // pinned in a 20rem aside beside it (below `xl` the aside drops back underneath the
    // list, i.e. today's order and behaviour). The list itself stays one column - it is a
    // dnd-kit vertical sortable, and a grid would break both the drop targets and the
    // arrow-key reordering model.
    <div className="grid w-full items-start gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="rounded-lg bg-surface-muted p-4">
        <h3 className="mb-3 text-sm font-semibold">{t("categories.title")}</h3>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={onDragEnd}
        >
          {/* Six columns do not fit a phone; scroll the table rather than the page body. */}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-text-muted/20 text-left text-text-muted">
                  <th className="w-8 px-3 py-2">
                    <span className="sr-only">{t("categories.order")}</span>
                  </th>
                  <th className="w-12 px-3 py-2">{t("categories.emoji")}</th>
                  <th className="w-full min-w-[10rem] px-3 py-2">
                    {t("categories.name")}
                  </th>
                  <th className="px-3 py-2">{t("categories.kind")}</th>
                  <th className="px-3 py-2">{t("categories.utility")}</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <SortableContext
                items={ids}
                strategy={verticalListSortingStrategy}
              >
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
        {/* Rendered inside the card so it never sits directly on the page background. */}
        {emptyAction && <div className="mt-4">{emptyAction}</div>}
        {error && (
          <p role="alert" className="mt-2 text-sm text-negative">
            {error}
          </p>
        )}
      </div>
      {/* self-start (via the grid's items-start) plus xl:sticky keeps Add/Archived in view
          beside a long list, without following the list card's own height. */}
      <div className="flex flex-col gap-4 rounded-lg bg-surface-muted p-4 xl:sticky xl:top-6">
        <h3 className="text-sm font-semibold">{t("categories.manageTitle")}</h3>
        {adding ? (
          <form
            className="flex flex-col items-start gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              onCreate(draft);
              setAdding(false);
              setDraft({ ...draft, name: "" });
            }}
          >
            <div className="flex items-end gap-2">
              <EmojiPicker
                label={t("categories.newEmoji")}
                value={draft.emoji}
                onChange={(emoji) => setDraft({ ...draft, emoji })}
              />
              <Input
                className="w-full max-w-sm"
                label={t("categories.newName")}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                required
                autoFocus
              />
            </div>
            <div className="flex gap-2">
              <Button type="submit">{t("common.save")}</Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setAdding(false)}
              >
                {t("common.cancel")}
              </Button>
            </div>
          </form>
        ) : (
          <Button
            variant="secondary"
            className="w-fit"
            onClick={() => setAdding(true)}
          >
            {t("categories.add")}
          </Button>
        )}
        {/* Previously only a `title=` tooltip, which a keyboard/touch user never sees; kept
            below as visible text, the title stays too since it names the handle for a
            mouse user. */}
        <p className="text-xs text-text-muted">{t("categories.dragHint")}</p>
        {archived.length > 0 && (
          <details className="border-t border-text-muted/20 pt-3 text-sm">
            <summary className="cursor-pointer font-medium">
              {t("categories.archivedCount", { count: archived.length })}
            </summary>
            <p className="mt-2 text-text-muted">
              {t("categories.archivedHint")}
            </p>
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
      <td className="px-3 py-2">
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
      <td className="px-3 py-2">
        <EmojiPicker
          label={t("categories.changeEmoji", { name: c.name })}
          value={c.emoji}
          onChange={(emoji) => onUpdate(c.id, { emoji })}
        />
      </td>
      <td className="px-3 py-2">
        <NameCell
          name={c.name}
          onCommit={(name) => name !== c.name && onUpdate(c.id, { name })}
        />
      </td>
      <td className="whitespace-nowrap px-3 py-2">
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
      <td className="whitespace-nowrap px-3 py-2">
        <Switch
          label={t("categories.utility")}
          hideLabel
          checked={c.is_utility}
          onChange={(v) => onUpdate(c.id, { is_utility: v })}
        />
      </td>
      <td className="px-3 py-2 text-right">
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
