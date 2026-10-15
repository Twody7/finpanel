import { useRef, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { CheckCircle2 } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { useCategories } from "@/features/categories/useCategories";
import { monthName } from "@/features/expenses/month";
import { errorMessage } from "@/shared/api/errorMessage";
import { netTone } from "@/shared/tone";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import { Dialog } from "@/shared/ui/Dialog";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Stat } from "@/shared/ui/Stat";
import { useToast } from "@/shared/ui/Toast";
import { useCloseMonth, useRecloseMonth, type Plan } from "./api";
import { CHECKLIST_TITLE_ID, CLOSE_TITLE_ID, focusHeading } from "./ids";
import { useMoney } from "./money";
import { WhereItWent } from "./WhereItWent";

const LINK = "font-medium text-primary underline underline-offset-2";

/**
 * Card 5: keep a past month's figures, and update them when they drift (UX spec §7). Once
 * closed it is the "at closing" card: the kept figures and where the money went.
 */
export function CloseCard({
  plan,
  month,
  locale,
  confirmed,
}: {
  plan: Plan;
  month: string;
  locale: string;
  /** A plan was confirmed for this month (else the card says none was). */
  confirmed: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { money, text } = useMoney(plan.currency);
  const categories = useCategories(true).data ?? [];
  const close = useCloseMonth(month);
  // The API keeps its /reclose name; people see "Update figures".
  const update = useRecloseMonth(month);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = monthName(month, locale);
  const c = plan.close;
  const closed = plan.status === "closed";

  const run = async (
    mutate: () => Promise<unknown>,
    message: string,
  ): Promise<boolean> => {
    setError(null);
    try {
      await mutate();
      toast.push({ kind: "success", message });
      // The card swaps what is below its heading: keep the reader at the top of it.
      focusHeading(CLOSE_TITLE_ID);
      return true;
    } catch (e) {
      setError(errorMessage(e, t));
      return false;
    }
  };

  const onClose = async () => {
    const ok = await run(
      () => close.mutateAsync(),
      t("plan.close.closed", { month: name }),
    );
    if (ok) setAsking(false);
  };

  const onUpdate = () =>
    void run(
      () => update.mutateAsync(),
      t("plan.close.updated", { month: name }),
    );

  if (closed) {
    const changeName = (id: string) =>
      categories.find((x) => x.id === id)?.name ??
      t("plan.close.deletedCategory");
    const date = c.closed_at
      ? new Intl.DateTimeFormat(locale, {
          day: "numeric",
          month: "short",
          year: "numeric",
        }).format(new Date(c.closed_at))
      : "";
    const changed = c.changed && c.changes.length > 0 && (
      <Alert
        tone="warning"
        title={t("plan.close.changedTitle")}
        action={
          <Button
            size="sm"
            variant="secondary"
            loading={update.isPending}
            onClick={onUpdate}
          >
            {t("plan.close.update")}
          </Button>
        }
      >
        <p>{t("plan.close.changedBody", { month: name })}</p>
        <ul className="mt-1 flex flex-col gap-1">
          {c.changes.map((x) => (
            <li
              key={x.category_id}
              className="flex flex-wrap items-baseline gap-x-2"
            >
              <span>{changeName(x.category_id)}</span>
              <span className="font-medium tabular-nums">
                {money(x.delta, { signDisplay: "exceptZero" })}
              </span>
              <span className="text-xs text-text-muted">
                <Trans
                  i18nKey="plan.close.wasNow"
                  values={{ before: text(x.before), after: text(x.after) }}
                  components={{
                    before: <Sensitive>{null}</Sensitive>,
                    after: <Sensitive>{null}</Sensitive>,
                  }}
                />
              </span>
            </li>
          ))}
        </ul>
      </Alert>
    );
    // A closed month opens with how it ended: the kept figures beside where the money went
    // (feedback spec §1.1).
    return (
      <section
        id="close"
        aria-labelledby={CLOSE_TITLE_ID}
        className={`${CARD} ${CARD_PADDING} flex flex-col gap-5 [container-type:inline-size]`}
      >
        <SectionHeader
          titleId={CLOSE_TITLE_ID}
          headingTabIndex={-1}
          title={t("plan.close.closedTitle", { month: name })}
          description={t("plan.close.asOf", { date })}
        />
        <div className="grid flex-1 grid-cols-1 gap-5 [@container(min-width:56rem)]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] [@container(min-width:56rem)]:gap-8">
          <div className="flex min-w-0 flex-col gap-4">
            {/* Two columns on a phone (Net on its own line): figures wrap as a whole, never
                inside a number. */}
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Stat
                fit
                label={t("plan.close.spent")}
                value={c.spent != null && money(c.spent)}
              />
              <Stat
                fit
                label={t("plan.close.income")}
                value={c.income != null && money(c.income)}
              />
              <Stat
                fit
                label={t("plan.close.net")}
                value={
                  c.net != null && (
                    <span className={netTone(c.net)}>
                      {money(c.net, { signDisplay: "exceptZero" })}
                    </span>
                  )
                }
              />
            </dl>
            <AppLink
              to="/expenses/overview"
              search={{ month }}
              className="link text-sm w-fit"
            >
              {t("plan.close.seeInExpenses", { month: name })}
            </AppLink>
          </div>
          <div className="min-w-0 border-t border-border pt-5 [@container(min-width:56rem)]:border-l [@container(min-width:56rem)]:border-t-0 [@container(min-width:56rem)]:pl-8 [@container(min-width:56rem)]:pt-0">
            <WhereItWent plan={plan} month={month} confirmed={confirmed} />
          </div>
        </div>
        {changed}
        {error && (
          <Alert tone="danger" role="alert">
            {error}
          </Alert>
        )}
      </section>
    );
  }

  const items: { key: string; node: ReactNode; plain: string }[] = [];
  if (c.open_unsorted > 0) {
    const label = t("plan.close.toCategorise", { count: c.open_unsorted });
    items.push({
      key: "unsorted",
      plain: label,
      node: (
        <>
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-warning"
          />
          <AppLink
            to="/expenses"
            search={{ month, view: "triage" }}
            className={LINK}
          >
            {label}
          </AppLink>
        </>
      ),
    });
  }
  if (c.open_transfers > 0) {
    const label = t("plan.close.transfers", { count: c.open_transfers });
    items.push({
      key: "transfers",
      plain: label,
      node: (
        <a
          href="#checklist"
          className={LINK}
          onClick={(e) => {
            e.preventDefault();
            focusHeading(CHECKLIST_TITLE_ID, true);
          }}
        >
          {label}
        </a>
      ),
    });
  }
  const open = items.length > 0;

  return (
    <section
      id="close"
      aria-labelledby={CLOSE_TITLE_ID}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-4 [container-type:inline-size]`}
    >
      <SectionHeader
        titleId={CLOSE_TITLE_ID}
        headingTabIndex={-1}
        title={t("plan.close.title", { month: name })}
        description={
          <>
            {t("plan.close.description", { month: name })}
            {!confirmed && (
              <>
                <br />
                {t("plan.close.notPlanned", { month: name })}
              </>
            )}
          </>
        }
      />
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold text-text">
          {t("plan.close.stillOpen")}
        </h3>
        {open ? (
          <ul className="flex flex-col gap-1.5 text-sm">
            {items.map((i) => (
              <li key={i.key} className="flex items-center gap-2">
                {i.node}
              </li>
            ))}
          </ul>
        ) : (
          <p className="flex items-center gap-2 text-sm text-text-muted">
            <CheckCircle2
              aria-hidden="true"
              className="h-4 w-4 shrink-0 text-success"
            />
            {t("plan.close.nothingOpen")}
          </p>
        )}
      </div>
      {error && !asking && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      <div className="flex justify-end">
        {open ? (
          <Button
            variant="secondary"
            onClick={() => {
              setError(null);
              setAsking(true);
            }}
          >
            {t("plan.close.closeAnyway")}
          </Button>
        ) : (
          <Button loading={close.isPending} onClick={() => void onClose()}>
            {t("plan.close.title", { month: name })}
          </Button>
        )}
      </div>
      {asking && (
        <Dialog
          open
          onClose={() => setAsking(false)}
          closeDisabled={close.isPending}
          initialFocus={cancelRef}
          title={t("plan.close.anywayTitle", { month: name })}
        >
          <p className="text-sm text-text">
            {t("plan.close.anywayBody", {
              month: name,
              items: items.map((i) => i.plain).join(t("plan.close.and")),
            })}
          </p>
          {error && (
            <Alert tone="danger" role="alert">
              {error}
            </Alert>
          )}
          <div className="flex justify-end gap-2">
            <Button
              ref={cancelRef}
              variant="secondary"
              disabled={close.isPending}
              onClick={() => setAsking(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button loading={close.isPending} onClick={() => void onClose()}>
              {t("plan.close.title", { month: name })}
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
