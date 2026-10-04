import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FileSpreadsheet, Undo2 } from "lucide-react";
import { useLocale } from "@/features/household/useLocale";
import { useHousehold } from "@/features/household/useHousehold";
import { displayLocale, formatMoney } from "@/shared/format";
import { errorMessage } from "@/shared/api/errorMessage";
import { useToast } from "@/shared/ui/Toast";
import { Button } from "@/shared/ui/Button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { EmptyState } from "@/shared/ui/EmptyState";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Table } from "@/shared/ui/Table";
import { useImports, type ImportOut } from "../api";
import { useImportMutations } from "./useImportMutations";

export function ImportsList() {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const currency = useHousehold().data?.base_currency ?? "EUR";
  const imports = useImports();
  const { undo } = useImportMutations();
  const toast = useToast();
  const [target, setTarget] = useState<ImportOut | null>(null);

  const shortMonth = (m: number) =>
    new Intl.DateTimeFormat(vocab, { month: "short", timeZone: "UTC" }).format(
      new Date(Date.UTC(2000, m - 1, 1)),
    );

  return (
    <>
      {!imports.isPending && (imports.data ?? []).length === 0 ? (
        <EmptyState
          variant="inline"
          titleAs="h3"
          icon={<FileSpreadsheet />}
          title={t("expenses.import.none")}
          body={t("expenses.import.noneBody")}
        />
      ) : (
        // Cells carry 12px of their own; this inset brings the first column under the title.
        <div className="px-1 sm:px-2">
          <Table
            loading={imports.isPending}
            rows={imports.data ?? []}
            rowKey={(r) => r.id}
            columns={[
              {
                key: "file",
                header: t("expenses.import.fileCol"),
                render: (r) => (
                  <span className="font-medium text-text">{r.file_name}</span>
                ),
              },
              {
                key: "date",
                header: t("expenses.import.date"),
                render: (r) => (
                  <span className="whitespace-nowrap text-xs text-text-muted">
                    {new Intl.DateTimeFormat(locale, {
                      dateStyle: "short",
                    }).format(new Date(r.created_at))}
                  </span>
                ),
              },
              {
                key: "months",
                header: t("expenses.import.monthsCol"),
                render: (r) => (
                  <span className="text-text-muted">
                    {r.months.map(shortMonth).join(", ")}
                  </span>
                ),
              },
              {
                key: "net",
                header: t("expenses.import.net"),
                align: "right",
                render: (r) => (
                  <span className="whitespace-nowrap font-medium tabular-nums">
                    {/* An import's whole net: a total, so "Hide amounts" blurs it. */}
                    <Sensitive>
                      {formatMoney(r.net, currency, locale)}
                    </Sensitive>
                  </span>
                ),
              },
              {
                key: "undo",
                header: "",
                align: "right",
                render: (r) => (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Undo2 aria-hidden="true" className="h-4 w-4" />}
                    aria-label={t("expenses.import.undo", {
                      file: r.file_name,
                    })}
                    onClick={() => setTarget(r)}
                  >
                    {t("expenses.import.undoShort")}
                  </Button>
                ),
              },
            ]}
          />
        </div>
      )}
      <ConfirmDialog
        open={target !== null}
        title={t("expenses.import.undoTitle")}
        body={t("expenses.import.undoBody")}
        confirmLabel={t("expenses.import.undoConfirm")}
        loading={undo.isPending}
        onCancel={() => setTarget(null)}
        onConfirm={() =>
          target &&
          undo.mutate(target.id, {
            onError: (e) =>
              toast.push({ kind: "error", message: errorMessage(e, t) }),
            onSettled: () => setTarget(null),
          })
        }
      />
    </>
  );
}
