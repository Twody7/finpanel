import { useTranslation } from "react-i18next";
import { Dialog } from "@/shared/ui/Dialog";

type Props = { open: boolean; onClose: () => void };

export function ShortcutsDialog({ open, onClose }: Props) {
  const { t } = useTranslation();
  const rows = t("expenses.keys.rows", { returnObjects: true }) as [
    string,
    string,
  ][];
  return (
    <Dialog open={open} onClose={onClose} title={t("expenses.keys.title")}>
      <table className="w-full text-sm">
        <tbody>
          {rows.map(([keys, what]) => (
            <tr key={keys} className="border-t border-text-muted/10">
              <td className="whitespace-nowrap py-2 pr-4 align-top">
                <kbd className="rounded bg-surface-muted px-1.5 py-0.5 font-mono text-xs">
                  {keys}
                </kbd>
              </td>
              <td className="py-2">{what}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}
