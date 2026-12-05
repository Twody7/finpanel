import type { ReactNode } from "react";
import { Skeleton } from "./Skeleton";
import { useRowOpen } from "./rowOpen";

type Column<T> = {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  /** Amounts and counts align right so their digits line up. */
  align?: "left" | "right";
};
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
  /**
   * A click on a row opens its view (`rowOpen`'s rule: not on a control, not a text drag).
   * It is the pointer's shortcut only: each row must still carry a real button that opens
   * the view (its name), for the keyboard and screen readers.
   */
  onOpenRow?: (row: T) => void;
  /** Keys of the columns whose cells hold controls (a Switch, ⋯): the whole cell is the
   *  control's (`data-row-control`), so a near miss beside it opens nothing. */
  controlColumns?: string[];
};

const SKELETON_ROWS = 4;

/** Shared cell rhythm, exported for the hand-built tables that need their own markup. */
export const TH =
  "h-10 px-3 text-xs font-medium text-text-muted whitespace-nowrap";
export const TD = "px-3 py-2.5 align-middle";
export const TR = "border-t border-border transition-colors";

/* A clickable <tr> alone is unreachable by keyboard and announces nothing: rows that need an
   action carry a real <button>, and `onOpenRow` only adds the pointer's shortcut to it. */
export function Table<T>({
  columns,
  rows,
  loading,
  empty,
  rowKey,
  label,
  onOpenRow,
  controlColumns,
}: Props<T>) {
  const align = (c: Column<T>) =>
    c.align === "right" ? "text-right" : "text-left";
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full text-sm">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} scope="col" className={`${TH} ${align(c)}`}>
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody aria-busy={loading || undefined}>
          {loading
            ? Array.from({ length: SKELETON_ROWS }, (_, i) => (
                <tr key={`skeleton-${i}`} className={TR}>
                  {columns.map((c) => (
                    <td key={c.key} className={TD}>
                      <Skeleton />
                    </td>
                  ))}
                </tr>
              ))
            : rows.map((row, i) => (
                <Row
                  key={rowKey ? rowKey(row) : i}
                  onOpen={onOpenRow && (() => onOpenRow(row))}
                >
                  {columns.map((c) => {
                    const control = controlColumns?.includes(c.key);
                    return (
                      <td
                        key={c.key}
                        data-row-control={control || undefined}
                        className={`${TD} ${align(c)}${onOpenRow && control ? " cursor-default" : ""}`}
                      >
                        {c.render(row)}
                      </td>
                    );
                  })}
                </Row>
              ))}
          {!loading && rows.length === 0 && empty && (
            <tr className={TR}>
              <td
                colSpan={columns.length}
                className="px-3 py-8 text-center text-text-muted"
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

function Row({
  onOpen,
  children,
}: {
  onOpen?: () => void;
  children: ReactNode;
}) {
  const open = useRowOpen(() => onOpen?.());
  return (
    <tr
      {...(onOpen ? open : {})}
      className={`${TR} hover:bg-surface-subtle/60${onOpen ? " cursor-pointer" : ""}`}
    >
      {children}
    </tr>
  );
}
