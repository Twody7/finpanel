import type { ReactNode } from "react";

type Column<T> = { key: string; header: string; render: (row: T) => ReactNode };
type Props<T> = {
  columns: Column<T>[];
  rows: T[];
  /** While true the rows are placeholders: "still fetching" must not look like "nothing here". */
  loading?: boolean;
  /** Shown in place of the rows once a finished fetch returned nothing. */
  empty?: ReactNode;
};

const SKELETON_ROWS = 4;

/* No `onRowClick`: a clickable <tr> is unreachable by keyboard and announces nothing.
   Rows that need an action carry a real <button> in a column of their own. */
export function Table<T>({ columns, rows, loading, empty }: Props<T>) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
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
                <tr key={i} className="border-b border-text-muted/10">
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
