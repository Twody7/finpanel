import { useTranslation } from "react-i18next";
import { errorMessage } from "@/shared/api/errorMessage";
import { useToast } from "@/shared/ui/Toast";
import {
  useLinkBill,
  useUnlinkBill,
  type BillLinkIn,
  type BillLinkOut,
  type PlannedBill,
} from "./api";

/**
 * Linking a recurring bill to its payment, from the Monthly plan or from Expenses: `save`
 * posts the link, and `announce` (called once the dialogs have closed, so the toast lands on
 * the page) says "Linked to …" with an Undo that sends the server's snapshot back. A link too
 * big to snapshot (`undo: null`) gets no Undo. Both mutations refetch the rules, the plans and
 * the entries, so nothing here patches rows by hand: the chosen entry may be missing from
 * `applied_ids`, since the server writes it on its own.
 */
export function useLinkBillSave() {
  const { t } = useTranslation();
  const toast = useToast();
  const link = useLinkBill();
  const unlink = useUnlinkBill();

  const save = (bill: PlannedBill, body: BillLinkIn) =>
    link.mutateAsync({ id: bill.id, body });

  function announce(
    bill: PlannedBill,
    transactionId: string,
    out: BillLinkOut,
  ) {
    const others = out.saved.applied_ids.filter(
      (id) => id !== transactionId,
    ).length;
    const undo = out.undo;
    toast.push({
      kind: "success",
      message:
        others > 0
          ? t("expenses.remember.linkedApplied", {
              bill: bill.label,
              count: others,
            })
          : t("expenses.remember.linked", { bill: bill.label }),
      // Two quick links never collapse into one toast, so each keeps its own Undo.
      dedupeKey: bill.id,
      ...(undo && {
        action: {
          label: t("common.undo"),
          onClick: () => {
            unlink
              .mutateAsync(undo)
              .catch((e: unknown) =>
                toast.push({ kind: "error", message: errorMessage(e, t) }),
              );
          },
        },
      }),
    });
  }

  return { save, announce, saving: link.isPending };
}
