import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";

// Estimated popup height (item height x items + padding), used until the real one can be measured.
const ITEM_HEIGHT = 32;
const MENU_PADDING = 8;
const GAP = 4;

export type MenuItem = { label: string; onSelect: () => void };

type Props = {
  /** Names the trigger button, e.g. "More actions for Corner Grocer". */
  label: string;
  items: MenuItem[];
  /** Tabbable only on the active row, like the picker. */
  tabbable: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export function RowMenu({ label, items, tabbable, open, onOpenChange }: Props) {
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
    return (
      <span aria-hidden="true" className="invisible block px-2 py-1">
        ⋯
      </span>
    );
  return (
    <div ref={root} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        tabIndex={tabbable ? 0 : -1}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={label}
        onClick={() => onOpenChange(!open)}
        className="rounded px-2 py-1 text-text-muted hover:bg-surface hover:text-text"
      >
        <span aria-hidden="true">⋯</span>
      </button>
      {open && (
        <ul
          id={menuId}
          ref={popup}
          role="menu"
          style={place}
          className="fixed z-20 min-w-48 rounded-lg bg-surface p-1 shadow-lg ring-1 ring-text-muted/20"
        >
          {items.map((i, n) => (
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
                className="w-full rounded px-3 py-1.5 text-left text-sm hover:bg-surface-muted"
              >
                {i.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
