import { useId } from "react";
import { Link } from "@tanstack/react-router";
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
  ArchiveRestore,
  GripVertical,
  Layers,
  Plus,
  Trash2,
} from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { EmptyState } from "@/shared/ui/EmptyState";
import { IconButton } from "@/shared/ui/IconButton";
import type { Tracker } from "../api";
import { followOf, kindOf } from "./kinds";

type Props = {
  /** Every tracker, archived ones included, in the menu's order. */
  trackers: Tracker[];
  /** Marked as current (the wide layout, where the editor stands beside the list). */
  selectedId?: string;
  onAdd: () => void;
  onReorder: (ids: string[]) => void;
  onRestore: (tracker: Tracker) => void;
  onDelete: (tracker: Tracker) => void;
  /** Why the last reorder or restore failed. */
  error?: string | null;
};

/** Admin → Trackers' list: the menu's order (drag to change it), each tracker's kind and
 *  size, the archived ones collapsed at the bottom. Rows are links: the URL holds the pick. */
export function TrackerList({
  trackers,
  selectedId,
  onAdd,
  onReorder,
  onRestore,
  onDelete,
  error,
}: Props) {
  const { t } = useTranslation();
  const titleId = useId();
  const active = trackers.filter((tr) => !tr.archived_at);
  const archived = trackers.filter((tr) => tr.archived_at);
  const ids = active.map((tr) => tr.id);
  // Pointer drag for the mouse; Space/Enter + arrow keys on the handle (CategoryEditor's).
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
  const addButton = (
    <Button
      icon={<Plus aria-hidden="true" className="h-4 w-4" />}
      onClick={onAdd}
    >
      {t("trackers.admin.add")}
    </Button>
  );

  return (
    <section
      aria-labelledby={titleId}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-3`}
    >
      {/* This screen's one primary: every section of the editor saves on its own. With no
          tracker it moves into the empty state, so there is still one. */}
      <SectionHeader
        titleId={titleId}
        title={t("trackers.admin.list")}
        actions={active.length > 0 ? addButton : undefined}
      />
      {active.length === 0 ? (
        <EmptyState
          variant="inline"
          titleAs="h3"
          icon={<Layers />}
          title={t("trackers.none.title")}
          body={t("trackers.none.body")}
          action={addButton}
        />
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={onDragEnd}
        >
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            {/* gap-0.5: a selected row's fill and a hovered neighbour's never touch. */}
            <ul className="flex flex-col gap-0.5">
              {active.map((tr) => (
                <SortableRow
                  key={tr.id}
                  tracker={tr}
                  selected={tr.id === selectedId}
                />
              ))}
            </ul>
          </SortableContext>
          <p className="text-xs text-text-muted">
            {t("trackers.admin.dragHint")}
          </p>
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
            {t("trackers.admin.archivedCount", { count: archived.length })}
          </summary>
          <ul className="mt-2 flex flex-col divide-y divide-border">
            {archived.map((tr) => (
              <li key={tr.id} className="flex min-h-11 items-center gap-2">
                <Link
                  to="/admin/{-$tab}"
                  params={{ tab: "trackers" }}
                  search={{ tracker: tr.id }}
                  aria-current={tr.id === selectedId || undefined}
                  className="link min-w-0 flex-1 truncate"
                >
                  {tr.name}
                </Link>
                {/* Delete comes first, so Restore keeps its column. */}
                {!tr.in_use && (
                  <IconButton
                    size="sm"
                    label={t("trackers.admin.deleteNamed", { name: tr.name })}
                    onClick={() => onDelete(tr)}
                    icon={<Trash2 aria-hidden="true" className="h-4 w-4" />}
                  />
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  icon={
                    <ArchiveRestore aria-hidden="true" className="h-4 w-4" />
                  }
                  aria-label={t("trackers.admin.restoreNamed", {
                    name: tr.name,
                  })}
                  onClick={() => onRestore(tr)}
                >
                  {t("trackers.admin.restore")}
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function SortableRow({
  tracker: tr,
  selected,
}: {
  tracker: Tracker;
  selected: boolean;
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
  } = useSortable({ id: tr.id });
  const summary = [
    t(`trackers.admin.summaryKind.${kindOf(tr)}`),
    // Over time is the default: only the other mode is named.
    followOf(tr) === "total" && t("trackers.admin.summaryTotal"),
    t("trackers.admin.categoriesCount", { count: tr.category_count }),
    // No account of its own is left out, not written.
    tr.account_ids.length > 0 &&
      t("trackers.admin.accountsCount", { count: tr.account_ids.length }),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex min-h-14 items-center gap-2 rounded-md ${
        isDragging
          ? "relative z-10 bg-surface shadow-md"
          : selected
            ? // A bar on the left edge as well as the fill: not colour alone.
              "bg-surface-subtle shadow-[inset_3px_0_0_rgb(var(--primary))]"
            : "hover:bg-surface-subtle/60"
      }`}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={t("trackers.admin.reorder", { name: tr.name })}
        title={t("trackers.admin.dragHint")}
        className="ml-1 flex h-8 w-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-text-muted transition-colors hover:bg-surface-subtle hover:text-text active:cursor-grabbing"
      >
        <GripVertical aria-hidden="true" className="h-4 w-4" />
      </button>
      <Link
        to="/admin/{-$tab}"
        params={{ tab: "trackers" }}
        search={{ tracker: tr.id }}
        aria-current={selected || undefined}
        className="flex min-w-0 flex-1 flex-col gap-0.5 self-stretch justify-center rounded-md py-2 pr-2"
      >
        <span className="truncate text-sm font-medium text-text">
          {tr.name}
        </span>
        <span className="truncate text-xs text-text-muted">{summary}</span>
      </Link>
    </li>
  );
}
