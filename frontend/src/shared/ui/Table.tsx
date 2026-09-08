import type { ReactNode } from "react";

type Column<T> = { key: string; header: string; render: (row: T) => ReactNode };
type Props<T> = {
  columns: Column<T>[];
  rows: T[];
  onRowClick?: (row: T) => void;
};

export function Table<T>({ columns, rows, onRowClick }: Props<T>) {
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
        <tbody>
          {rows.map((row, i) => (
            <tr
              key={i}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              className={`border-b border-text-muted/10 ${onRowClick ? "cursor-pointer hover:bg-surface-muted" : ""}`}
            >
              {columns.map((c) => (
                <td key={c.key} className="px-3 py-2">
                  {c.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
