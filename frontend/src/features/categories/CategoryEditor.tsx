import { useId, useState, type ReactNode } from "react";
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
import {
  Archive,
  ArchiveRestore,
  GripVertical,
  Plus,
  Tags,
} from "lucide-react";
import type { Category, CategoryIn } from "./useCategories";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { EmptyState } from "@/shared/ui/EmptyState";
import { IconButton } from "@/shared/ui/IconButton";
import { Input } from "@/shared/ui/Input";
import { SelectChevron } from "@/shared/ui/Select";
import { Switch } from "@/shared/ui/Switch";
import { TD, TH, TR } from "@/shared/ui/Table";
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
   * Rendered inside the list's empty state - the caller decides when (e.g. only once the
   * household has zero categories). Keeps "Add default categories" next to the list it fills
   * instead of loose on the page.
   */
  emptyAction?: ReactNode;
  /** A create/update/archive/restore/reorder error, rendered inside the list section. */
  error?: string | null;
  /**
   * True where the editor sits straight on the page (the admin Categories tab): the list
   * and the Manage aside each become a card. Off (the default) where a host already
   * supplies the card, as the setup wizard's step does, so no card lands inside a card.
   */
  framed?: boolean;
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
  framed = false,
}: Props) {
  const { t } = useTranslation();
  const listId = useId();
  const manageId = useId();
  const kindHintId = useId();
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

  const card = framed ? `${CARD} ${CARD_PADDING}` : "";

  return (
    // Framed, two cards side by side at `2xl`: the list, and the Add/archived controls pinned
    // in a 20rem aside beside it (below that the aside drops back underneath the list). Not
    // `xl`: Admin's section nav takes 200px there, and the six-column list would scroll in
    // what is left. Unframed hosts (the wizard's narrow step) always stack. The list itself
    // stays one column - it is a dnd-kit vertical sortable, and a grid would break both the
    // drop targets and the arrow-key reordering model.
    <div
      className={`grid w-full items-start gap-6 ${
        framed ? "2xl:grid-cols-[minmax(0,1fr)_20rem]" : ""
      }`}
    >
      <section
        aria-labelledby={listId}
        className={`flex min-w-0 flex-col gap-3 ${card}`}
      >
        <SectionHeader titleId={listId} title={t("categories.title")} />
        {active.length === 0 ? (
          // A bare header row over nothing read as broken; say it is empty and what to do.
          <EmptyState
            variant="inline"
            titleAs="h3"
            icon={<Tags />}
            title={t("categories.emptyTitle")}
            body={
              emptyAction
                ? t("categories.emptyBody")
                : t("categories.emptyBodyNoDefaults")
            }
            action={emptyAction}
          />
        ) : (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={onDragEnd}
          >
            {/* Six columns do not fit a phone; scroll the table rather than the page body. */}
            <div className="-mx-3 overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left">
                    <th scope="col" className={`${TH} w-10`}>
                      <span className="sr-only">{t("categories.order")}</span>
                    </th>
                    <th scope="col" className={`${TH} w-14`}>
                      {t("categories.emoji")}
                    </th>
                    <th scope="col" className={`${TH} w-full min-w-[10rem]`}>
                      {t("categories.name")}
                    </th>
                    <th scope="col" className={TH}>
                      {t("categories.kind")}
                    </th>
                    <th scope="col" className={TH}>
                      {t("categories.utility")}
                    </th>
                    <th scope="col" className={TH}>
                      <span className="sr-only">{t("categories.archive")}</span>
                    </th>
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
                        kindHintId={kindHintId}
                        onUpdate={onUpdate}
                        onArchive={onArchive}
                      />
                    ))}
                  </tbody>
                </SortableContext>
              </table>
            </div>
            {/* What a kind means for money moving the other way: the bank's sign is kept,
                so this is how a refund or a pay correction reads. Each Kind select points
                here too. */}
            <p id={kindHintId} className="text-xs text-text-muted">
              {t("categories.kindHint")}
            </p>
          </DndContext>
        )}
        {error && (
          <Alert tone="danger" role="alert">
            {error}
          </Alert>
        )}
      </section>
      {/* self-start (via the grid's items-start) plus 2xl:sticky keeps Add/Archived in view
          beside a long list, without following the list's own height. Unframed, a rule
          divides it from the list above. */}
      <section
        aria-labelledby={manageId}
        className={`flex flex-col gap-4 ${
          framed
            ? `${card} 2xl:sticky 2xl:top-8`
            : "border-t border-border pt-6"
        }`}
      >
        <SectionHeader titleId={manageId} title={t("categories.manageTitle")} />
        {adding ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              onCreate(draft);
              setAdding(false);
              setDraft({ ...draft, name: "" });
            }}
          >
            <div className="flex items-end gap-2">
              <div className="pb-0.5">
                <EmojiPicker
                  label={t("categories.newEmoji")}
                  value={draft.emoji}
                  onChange={(emoji) => setDraft({ ...draft, emoji })}
                />
              </div>
              <div className="min-w-0 flex-1">
                <Input
                  className="w-full max-w-sm"
                  label={t("categories.newName")}
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  required
                  autoFocus
                />
              </div>
            </div>
            {/* Cancel left, primary right. */}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setAdding(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button type="submit">{t("common.save")}</Button>
            </div>
          </form>
        ) : (
          <Button
            variant="secondary"
            className="w-fit"
            icon={<Plus aria-hidden="true" className="h-4 w-4" />}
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
          <details className="border-t border-border pt-3 text-sm">
            <summary className="cursor-pointer rounded-sm font-medium">
              {t("categories.archivedCount", { count: archived.length })}
            </summary>
            <p className="mt-2 text-text-muted">
              {t("categories.archivedHint")}
            </p>
            <ul className="mt-2 flex flex-col divide-y divide-border">
              {archived.map((c) => (
                <li key={c.id} className="flex min-h-11 items-center gap-2">
                  <span aria-hidden="true">{c.emoji}</span>
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    icon={
                      <ArchiveRestore aria-hidden="true" className="h-4 w-4" />
                    }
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
      </section>
    </div>
  );
}

function SortableRow({
  category: c,
  kindHintId,
  onUpdate,
  onArchive,
}: {
  category: Category;
  kindHintId: string;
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
      // A row being dragged floats above the others, so it takes the floating-layer shadow.
      className={`${TR} ${
        isDragging
          ? "relative z-10 bg-surface shadow-md"
          : "hover:bg-surface-subtle/60"
      }`}
    >
      <td className={`${TD} py-2`}>
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={t("categories.dragHandle", { name: c.name })}
          title={t("categories.dragHint")}
          className="flex h-8 w-8 cursor-grab touch-none items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-subtle hover:text-text active:cursor-grabbing"
        >
          <GripVertical aria-hidden="true" className="h-4 w-4" />
        </button>
      </td>
      <td className={`${TD} py-2`}>
        <EmojiPicker
          label={t("categories.changeEmoji", { name: c.name })}
          value={c.emoji}
          onChange={(emoji) => onUpdate(c.id, { emoji })}
        />
      </td>
      <td className={`${TD} py-2`}>
        <NameCell
          name={c.name}
          onCommit={(name) => name !== c.name && onUpdate(c.id, { name })}
        />
      </td>
      <td className={`${TD} whitespace-nowrap py-2`}>
        <div className="relative w-fit">
          <select
            aria-label={t("categories.kind")}
            aria-describedby={kindHintId}
            value={c.kind}
            onChange={(e) =>
              onUpdate(c.id, { kind: e.target.value as "expense" | "income" })
            }
            // Quiet until pointed at, like the name cell: a column of outlined boxes would
            // drown the names.
            className="min-h-9 cursor-pointer appearance-none rounded-md border border-transparent bg-transparent pl-2 pr-9 text-sm text-text transition-colors hover:border-input focus-visible:border-primary"
          >
            <option value="expense">{t("categories.expense")}</option>
            <option value="income">{t("categories.income")}</option>
          </select>
          <SelectChevron />
        </div>
      </td>
      <td className={`${TD} whitespace-nowrap py-2`}>
        <Switch
          label={t("categories.utility")}
          hideLabel
          checked={c.is_utility}
          onChange={(v) => onUpdate(c.id, { is_utility: v })}
        />
      </td>
      <td className={`${TD} py-2 text-right`}>
        <IconButton
          size="sm"
          label={t("categories.archiveNamed", { name: c.name })}
          // Overrides IconButton's own title: on hover, say what archiving does.
          title={t("categories.archiveHint")}
          onClick={() => onArchive(c.id)}
          icon={<Archive aria-hidden="true" className="h-4 w-4" />}
        />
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
      className="min-h-9 w-full rounded-md border border-transparent bg-transparent px-2 text-sm text-text transition-colors hover:border-input focus-visible:border-primary focus-visible:bg-surface"
    />
  );
}
