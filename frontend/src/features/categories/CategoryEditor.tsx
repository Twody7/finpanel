import {
  forwardRef,
  useEffect,
  type Ref,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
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
  BarChart3,
  Trash2,
  GripVertical,
  Import,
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
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";

// The table's cells measure the box the table scrolls in (a container), not the window: in
// a narrow one (a phone, beside nothing) they tighten so a tracker's five columns fit
// without a sideways scroll; from 30rem they keep the shared rhythm. The base padding is
// replaced, never stacked, so the stylesheet's order can't pick the wrong one. Written out
// in full: Tailwind only builds the classes it finds whole in the source.
const CELL_X = "px-1 [@container(min-width:30rem)]:px-3";
const HEAD = TH.replace("px-3", CELL_X);
const CELL = TD.replace("px-3", CELL_X);

type Props = {
  /** Every category, archived ones included; the editor splits them itself. */
  categories: Category[];
  onCreate: (c: CategoryIn) => void;
  onUpdate: (id: string, patch: Partial<CategoryIn>) => void;
  onArchive: (id: string) => void;
  onRestore: (id: string) => void;
  /** Delete a category nothing uses (the server refuses one in use). */
  onDelete?: (id: string) => void;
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
  /** The row whose details show beside the list (the admin tab); marked as current. */
  selectedId?: string;
  /** A row is picked by a click anywhere on it or by focus landing in it. */
  onSelect?: (id: string) => void;
  /** Where there is no room for the panel: a button per row opens the details. */
  onDetails?: (id: string) => void;
  /** A row to scroll into view and, when it is a utility, put the cursor in its unit. */
  focusUnitId?: string;
  /** False where categories can't be utilities (a tracker's): no Utility column, no unit
   *  hint. */
  utility?: boolean;
  /** The kinds a category here may have (a tracker's kind decides). With one, the Kind
   *  column and its hint go and the Add form makes that kind. */
  kinds?: CategoryKind[];
  /** A button before Add that fills the list from elsewhere (a tracker's "Bring in from
   *  household"). */
  bringIn?: { label: string; onClick: () => void };
  /** Add's look; primary by default where framed. Secondary where the screen has its own
   *  primary (Admin → Trackers' Add tracker). */
  addVariant?: "primary" | "secondary";
  /** The list's heading; "Category list" by default. */
  title?: string;
  /** Replaces the empty state's title and body. */
  emptyTitle?: string;
  emptyBody?: string;
  /** With no category yet, Add moves into the empty state as its one next step (primary)
   *  and leaves the header. Ignored when `emptyAction` is given. */
  emptyAdd?: boolean;
  /** Whichever Add button shows, for a host that moves focus to it. */
  addButtonRef?: Ref<HTMLButtonElement>;
};

type CategoryKind = "expense" | "income";
const BOTH_KINDS: CategoryKind[] = ["expense", "income"];

export function CategoryEditor({
  categories,
  onCreate,
  onUpdate,
  onArchive,
  onRestore,
  onDelete,
  onReorder,
  emptyAction,
  error,
  framed = false,
  selectedId,
  onSelect,
  onDetails,
  focusUnitId,
  utility = true,
  kinds = BOTH_KINDS,
  bringIn,
  addVariant,
  title,
  emptyTitle,
  emptyBody,
  emptyAdd = false,
  addButtonRef,
}: Props) {
  const { t } = useTranslation();
  const listId = useId();
  const kindHintId = useId();
  const kindLockedId = useId();
  const unitHintId = useId();
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<Category | null>(null);
  const [draft, setDraft] = useState<CategoryIn>({
    name: "",
    emoji: "🏷️",
    kind: kinds[0] ?? "expense",
    is_utility: false,
  });
  const oneKind = kinds.length === 1 ? kinds[0] : undefined;
  const active = categories.filter((c) => c.archived_at === null);
  const archived = categories.filter((c) => c.archived_at !== null);
  const anyLocked = active.some(incomeLocked);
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

  const addInEmpty = emptyAdd && !emptyAction && active.length === 0;
  const add = (variant: "primary" | "secondary") => (
    <Button
      ref={addButtonRef}
      variant={variant}
      className="w-fit"
      icon={<Plus aria-hidden="true" className="h-4 w-4" />}
      onClick={() => setAdding(true)}
    >
      {t("categories.add")}
    </Button>
  );
  const addButton =
    !adding &&
    !addInEmpty &&
    add(addVariant ?? (framed ? "primary" : "secondary"));
  const bringInButton = bringIn && (
    <Button
      variant="secondary"
      className="w-fit"
      icon={<Import aria-hidden="true" className="h-4 w-4" />}
      onClick={bringIn.onClick}
    >
      {bringIn.label}
    </Button>
  );

  return (
    // One card, its width held to what six columns need: on a wide screen the kind and the
    // switch sit beside the names instead of across the page. Add sits in the header, the
    // hints under the list, archived categories at the end. The list stays one column - it
    // is a dnd-kit vertical sortable, and a grid would break the drop targets and the
    // arrow-key reordering model.
    <section
      aria-labelledby={listId}
      className={`flex w-full min-w-0 flex-col gap-3 ${framed ? `max-w-4xl xl:max-w-none ${card}` : ""}`}
    >
      <SectionHeader
        titleId={listId}
        title={title ?? t("categories.title")}
        actions={
          bringInButton || addButton ? (
            <>
              {bringInButton}
              {addButton}
            </>
          ) : undefined
        }
      />
      {adding && (
        <form
          className="flex flex-col gap-3 rounded-md border border-border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            onCreate(oneKind ? { ...draft, kind: oneKind } : draft);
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
      )}
      {active.length === 0 ? (
        // A bare header row over nothing read as broken; say it is empty and what to do.
        <EmptyState
          variant="inline"
          titleAs="h3"
          icon={<Tags />}
          title={emptyTitle ?? t("categories.emptyTitle")}
          body={
            emptyBody ??
            (emptyAction
              ? t("categories.emptyBody")
              : t("categories.emptyBodyNoDefaults"))
          }
          action={
            emptyAction ?? (addInEmpty && !adding ? add("primary") : undefined)
          }
        />
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={onDragEnd}
        >
          {/* Six columns do not fit a phone; scroll the table rather than the page body.
              Positioned, so the sr-only headers (absolute) stay inside the scroll box
              instead of widening the page. */}
          <div className="relative -mx-3 overflow-x-auto [container-type:inline-size]">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left">
                  <th scope="col" className={`${HEAD} w-10`}>
                    <span className="sr-only">{t("categories.order")}</span>
                  </th>
                  <th scope="col" className={`${HEAD} w-14`}>
                    {t("categories.emoji")}
                  </th>
                  <th
                    scope="col"
                    className={`${HEAD} w-full min-w-[4.5rem] [@container(min-width:30rem)]:min-w-[10rem]`}
                  >
                    {t("categories.name")}
                  </th>
                  {onDetails && (
                    <th scope="col" className={`${HEAD} w-10 xl:hidden`}>
                      <span className="sr-only">
                        {t("categories.detailsColumn")}
                      </span>
                    </th>
                  )}
                  {!oneKind && (
                    <th scope="col" className={HEAD}>
                      {t("categories.kind")}
                    </th>
                  )}
                  {utility && (
                    <th scope="col" className={`${HEAD} min-w-[9.5rem]`}>
                      {t("categories.utility")}
                    </th>
                  )}
                  <th scope="col" className={HEAD}>
                    <span className="sr-only">{t("categories.actions")}</span>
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
                      kindLockedId={kindLockedId}
                      unitHintId={unitHintId}
                      showKind={!oneKind}
                      showUtility={utility}
                      focusUnit={c.id === focusUnitId}
                      onUpdate={onUpdate}
                      onArchive={onArchive}
                      onDelete={onDelete ? () => setDeleting(c) : undefined}
                      selected={c.id === selectedId}
                      onSelect={onSelect && (() => onSelect(c.id))}
                      onDetails={onDetails && (() => onDetails(c.id))}
                    />
                  ))}
                </tbody>
              </SortableContext>
            </table>
          </div>
          {/* What a kind means for money moving the other way (each Kind select points
              here), and how to reorder: visible text, not only the handle's tooltip. */}
          <div className="flex flex-col gap-1 text-xs text-text-muted">
            {!oneKind && <p id={kindHintId}>{t("categories.kindHint")}</p>}
            {anyLocked && (
              <p id={kindLockedId}>{t("categories.kindIncomeLocked")}</p>
            )}
            {utility && <p id={unitHintId}>{t("categories.unitHint")}</p>}
            <p>{t("categories.dragHint")}</p>
          </div>
        </DndContext>
      )}
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      {archived.length > 0 && (
        <details className="border-t border-border pt-3 text-sm">
          <summary className="cursor-pointer rounded-sm font-medium">
            {t("categories.archivedCount", { count: archived.length })}
          </summary>
          <p className="mt-2 text-text-muted">{t("categories.archivedHint")}</p>
          <ul className="mt-2 flex max-w-md flex-col divide-y divide-border">
            {archived.map((c) => (
              <li key={c.id} className="flex min-h-11 items-center gap-2">
                <span aria-hidden="true">{c.emoji}</span>
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
                {onDelete && !c.in_use && (
                  <IconButton
                    size="sm"
                    label={t("categories.deleteNamed", { name: c.name })}
                    onClick={() => setDeleting(c)}
                    icon={<Trash2 aria-hidden="true" className="h-4 w-4" />}
                  />
                )}
                <Button
                  type="button"
                  variant="secondary"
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
      <ConfirmDialog
        open={!!deleting}
        title={t("categories.deleteTitle", { name: deleting?.name ?? "" })}
        body={t("categories.deleteBody")}
        confirmLabel={t("categories.delete")}
        onConfirm={() => {
          if (deleting) onDelete?.(deleting.id);
          setDeleting(null);
        }}
        onCancel={() => setDeleting(null)}
      />
    </section>
  );
}

/** A utility is an expense: its Kind can't be turned to income while Utility is on. */
const incomeLocked = (c: Category) => c.kind === "expense" && c.is_utility;

function SortableRow({
  category: c,
  kindHintId,
  kindLockedId,
  unitHintId,
  showKind,
  showUtility,
  focusUnit = false,
  onUpdate,
  onArchive,
  onDelete,
  selected = false,
  onSelect,
  onDetails,
}: {
  category: Category;
  kindHintId: string;
  kindLockedId: string;
  unitHintId: string;
  showKind: boolean;
  showUtility: boolean;
  focusUnit?: boolean;
  selected?: boolean;
  onSelect?: () => void;
  onDetails?: () => void;
  onUpdate: Props["onUpdate"];
  onArchive: Props["onArchive"];
  /** Offered only while nothing uses the category: a used one can only be archived. */
  onDelete?: () => void;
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
  const rowRef = useRef<HTMLTableRowElement | null>(null);
  const unitRef = useRef<HTMLInputElement | null>(null);
  const wasUtility = useRef(c.is_utility);
  // Switching Utility on puts the cursor in an empty unit, so the next keystroke goes where
  // it is wanted; a kept unit coming back does not take the focus.
  useEffect(() => {
    if (c.is_utility && !wasUtility.current && !c.unit)
      unitRef.current?.focus();
    wasUtility.current = c.is_utility;
  }, [c.is_utility, c.unit]);
  // A deep link (Utilities' "Add a unit"): bring the row into view and focus its unit.
  useEffect(() => {
    if (!focusUnit) return;
    rowRef.current?.scrollIntoView({ block: "center" });
    unitRef.current?.focus();
  }, [focusUnit]);
  return (
    <tr
      ref={(node) => {
        rowRef.current = node;
        setNodeRef(node);
      }}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      // A row being dragged floats above the others, so it takes the floating-layer shadow.
      // Picked by a click anywhere on the row or by focus landing in any of its controls,
      // so renaming a category also shows its details: no extra tab stop.
      onPointerDown={onSelect}
      onFocus={onSelect}
      aria-current={selected || undefined}
      className={`${TR} ${
        isDragging
          ? "relative z-10 bg-surface shadow-md"
          : selected
            ? // A bar on the left edge as well as the fill: not colour alone. Only where
              // the details panel stands beside the list.
              "hover:bg-surface-subtle/60 xl:bg-surface-subtle xl:shadow-[inset_3px_0_0_rgb(var(--primary))]"
            : "hover:bg-surface-subtle/60"
      }`}
    >
      <td className={`${CELL} py-2`}>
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
      <td className={`${CELL} py-2`}>
        <EmojiPicker
          label={t("categories.changeEmoji", { name: c.name })}
          value={c.emoji}
          onChange={(emoji) => onUpdate(c.id, { emoji })}
        />
      </td>
      <td className={`${CELL} py-2`}>
        <NameCell
          name={c.name}
          onCommit={(name) => name !== c.name && onUpdate(c.id, { name })}
        />
      </td>
      {onDetails && (
        <td className={`${CELL} py-2 xl:hidden`}>
          <IconButton
            size="sm"
            label={t("categories.details.button", { name: c.name })}
            onClick={onDetails}
            icon={<BarChart3 aria-hidden="true" className="h-4 w-4" />}
          />
        </td>
      )}
      {showKind && (
        <td className={`${CELL} whitespace-nowrap py-2`}>
          <div className="relative w-fit">
            <select
              aria-label={t("categories.kind")}
              aria-describedby={
                incomeLocked(c) ? `${kindHintId} ${kindLockedId}` : kindHintId
              }
              value={c.kind}
              onChange={(e) =>
                onUpdate(c.id, { kind: e.target.value as "expense" | "income" })
              }
              // Quiet until pointed at, like the name cell: a column of outlined boxes would
              // drown the names.
              className="min-h-9 cursor-pointer appearance-none rounded-md border border-transparent bg-transparent pl-1.5 pr-8 text-sm text-text transition-colors hover:border-input focus-visible:border-primary [@container(min-width:30rem)]:pl-2 [@container(min-width:30rem)]:pr-9"
            >
              <option value="expense">{t("categories.expense")}</option>
              {/* A utility is an expense: the server refuses the change; this keeps the
                person from meeting it. The label stays "Income", so the column keeps its
                width when Utility flips; why it is off is under the list and in a title. */}
              <option
                value="income"
                disabled={incomeLocked(c)}
                title={
                  incomeLocked(c) ? t("categories.kindIncomeLocked") : undefined
                }
              >
                {t("categories.income")}
              </option>
            </select>
            <SelectChevron />
          </div>
        </td>
      )}
      {showUtility && (
        <td className={`${CELL} whitespace-nowrap py-2`}>
          {/* An income row has no switch: a utility is an expense. */}
          {c.kind === "expense" && (
            <div className="inline-flex items-center gap-2">
              <Switch
                label={t("categories.utility")}
                hideLabel
                checked={c.is_utility}
                onChange={(v) => onUpdate(c.id, { is_utility: v })}
              />
              {c.is_utility && (
                <UnitCell
                  ref={unitRef}
                  name={c.name}
                  unit={c.unit ?? ""}
                  describedBy={unitHintId}
                  onCommit={(unit) => onUpdate(c.id, { unit })}
                />
              )}
            </div>
          )}
        </td>
      )}
      <td className={`${CELL} whitespace-nowrap py-2 text-right`}>
        <div className="flex justify-end gap-1">
          {/* Delete comes first, so Archive - on every row - keeps one column. */}
          {onDelete && !c.in_use && (
            <IconButton
              size="sm"
              label={t("categories.deleteNamed", { name: c.name })}
              onClick={onDelete}
              icon={<Trash2 aria-hidden="true" className="h-4 w-4" />}
            />
          )}
          <IconButton
            size="sm"
            label={t("categories.archiveNamed", { name: c.name })}
            // Overrides IconButton's own title: on hover, say what archiving does.
            title={t("categories.archiveHint")}
            onClick={() => onArchive(c.id)}
            icon={<Archive aria-hidden="true" className="h-4 w-4" />}
          />
        </div>
      </td>
    </tr>
  );
}

const UnitCell = forwardRef<
  HTMLInputElement,
  {
    name: string;
    unit: string;
    describedBy: string;
    onCommit: (v: string) => void;
  }
>(function UnitCell({ name, unit, describedBy, onCommit }, ref) {
  const { t } = useTranslation();
  const [v, setV] = useState(unit);
  const own = useRef<HTMLInputElement | null>(null);
  // A unit that changes elsewhere shows here, but never under the cursor: the person's own
  // save comes back equal to what they typed, so nothing is rewritten while they stay in it.
  useEffect(() => {
    if (document.activeElement !== own.current) setV(unit);
  }, [unit]);
  const commit = () => {
    const trimmed = v.trim();
    setV(trimmed);
    if (trimmed !== unit) onCommit(trimmed);
  };
  return (
    <input
      ref={(node) => {
        own.current = node;
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      }}
      aria-label={t("categories.unitFor", { name })}
      aria-describedby={describedBy}
      placeholder={t("categories.unitPlaceholder")}
      maxLength={16}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        }
      }}
      // Always outlined, unlike the name: it is usually empty when it appears.
      className="min-h-9 w-24 rounded-md border border-input bg-surface px-2 text-sm text-text transition-colors hover:border-text-muted focus-visible:border-primary"
    />
  );
});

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
