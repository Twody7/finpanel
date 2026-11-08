import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { UserPlus } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { Skeleton } from "@/shared/ui/Skeleton";
import { errorMessage } from "@/shared/api/errorMessage";
import { formatDate, formatRelative } from "@/shared/format";
import { useLocale } from "./useLocale";
import { usePeople, type Person } from "./usePeople";
import {
  PersonDialog,
  type PersonAction,
  type PersonDialogEnd,
} from "./PersonDialog";

const SHORT_DATE: Intl.DateTimeFormatOptions = {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
};

/** You first, then everyone else A–Z (whatever case they typed their name in). */
function ordered(people: Person[]): Person[] {
  return [
    ...people.filter((p) => p.you),
    ...people
      .filter((p) => !p.you)
      .sort((a, b) =>
        a.username.localeCompare(b.username, undefined, {
          sensitivity: "base",
        }),
      ),
  ];
}

/**
 * Who can sign in to the household, with Add person, and Reset sign-in and Remove for everyone
 * but you (your own sign-in is on the Security tab). Inside the Household card on Admin →
 * General, and the wizard's People step.
 */
export function People({ hint = true }: { hint?: boolean }) {
  const { t } = useTranslation();
  const people = usePeople();
  const headingId = useId();
  const [action, setAction] = useState<PersonAction | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  // Each row's buttons by `${kind}:${id}`, so a cancelled dialog gives focus back to its opener.
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const [focusTo, setFocusTo] = useState<{ key: string }>();

  useEffect(() => {
    if (!focusTo) return;
    (focusTo.key === "add"
      ? addRef.current
      : buttons.current.get(focusTo.key)
    )?.focus();
    setFocusTo(undefined);
  }, [focusTo]);

  const rows = useMemo(() => ordered(people.data ?? []), [people.data]);

  function close(end: PersonDialogEnd) {
    const opened = action;
    setAction(null);
    // A removed person's row is gone, and a new one goes back to the button that added it.
    setFocusTo({
      key:
        !opened || opened.kind === "add" || end === "removed"
          ? "add"
          : `${opened.kind}:${opened.person.id}`,
    });
  }

  const buttonRef = (key: string) => (el: HTMLButtonElement | null) => {
    if (el) buttons.current.set(key, el);
    else buttons.current.delete(key);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h3 id={headingId} className="text-sm font-semibold text-text">
            {t("people.title")}
          </h3>
          <Button
            ref={addRef}
            variant="secondary"
            size="sm"
            icon={<UserPlus aria-hidden="true" className="h-4 w-4" />}
            onClick={() => setAction({ kind: "add" })}
          >
            {t("people.add")}
          </Button>
        </div>
        {hint && <p className="text-xs text-text-muted">{t("people.hint")}</p>}
      </div>
      {people.isPending ? (
        <div role="status" aria-busy="true" className="flex flex-col gap-2">
          <span className="sr-only">{t("common.loading")}</span>
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : people.isError ? (
        <Alert
          tone="danger"
          role="alert"
          action={
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void people.refetch()}
            >
              {t("common.retry")}
            </Button>
          }
        >
          {errorMessage(people.error, t)}
        </Alert>
      ) : (
        <ul
          aria-labelledby={headingId}
          className="flex flex-col divide-y divide-border"
        >
          {rows.map((p) => (
            <PersonRow
              key={p.id}
              person={p}
              resetRef={buttonRef(`reset:${p.id}`)}
              removeRef={buttonRef(`remove:${p.id}`)}
              onReset={() => setAction({ kind: "reset", person: p })}
              onRemove={() => setAction({ kind: "remove", person: p })}
            />
          ))}
        </ul>
      )}
      {action && <PersonDialog action={action} onClose={close} />}
    </div>
  );
}

function PersonRow({
  person: p,
  resetRef,
  removeRef,
  onReset,
  onRemove,
}: {
  person: Person;
  resetRef: (el: HTMLButtonElement | null) => void;
  removeRef: (el: HTMLButtonElement | null) => void;
  onReset: () => void;
  onRemove: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const pending = p.setup_until !== null && !p.expired;

  const badge = p.you ? (
    <Badge tone="info">{t("people.you")}</Badge>
  ) : p.expired ? (
    <Badge tone="danger">{t("people.expired")}</Badge>
  ) : pending ? (
    <Badge tone="warning">{t("people.pending")}</Badge>
  ) : null;

  const meta = p.expired ? (
    t("people.needsNew")
  ) : pending ? (
    t("people.until", {
      date: formatDate(p.setup_until!, locale, SHORT_DATE),
    })
  ) : p.last_login_at ? (
    <Trans
      i18nKey="people.lastSignIn"
      values={{ when: formatRelative(p.last_login_at, i18n.language) }}
      components={{
        time: (
          <time
            dateTime={p.last_login_at}
            title={formatDate(p.last_login_at, locale)}
          />
        ),
      }}
    />
  ) : null;

  return (
    // Its own width decides: beside the household fields at 2xl, or full width on a phone,
    // the actions wrap under the name below 30rem.
    <li className="py-3 [container-type:inline-size]">
      <div className="flex flex-col gap-2 [@container(min-width:30rem)]:flex-row [@container(min-width:30rem)]:items-center [@container(min-width:30rem)]:justify-between [@container(min-width:30rem)]:gap-4">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="break-all text-sm font-medium text-text">
              {p.username}
            </span>
            {badge}
          </div>
          {meta && <p className="text-xs text-text-muted">{meta}</p>}
        </div>
        {!p.you && (
          <div className="flex shrink-0 justify-end gap-2">
            <Button
              ref={resetRef}
              variant="secondary"
              size="sm"
              aria-label={t("people.resetNamed", { username: p.username })}
              onClick={onReset}
            >
              {t("people.reset")}
            </Button>
            <Button
              ref={removeRef}
              variant="danger"
              size="sm"
              aria-label={t("people.removeNamed", { username: p.username })}
              onClick={onRemove}
            >
              {t("people.remove")}
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}
