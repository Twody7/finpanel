import type { LucideIcon } from "lucide-react";

/**
 * A small square tile holding a figure's or a card's icon, before its label: the sidebar's
 * page mark at label size, in the logo's bars like the menu's selected tile (owner's choice),
 * so a figure on Home carries the icon of the page it comes from. Decorative: the label
 * beside it names the thing.
 */
export function IconTile({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-6 shrink-0 place-items-center rounded-sm bg-brand-bars text-brand-navy"
    >
      <Icon aria-hidden="true" strokeWidth={2} className="size-3.5" />
    </span>
  );
}
