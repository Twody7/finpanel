import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Pencil } from "lucide-react";
import { Dialog } from "./Dialog";
import { IconButton } from "./IconButton";

type Props = {
  /** The row's name: the dialog's heading and accessible name. Wraps, never truncated. */
  title: string;
  /** A muted line under the title (where the row comes from, its account). */
  subtitle?: ReactNode;
  /** The row's lead figure (its amount or value), above the facts. */
  lead?: ReactNode;
  /** The facts: a `DetailList`. */
  children: ReactNode;
  /** A read-only note after the facts, for a row that can't be edited (or only partly). */
  note?: ReactNode;
  onClose: () => void;
  /** Gives focus back to the row once the view has closed (×, Escape, backdrop). */
  returnFocus?: () => void;
} & (
  | {
      /**
       * The row's editor, shown in this same dialog when the pencil is pressed. It renders its
       * own `<Dialog>` (hosted here: see `Dialog`'s `hosted`) whose `onClose` must be `back`:
       * Cancel, Escape and a finished save return to the view, with focus on the pencil.
       * Without it there is no pencil.
       */
      renderEditor?: (back: () => void) => ReactNode;
      /** The pencil's accessible name and tooltip: the list's own Edit wording. */
      editLabel: string;
    }
  | { renderEditor?: undefined; editLabel?: undefined }
);

/**
 * A row's read-only view (Transactions, Rules, Net worth items, Investments holdings): a `md`
 * dialog with the row's facts and, when it can be edited, a pencil left of the close button
 * that turns the same dialog into the row's editor. No footer buttons: × closes, the pencil
 * edits.
 */
export function RowViewDialog({
  title,
  subtitle,
  lead,
  children,
  note,
  onClose,
  returnFocus,
  renderEditor,
  editLabel,
}: Props) {
  const [editing, setEditing] = useState(false);
  // Whether the editor is open, for `back`: an editor that has already left (below) and
  // calls it after its save finishes changes nothing.
  const editingNow = useRef(false);
  const pencilRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const backToPencil = useRef(false);
  const canEdit = renderEditor !== undefined;

  const back = useCallback(() => {
    if (!editingNow.current) return;
    editingNow.current = false;
    backToPencil.current = true;
    setEditing(false);
  }, []);
  useLayoutEffect(() => {
    if (editing || !backToPencil.current) return;
    backToPencil.current = false;
    pencilRef.current?.focus();
  }, [editing]);
  // The row stopped being editable (a save that sold it out), while its editor was open or
  // just after it returned: the editor leaves, and with the pencil gone the heading takes the
  // focus (the pencil's, or the editor's), once it is the view's again (an editor's title
  // stands in for it until the editor has left).
  const toHeading = useRef(false);
  const couldEdit = useRef(canEdit);
  useLayoutEffect(() => {
    const lost = couldEdit.current && !canEdit;
    couldEdit.current = canEdit;
    if (!lost) return;
    const focusGone =
      !document.activeElement || document.activeElement === document.body;
    if (editing || focusGone) toHeading.current = true;
    if (editing) {
      editingNow.current = false;
      setEditing(false);
    }
  }, [canEdit, editing]);
  useLayoutEffect(() => {
    if (!toHeading.current || !headingRef.current) return;
    toHeading.current = false;
    headingRef.current.focus();
  });

  // Focus goes back to the row only after a close the person asked for, once the dialog has
  // left the page (an open modal makes the row inert): not on StrictMode's rehearsal unmount.
  const closing = useRef(false);
  const latestReturn = useRef(returnFocus);
  useLayoutEffect(() => {
    latestReturn.current = returnFocus;
  });
  useEffect(
    () => () => {
      if (closing.current) latestReturn.current?.();
    },
    [],
  );
  const close = () => {
    closing.current = true;
    onClose();
  };

  return (
    <Dialog
      open
      hosted={editing && renderEditor ? renderEditor(back) : undefined}
      size="md"
      onClose={close}
      title={title}
      titleRef={headingRef}
      initialFocus={canEdit ? pencilRef : headingRef}
      headerActions={
        canEdit && !editing ? (
          <IconButton
            ref={pencilRef}
            variant="secondary"
            size="sm"
            label={editLabel ?? ""}
            onClick={() => {
              editingNow.current = true;
              setEditing(true);
            }}
            icon={<Pencil aria-hidden="true" className="h-4 w-4" />}
          />
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4">
        {/* Close under the title, as an editor's subtitle sits (`LineSubtitle`). */}
        {subtitle && (
          <div className="-mt-3 text-sm text-text-muted">{subtitle}</div>
        )}
        {lead && (
          <div className="text-2xl font-semibold tabular-nums">{lead}</div>
        )}
        {children}
        {note && <p className="text-sm text-text-muted">{note}</p>}
      </div>
    </Dialog>
  );
}
