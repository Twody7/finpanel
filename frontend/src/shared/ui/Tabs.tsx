import type { KeyboardEvent, ReactNode } from "react";

/** `icon` is decoration before the label (aria-hidden by the caller); the label names the tab. */
type Tab = {
  key: string;
  label: string;
  icon?: ReactNode;
  /** A label that may be long (a person's name): cut at 12rem, whole in the tooltip. */
  truncate?: boolean;
  /** A guided tour's `data-tour` hook for this tab. */
  tour?: string;
};
type Props = {
  tabs: Tab[];
  value: string;
  onChange: (key: string) => void;
  /** Names the strip when nothing visible does ("Children"). */
  label?: string;
};

/** Ids shared with the panel the host renders, so `aria-controls`/`aria-labelledby` pair up. */
export const tabId = (key: string) => `tab-${key}`;
export const tabPanelId = (key: string) => `panel-${key}`;

/**
 * The WAI-ARIA tabs pattern with automatic activation: exactly one tab is in the tab order
 * (roving tabindex) and the arrow keys move between them, so the whole strip costs one Tab
 * press instead of one per tab.
 */
export function Tabs({ tabs, value, onChange, label }: Props) {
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
      aria-label={label}
      onKeyDown={onKeyDown}
      className="flex gap-1 overflow-x-auto border-b border-border"
    >
      {tabs.map((t) => {
        const selected = t.key === value;
        return (
          <button
            key={t.key}
            id={tabId(t.key)}
            type="button"
            role="tab"
            data-tour={t.tour}
            aria-selected={selected}
            aria-controls={tabPanelId(t.key)}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(t.key)}
            // The selected tab is marked by weight and a 2px bar as well as colour: blue, as the
            // menu's selected item.
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 pb-2.5 pt-2 text-sm transition-colors focus-visible:outline-offset-[-2px] ${
              selected
                ? "border-primary font-semibold text-primary-subtle-text"
                : "border-transparent font-medium text-text-muted hover:border-border-strong hover:text-text"
            }`}
          >
            {t.icon ? (
              <span className="inline-flex items-center gap-1.5">
                {t.icon}
                {t.truncate ? (
                  <span title={t.label} className="max-w-[12rem] truncate">
                    {t.label}
                  </span>
                ) : (
                  t.label
                )}
              </span>
            ) : (
              t.label
            )}
          </button>
        );
      })}
    </div>
  );
}
