import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { MoreHorizontal } from "lucide-react";
import { IconButton } from "./IconButton";

// Estimated popup height (item height x items + padding), used until the real one can be measured.
const ITEM_HEIGHT = 36;
const MENU_PADDING = 10;
const GAP = 4;

export type ActionMenuItem = {
  label: string;
  onSelect: () => void;
  /** A lucide icon before the label (`aria-hidden`, h-4 w-4): it takes the item's colour. */
  icon?: ReactNode;
  /** Destroys something (Delete): in the danger colour. */
  danger?: boolean;
  /** A rule above it, setting it apart from the items before (a danger item last). */
  separatorBefore?: boolean;
};

type Props = {
  /** Names the trigger button, e.g. "More actions for Corner Grocer". */
  label: string;
  items: ActionMenuItem[];
  /** False to keep the trigger out of the tab order (a grid's inactive rows). */
  tabbable?: boolean;
  /** Controlled when given (a list keeping one row's menu open at a time); else its own. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The trigger's id, for focus to come back to it from elsewhere (a dialog it opened). */
  triggerId?: string;
  disabled?: boolean;
};

/**
 * A ⋯ button opening a menu of a row's less frequent actions (Expenses' rows, an Investments
 * line, a Kraken key's line). The menu is fixed to the viewport (no scrolling ancestor clips
 * it), opens upward when there is no room below, and closes on scroll, resize, a click away,
 * Escape or Tab. ArrowDown on the trigger opens it; arrows, Home and End move between items;
 * choosing one closes the menu and gives focus back to the trigger before it acts.
 */
export function ActionMenu({
  label,
  items,
  tabbable = true,
  open: openProp,
  onOpenChange: onOpenChangeProp,
  triggerId,
  disabled,
}: Props) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const onOpenChange = onOpenChangeProp ?? setOwnOpen;
  const menuId = useId();
  const change = useRef(onOpenChange);
  change.current = onOpenChange;
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLUListElement>(null);
  const [place, setPlace] = useState<CSSProperties>({});

  // The popup is fixed to the viewport so no scrolling ancestor (the table wrapper) can clip it.
  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const r = button.current.getBoundingClientRect();
    const height =
      popup.current?.offsetHeight || items.length * ITEM_HEIGHT + MENU_PADDING;
    const right = window.innerWidth - r.right;
    const below = window.innerHeight - r.bottom - GAP;
    const above = r.top - GAP;
    setPlace(
      below < height && above > below
        ? { right, bottom: window.innerHeight - r.top + GAP }
        : { right, top: r.bottom + GAP },
    );
  }, [open, items.length]);

  // A fixed popup would stay behind as the page moves under it: close on any scroll or resize.
  useEffect(() => {
    if (!open) return;
    const close = () => change.current(false);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) change.current(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  // Opening moves focus into the menu, onto its first item.
  useEffect(() => {
    if (open) itemRefs.current[0]?.focus();
  }, [open]);

  function onKeyDown(e: KeyboardEvent) {
    // Nothing typed in here is the grid's: Enter, Space, Delete and letters stay with the menu.
    e.stopPropagation();
    const at = itemRefs.current.indexOf(e.target as HTMLButtonElement);
    const focusItem = (n: number) => {
      e.preventDefault();
      itemRefs.current[(n + items.length) % items.length]?.focus();
    };
    if (!open) {
      if (e.key === "ArrowDown" && e.target === button.current) {
        e.preventDefault();
        onOpenChange(true);
      }
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        return focusItem(at + 1);
      case "ArrowUp":
        return focusItem(at === -1 ? items.length - 1 : at - 1);
      case "Home":
        return focusItem(0);
      case "End":
        return focusItem(items.length - 1);
      case "Escape":
        e.preventDefault();
        onOpenChange(false);
        button.current?.focus();
        return;
      case "Tab":
        // Leave the menu from the trigger, so Tab continues from the row rather than from nowhere.
        button.current?.focus();
        onOpenChange(false);
        return;
    }
  }

  // Nothing to offer yet: hold the column's place unseen, so sorting a row moves nothing.
  if (items.length === 0)
    return <span aria-hidden="true" className="invisible block h-8 w-8" />;
  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <IconButton
        ref={button}
        id={triggerId}
        disabled={disabled}
        size="sm"
        tabIndex={tabbable ? 0 : -1}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        label={label}
        onClick={() => onOpenChange(!open)}
        className="aria-expanded:bg-surface-subtle aria-expanded:text-text"
        icon={<MoreHorizontal aria-hidden="true" className="h-4 w-4" />}
      />
      {open && (
        <ul
          id={menuId}
          ref={popup}
          role="menu"
          style={place}
          className="fixed z-20 min-w-48 rounded-md border border-border bg-surface p-1 shadow-md"
        >
          {items.map((i, n) => [
            i.separatorBefore && n > 0 && (
              <li
                key={`${i.label}-rule`}
                role="separator"
                className="my-1 border-t border-border"
              />
            ),
            <li key={i.label} role="none">
              <button
                ref={(el) => {
                  itemRefs.current[n] = el;
                }}
                type="button"
                role="menuitem"
                tabIndex={-1}
                onClick={() => {
                  onOpenChange(false);
                  button.current?.focus();
                  i.onSelect();
                }}
                // Focus moves item to item with the arrows: the ring sits inside, where the
                // menu's padding cannot clip it, and the fill marks the item as well.
                className={`flex min-h-9 w-full items-center gap-2 rounded px-2.5 text-left text-sm transition-colors hover:bg-surface-subtle focus:bg-surface-subtle focus-visible:outline-offset-[-2px] ${
                  i.danger ? "text-danger" : "text-text"
                }`}
              >
                {i.icon}
                {i.label}
              </button>
            </li>,
          ])}
        </ul>
      )}
    </div>
  );
}
