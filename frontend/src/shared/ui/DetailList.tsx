import type { ReactNode } from "react";

export type DetailItem = { label: string; value: ReactNode };

/**
 * A row's facts as label/value pairs (a `<dl>`), for a view dialog. It decides by its own
 * width: below 30rem each label sits above its value; from 30rem labels take a 9rem column.
 * Values wrap and never truncate: the view is where the full text is read. A pair whose value
 * is absent (`null`, `undefined`, `false` or "") is left out; pass a word where "none" is
 * itself information.
 */
export function DetailList({ items }: { items: DetailItem[] }) {
  const shown = items.filter(
    (i) => i.value != null && i.value !== false && i.value !== "",
  );
  return (
    <div className="[container-type:inline-size]">
      <dl className="flex flex-col gap-3">
        {shown.map((i, n) => (
          <div
            key={`${i.label}-${n}`}
            className="grid gap-0.5 [@container(min-width:30rem)]:grid-cols-[9rem_1fr] [@container(min-width:30rem)]:gap-x-4"
          >
            {/* Written out whole: Tailwind only generates classes it finds as literal text. */}
            <dt className="text-xs font-medium text-text-muted [@container(min-width:30rem)]:text-sm [@container(min-width:30rem)]:font-normal">
              {i.label}
            </dt>
            <dd className="min-w-0 break-words text-sm text-text">{i.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
