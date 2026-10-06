import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Pencil, Plus, Trash2 } from "lucide-react";
import {
  useCategories,
  type Category,
} from "@/features/categories/useCategories";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { IconButton } from "@/shared/ui/IconButton";
import { useToast } from "@/shared/ui/Toast";
import { useAddOneOff, useDeleteOneOff, type OneOff, type Plan } from "./api";
import { useMoney } from "./money";
import { OneOffDialog } from "./OneOffDialog";

function OneOffRow({
  oneOff,
  month,
  currency,
  categoryName,
  readOnly,
  onEdit,
  onRemoved,
}: {
  oneOff: OneOff;
  month: string;
  currency: string;
  categoryName: string | undefined;
  readOnly: boolean;
  onEdit: () => void;
  onRemoved: (removed: OneOff) => void;
}) {
  const { t } = useTranslation();
  const { money } = useMoney(currency);
  const del = useDeleteOneOff(month);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setError(null);
    try {
      await del.mutateAsync(oneOff.id);
      onRemoved(oneOff);
    } catch (e) {
      setError(errorMessage(e, t));
    }
  };

  return (
    <li className="flex flex-col gap-2 py-2">
      <div className="flex min-h-10 items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-medium text-text">
            {oneOff.label}
          </span>
          {categoryName && (
            <span className="text-xs text-text-muted">{categoryName}</span>
          )}
        </div>
        <span className="text-sm tabular-nums text-text">
          {money(oneOff.amount)}
        </span>
        {!readOnly && (
          <span className="flex items-center">
            <IconButton
              size="sm"
              label={t("plan.oneOffs.edit", { label: oneOff.label })}
              onClick={onEdit}
              icon={<Pencil aria-hidden="true" className="h-4 w-4" />}
            />
            <IconButton
              size="sm"
              label={t("plan.oneOffs.remove", { label: oneOff.label })}
              disabled={del.isPending}
              onClick={() => void remove()}
              icon={<Trash2 aria-hidden="true" className="h-4 w-4" />}
            />
          </span>
        )}
      </div>
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
    </li>
  );
}

/** "One-off amounts": extra costs for this month, added by hand (UX spec §4). */
export function OneOffs({
  plan,
  month,
  readOnly,
}: {
  plan: Plan;
  month: string;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const categories = useCategories(true).data ?? [];
  const add = useAddOneOff(month);
  const [dialog, setDialog] = useState<
    { kind: "add" } | { kind: "edit"; oneOff: OneOff } | null
  >(null);
  const name = (id: string | null) =>
    id ? categories.find((c: Category) => c.id === id)?.name : undefined;

  const removed = (oneOff: OneOff) =>
    toast.push({
      kind: "info",
      message: t("plan.oneOffs.removed", { label: oneOff.label }),
      action: {
        label: t("common.undo"),
        onClick: () =>
          void add
            .mutateAsync({
              label: oneOff.label,
              amount: oneOff.amount,
              category_id: oneOff.category_id,
            })
            .catch((e: unknown) =>
              toast.push({ kind: "error", message: errorMessage(e, t) }),
            ),
      },
    });

  const editing = dialog?.kind === "edit" ? dialog.oneOff : undefined;
  const choices = categories.filter(
    (c) =>
      c.kind === "expense" &&
      (!c.archived_at || c.id === (editing?.category_id ?? null)),
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-text">
          {t("plan.oneOffs.title")}
        </h3>
        {!readOnly && (
          <Button
            variant="secondary"
            size="sm"
            icon={<Plus aria-hidden="true" className="h-4 w-4" />}
            onClick={() => setDialog({ kind: "add" })}
          >
            {t("plan.oneOffs.add")}
          </Button>
        )}
      </div>
      {plan.one_offs.length === 0 ? (
        <p className="text-sm text-text-muted">{t("plan.oneOffs.empty")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {plan.one_offs.map((o) => (
            <OneOffRow
              key={o.id}
              oneOff={o}
              month={month}
              currency={plan.currency}
              categoryName={name(o.category_id)}
              readOnly={readOnly}
              onEdit={() => setDialog({ kind: "edit", oneOff: o })}
              onRemoved={removed}
            />
          ))}
        </ul>
      )}
      {dialog && (
        <OneOffDialog
          month={month}
          oneOff={editing}
          categories={choices}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
