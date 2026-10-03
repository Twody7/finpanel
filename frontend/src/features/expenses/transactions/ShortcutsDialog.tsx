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
            <tr key={keys} className="border-t border-border first:border-t-0">
              <td className="whitespace-nowrap py-2.5 pr-6 align-top">
                {/* "Space · ⇧↑↓ · ⌘A" names three keys: one cap each. */}
                <span className="flex flex-wrap items-center gap-1">
                  {keys.split(" · ").map((k) => (
                    <kbd key={k} className="kbd">
                      {k}
                    </kbd>
                  ))}
                </span>
              </td>
              <td className="py-2.5 text-text">{what}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}
