import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Table } from "@/shared/ui/Table";
import { Input } from "@/shared/ui/Input";
import { Button } from "@/shared/ui/Button";
import { useAudit } from "@/features/audit/useAudit";
import type { AuditEntry } from "@/features/audit/useAudit";

const LIMIT = 50;

export function AuditTab() {
  const { t } = useTranslation();
  const [action, setAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [offset, setOffset] = useState(0);

  const audit = useAudit({
    action: action || undefined,
    // `datetime-local` inputs give a naive local wall-clock string (no timezone); convert to
    // a timezone-aware ISO instant before it's sent, while keeping the raw value in state so
    // the controlled input round-trips correctly.
    from: from ? new Date(from).toISOString() : undefined,
    to: to ? new Date(to).toISOString() : undefined,
    limit: LIMIT,
    offset,
  });

  const items = audit.data?.items ?? [];
  const total = audit.data?.total ?? 0;

  function updateFilter(setter: (v: string) => void, value: string) {
    setter(value);
    setOffset(0);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <Input
          label={t("audit.action")}
          value={action}
          onChange={(e) => updateFilter(setAction, e.target.value)}
        />
        <Input
          label={t("audit.from")}
          type="datetime-local"
          value={from}
          onChange={(e) => updateFilter(setFrom, e.target.value)}
        />
        <Input
          label={t("audit.to")}
          type="datetime-local"
          value={to}
          onChange={(e) => updateFilter(setTo, e.target.value)}
        />
      </div>
      <Table<AuditEntry>
        columns={[
          {
            key: "time",
            header: t("audit.time"),
            render: (a) => new Date(a.created_at).toLocaleString(),
          },
          { key: "action", header: t("audit.action"), render: (a) => a.action },
          {
            key: "actor",
            header: t("audit.actor"),
            render: (a) => a.actor_user_id ?? t("audit.system"),
          },
          {
            key: "target",
            header: t("audit.target"),
            render: (a) =>
              a.target_id ? `${a.target_type} · ${a.target_id}` : a.target_type,
          },
          { key: "ip", header: t("audit.ip"), render: (a) => a.ip ?? "—" },
        ]}
        rows={items}
        loading={audit.isPending}
        empty={t("audit.empty")}
      />
      <div className="flex items-center justify-between text-sm text-text-muted">
        <span>
          {t("audit.pageInfo", {
            from: total === 0 ? 0 : offset + 1,
            to: Math.min(offset + LIMIT, total),
            total,
          })}
        </span>
        <div className="flex gap-2">
          <Button
            variant="ghost"
            disabled={offset === 0}
            onClick={() => setOffset((o) => Math.max(0, o - LIMIT))}
          >
            {t("audit.prev")}
          </Button>
          <Button
            variant="ghost"
            disabled={offset + LIMIT >= total}
            onClick={() => setOffset((o) => o + LIMIT)}
          >
            {t("audit.next")}
          </Button>
        </div>
      </div>
    </div>
  );
}
