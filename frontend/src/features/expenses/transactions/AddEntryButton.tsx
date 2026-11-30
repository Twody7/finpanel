import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import type { Txn } from "../api";
import { ManualEntryDialog } from "./ManualEntryDialog";
import { useShownAccounts } from "./useManualEntries";

/**
 * Opens the add-a-transaction dialog, from the transactions table's header (or the empty
 * state that stands in for it). Absent until an account is shown in Expenses: an entry
 * anywhere else would leave the list the moment it was added.
 */
export function AddEntryButton({
  month,
  touch = false,
  className,
  onAdded,
  onOpen,
  available,
}: {
  month: string;
  /** The phone and tablet list: a 44px target, and a square holding only the + below 640px. */
  touch?: boolean;
  className?: string;
  /** The entry the dialog just added. */
  onAdded?: (entry: Txn) => void;
  /** Open a dialog the caller holds instead of the button's own, when the button may move. */
  onOpen?: () => void;
  /**
   * Whether there is an account to add to, when the caller knows better than Expenses'
   * shown accounts (a tracker's page adds to its own accounts too).
   */
  available?: boolean;
}) {
  const { t } = useTranslation();
  const accounts = useShownAccounts();
  const [open, setOpen] = useState(false);
  if (!(available ?? !!accounts?.length)) return null;
  const label = t("expenses.manual.add");
  return (
    <>
      {/* max-sm, so the square's padding wins over the Button's own px-4. */}
      <Button
        variant="secondary"
        icon={<Plus aria-hidden="true" className="h-4 w-4 shrink-0" />}
        title={label}
        onClick={() => (onOpen ? onOpen() : setOpen(true))}
        className={[touch && "min-h-11 max-sm:w-11 max-sm:px-0", className]
          .filter(Boolean)
          .join(" ")}
      >
        <span className={touch ? "sr-only sm:not-sr-only" : undefined}>
          {label}
        </span>
      </Button>
      {open && (
        <ManualEntryDialog
          month={month}
          onAdded={onAdded}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
