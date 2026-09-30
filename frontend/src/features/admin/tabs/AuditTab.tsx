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
    // A grid of cards, not a stack, per the panel's governing rule - the filter row and the
    // table+pager both span both columns (there is nothing here to usefully two-column: the
    // filters already sit on one row at every size >= sm, and the report is explicit that
    // the table stays one column).
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
      <div className="rounded-lg bg-surface-muted p-4 xl:col-span-2">
        {/* items-start, not items-end: Action has a hint line beneath it that From/To don't,
            so items-end put the three controls at three different heights. With items-start
            every field is label-then-control, so the controls line up and the hint just hangs
            below Action without disturbing the row. */}
        <div className="flex flex-wrap items-start gap-3">
          <div className="w-full max-w-sm">
            <Input
              label={t("audit.action")}
              hint={t("audit.actionHint")}
              value={action}
              onChange={(e) => updateFilter(setAction, e.target.value)}
            />
          </div>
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
          {/* mt-6 = label line-height (text-sm, 1.25rem) + the Input wrapper's gap-1
              (0.25rem), so the button's own top edge lands level with From/To's control,
              not their label. */}
          <Button
            variant="ghost"
            className="mt-6"
            disabled={!filtered}
            onClick={clearFilters}
          >
            {t("audit.clearFilters")}
          </Button>
        </div>
      </div>
      <div className="rounded-lg bg-surface-muted p-4 xl:col-span-2">
        <Table<AuditEntry>
          columns={[
            {
              key: "time",
              header: t("audit.time"),
              render: (a) => formatDate(a.created_at, locale),
            },
            {
              key: "action",
              header: t("audit.action"),
              render: (a) => a.action,
            },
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
        <div className="mt-3 flex items-center justify-between text-sm text-text-muted">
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
    </div>
  );
}
