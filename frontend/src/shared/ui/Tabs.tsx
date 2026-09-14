import type { KeyboardEvent } from "react";

type Tab = { key: string; label: string };
type Props = { tabs: Tab[]; value: string; onChange: (key: string) => void };

/** Ids shared with the panel the host renders, so `aria-controls`/`aria-labelledby` pair up. */
export const tabId = (key: string) => `tab-${key}`;
export const tabPanelId = (key: string) => `panel-${key}`;

/**
 * The WAI-ARIA tabs pattern with automatic activation: exactly one tab is in the tab order
 * (roving tabindex) and the arrow keys move between them, so the whole strip costs one Tab
 * press instead of one per tab.
 */
export function Tabs({ tabs, value, onChange }: Props) {
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const keys = tabs.map((t) => t.key);
    const i = keys.indexOf(value);
    if (i < 0) return;
    const next =
      e.key === "ArrowRight"
        ? keys[(i + 1) % keys.length]
        : e.key === "ArrowLeft"
          ? keys[(i - 1 + keys.length) % keys.length]
          : e.key === "Home"
            ? keys[0]
            : e.key === "End"
              ? keys[keys.length - 1]
              : undefined;
    if (next === undefined) return;
    e.preventDefault();
    onChange(next);
    // Focus follows selection, or the next arrow press would land on a tab that is no
    // longer the current one (and which roving tabindex has just taken out of the order).
    const target = e.currentTarget.querySelector<HTMLButtonElement>(
      `#${tabId(next)}`,
    );
    target?.focus();
    // With seven tabs the strip overflows on a phone; roving tabindex would otherwise move
    // focus to a tab that is off-screen with no way to scroll to it.
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  return (
    <div
      role="tablist"
      onKeyDown={onKeyDown}
      className="flex gap-1 overflow-x-auto border-b border-text-muted/20"
    >
      {tabs.map((t) => {
        const selected = t.key === value;
        return (
          <button
            key={t.key}
            id={tabId(t.key)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={tabPanelId(t.key)}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.key)}
            className={`px-3 py-2 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${
              selected
                ? "border-b-2 border-accent text-text"
                : "text-text-muted hover:text-text"
            }`}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}
