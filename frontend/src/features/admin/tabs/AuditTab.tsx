import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Table } from "@/shared/ui/Table";
import { Input } from "@/shared/ui/Input";
import { Button } from "@/shared/ui/Button";
import { formatDate } from "@/shared/format";
import { useAudit } from "@/features/audit/useAudit";
import type { AuditEntry } from "@/features/audit/useAudit";
import { useSession } from "@/features/auth/useSession";
import { useLocale } from "@/features/household/useLocale";

const LIMIT = 50;
const DEBOUNCE_MS = 300;

export function AuditTab() {
  const { t } = useTranslation();
  const locale = useLocale();
  const session = useSession();
  const [action, setAction] = useState("");
  // Typing "login.success" used to fire nine requests; only the pause between keystrokes
  // reaches the query.
  const [debouncedAction, setDebouncedAction] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [offset, setOffset] = useState(0);

  useEffect(() => {
    const id = setTimeout(() => setDebouncedAction(action), DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [action]);

  const audit = useAudit({
    action: debouncedAction || undefined,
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
  const filtered = !!(action || from || to);

  function updateFilter(setter: (v: string) => void, value: string) {
    setter(value);
    setOffset(0);
  }

  function clearFilters() {
    setAction("");
    setFrom("");
    setTo("");
    setOffset(0);
  }

  /** The audit log stores actor ids; on a single-account instance that id is almost always you. */
  function actorLabel(a: AuditEntry) {
    if (!a.actor_user_id) return t("audit.system");
    const user = session.data?.user;
    return user && user.id === a.actor_user_id
      ? user.username
      : a.actor_user_id;
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <Input
          label={t("audit.action")}
          hint={t("audit.actionHint")}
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
        {filtered && (
          <Button variant="ghost" onClick={clearFilters}>
            {t("audit.clearFilters")}
          </Button>
        )}
      </div>
      <Table<AuditEntry>
        columns={[
          {
            key: "time",
            header: t("audit.time"),
            render: (a) => formatDate(a.created_at, locale),
          },
          { key: "action", header: t("audit.action"), render: (a) => a.action },
          {
            key: "actor",
            header: t("audit.actor"),
            render: (a) => actorLabel(a),
          },
          {
            key: "target",
            header: t("audit.target"),
            // The id is a UUID: useful to copy, useless to read, so it lives in the tooltip.
            render: (a) => (
              <span title={a.target_id ?? undefined}>{a.target_type}</span>
            ),
          },
          {
            key: "ip",
            header: t("audit.ip"),
            render: (a) => a.ip ?? t("common.notAvailable"),
          },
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
