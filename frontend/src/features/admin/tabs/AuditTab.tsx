import { useEffect, useId, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Table } from "@/shared/ui/Table";
import { Input } from "@/shared/ui/Input";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader, CardRow } from "@/shared/ui/Card";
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
  const headingId = useId();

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

  /** You, the person's username, or theirs marked removed; System when nobody acted. */
  function actorLabel(a: AuditEntry): ReactNode {
    if (!a.actor_user_id) return t("audit.system");
    if (session.data?.user.id === a.actor_user_id) return t("audit.you");
    if (a.actor_removed)
      // No username kept (the host's reset-account removed everyone): still not "System".
      return a.actor_username ? (
        <Trans
          i18nKey="audit.removed"
          values={{ username: a.actor_username }}
          components={{ muted: <span className="text-text-muted" /> }}
        />
      ) : (
        t("audit.removedPerson")
      );
    return a.actor_username ?? a.actor_user_id;
  }

  /** A person event names the person (kept in its metadata); anything else its type. */
  function targetLabel(a: AuditEntry): string {
    const username = a.metadata.username;
    return a.target_type === "user" && typeof username === "string"
      ? username
      : a.target_type;
  }

  return (
    // A grid of cards, not a stack, per the panel's governing rule - the filter row and the
    // table+pager both span both columns (there is nothing here to usefully two-column: the
    // filters already sit on one row at every size >= sm, and the table stays one column).
    <CardRow>
      {/* A search landmark: the filters apply as they change, so submitting does nothing. */}
      <form
        role="search"
        aria-label={t("audit.filters")}
        onSubmit={(e) => e.preventDefault()}
        className={`${CARD} ${CARD_PADDING} xl:col-span-2`}
      >
        {/* items-start, not items-end: Action has a hint line beneath it that From/To don't,
            so items-end put the three controls at three different heights. With items-start
            every field is label-then-control, so the controls line up and the hint just hangs
            below Action without disturbing the row. */}
        <div className="flex flex-wrap items-start gap-4">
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
          {/* 1.625rem = the label's line (text-sm, 1.25rem) + the field's gap-1.5 (0.375rem),
              so the button's top edge lands level with From/To's control, not their label. */}
          <Button
            variant="secondary"
            className="sm:mt-[1.625rem]"
            disabled={!filtered}
            onClick={clearFilters}
          >
            {t("audit.clearFilters")}
          </Button>
        </div>
      </form>
      <section
        aria-labelledby={headingId}
        className={`${CARD} ${CARD_PADDING} flex flex-col gap-4 xl:col-span-2`}
      >
        <SectionHeader titleId={headingId} title={t("audit.title")} />
        {/* Pulled out to the card's padding so the first column lines up with the title. */}
        <div className="-mx-3">
          <Table<AuditEntry>
            label={t("audit.title")}
            rowKey={(a) => a.id}
            columns={[
              {
                key: "time",
                header: t("audit.time"),
                render: (a) => (
                  <span className="whitespace-nowrap text-xs text-text-muted tabular-nums">
                    {formatDate(a.created_at, locale)}
                  </span>
                ),
              },
              {
                key: "action",
                header: t("audit.action"),
                // A dotted identifier, as typed into the filter above.
                render: (a) => (
                  <span className="font-mono text-xs text-text">
                    {a.action}
                  </span>
                ),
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
                  <span
                    className="text-text-muted"
                    title={a.target_id ?? undefined}
                  >
                    {targetLabel(a)}
                  </span>
                ),
              },
              {
                key: "ip",
                header: t("audit.ip"),
                render: (a) => (
                  <span className="whitespace-nowrap text-text-muted tabular-nums">
                    {a.ip ?? t("common.notAvailable")}
                  </span>
                ),
              },
            ]}
            rows={items}
            loading={audit.isPending}
            empty={t("audit.empty")}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-sm text-text-muted">
          <span className="tabular-nums">
            {t("audit.pageInfo", {
              from: total === 0 ? 0 : offset + 1,
              to: Math.min(offset + LIMIT, total),
              total,
            })}
          </span>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="sm"
              icon={<ChevronLeft aria-hidden="true" className="h-4 w-4" />}
              disabled={offset === 0}
              onClick={() => setOffset((o) => Math.max(0, o - LIMIT))}
            >
              {t("audit.prev")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={offset + LIMIT >= total}
              onClick={() => setOffset((o) => o + LIMIT)}
            >
              {t("audit.next")}
              <ChevronRight aria-hidden="true" className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </section>
    </CardRow>
  );
}
