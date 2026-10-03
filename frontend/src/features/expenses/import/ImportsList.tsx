import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { useHousehold } from "@/features/household/useHousehold";
import { displayLocale, formatMoney } from "@/shared/format";
import { errorMessage } from "@/shared/api/errorMessage";
import { useToast } from "@/shared/ui/Toast";
import { Button } from "@/shared/ui/Button";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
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
      <Table
        loading={imports.isPending}
        rows={imports.data ?? []}
        rowKey={(r) => r.id}
        empty={
          <p className="text-sm text-text-muted">{t("expenses.import.none")}</p>
        }
        columns={[
          {
            key: "file",
            header: t("expenses.import.fileCol"),
            render: (r) => r.file_name,
          },
          {
            key: "date",
            header: t("expenses.import.date"),
            render: (r) =>
              new Intl.DateTimeFormat(locale, { dateStyle: "short" }).format(
                new Date(r.created_at),
              ),
          },
          {
            key: "months",
            header: t("expenses.import.monthsCol"),
            render: (r) => r.months.map(shortMonth).join(", "),
          },
          {
            key: "net",
            header: t("expenses.import.net"),
            render: (r) => formatMoney(r.net, currency, locale),
          },
          {
            key: "undo",
            header: "",
            render: (r) => (
              <Button
                variant="secondary"
                aria-label={t("expenses.import.undo", { file: r.file_name })}
                onClick={() => setTarget(r)}
              >
                {t("expenses.import.undoShort")}
              </Button>
            ),
          },
        ]}
      />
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
