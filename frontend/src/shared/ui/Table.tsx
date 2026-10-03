import type { ReactNode } from "react";

type Column<T> = { key: string; header: string; render: (row: T) => ReactNode };
type Props<T> = {
  /** Names the table for assistive tech; give one whenever the page holds more than one. */
  label?: string;
  columns: Column<T>[];
  rows: T[];
  /** While true the rows are placeholders: "still fetching" must not look like "nothing here". */
  loading?: boolean;
  /** Shown in place of the rows once a finished fetch returned nothing. */
  empty?: ReactNode;
  /**
   * A stable identity per row. Without it rows are keyed by array index, so any refetch or
   * reorder makes React reuse one row's DOM for another: a half-typed value jumps to a
   * different record and focus lands on the wrong control. Anything with editable cells or
   * polling must pass this.
   */
  rowKey?: (row: T) => string;
};

const SKELETON_ROWS = 4;

/* No `onRowClick`: a clickable <tr> is unreachable by keyboard and announces nothing.
   Rows that need an action carry a real <button> in a column of their own. */
export function Table<T>({
  columns,
  rows,
  loading,
  empty,
  rowKey,
  label,
}: Props<T>) {
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-text-muted/20 text-text-muted">
            {columns.map((c) => (
              <th key={c.key} className="px-3 py-2 font-medium">
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody aria-busy={loading || undefined}>
          {loading
            ? Array.from({ length: SKELETON_ROWS }, (_, i) => (
                <tr
                  key={`skeleton-${i}`}
                  className="border-b border-text-muted/10"
                >
                  {columns.map((c) => (
                    <td key={c.key} className="px-3 py-2">
                      <span className="block h-4 animate-pulse rounded bg-text-muted/10" />
                    </td>
                  ))}
                </tr>
              ))
            : rows.map((row, i) => (
                <tr
                  key={rowKey ? rowKey(row) : i}
                  className="border-b border-text-muted/10"
                >
                  {columns.map((c) => (
                    <td key={c.key} className="px-3 py-2">
                      {c.render(row)}
                    </td>
                  ))}
                </tr>
              ))}
          {!loading && rows.length === 0 && empty && (
            <tr>
              <td
                colSpan={columns.length}
                className="px-3 py-6 text-center text-text-muted"
              >
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
