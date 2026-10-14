import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { ManualEntryDialog } from "./ManualEntryDialog";
import { useShownAccounts } from "./useManualEntries";

/**
 * Opens the add-a-transaction dialog. Absent until an account is shown in Expenses: an entry
 * anywhere else would leave the list the moment it was added.
 */
export function AddEntryButton({ month }: { month: string }) {
  const { t } = useTranslation();
  const accounts = useShownAccounts();
  const [open, setOpen] = useState(false);
  if (!accounts?.length) return null;
  const label = t("expenses.manual.add");
  return (
    <>
      {/* A 40px square on a phone, beside the month switcher; the label shows from 640px.
          max-sm, so the square's padding wins over the Button's own px-4. */}
      <Button
        variant="secondary"
        icon={<Plus aria-hidden="true" className="h-4 w-4 shrink-0" />}
        title={label}
        onClick={() => setOpen(true)}
        className="max-sm:w-10 max-sm:px-0"
      >
        <span className="sr-only sm:not-sr-only">{label}</span>
      </Button>
      {open && (
        <ManualEntryDialog month={month} onClose={() => setOpen(false)} />
      )}
    </>
  );
}
