import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Hourglass, Link2, Lock, Minus } from "lucide-react";
import { AppLink } from "@/app/AppLink";
import { usePlannedBills, type PlannedBill } from "@/features/expenses/api";
import {
  formatSchedule,
  MONTHLY_DRAFT,
} from "@/features/expenses/rules/schedule";
import { sign } from "@/shared/decimal";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { CARD, CARD_PADDING, SectionHeader } from "@/shared/ui/Card";
import type { BillLine, Plan } from "./api";
import { AVAILABLE_TITLE_ID } from "./ids";
import { byArrival, IncomeRow } from "./IncomeRow";
import {
  AmountEditor,
  LineFeedback,
  LineHint,
  ResetSlot,
  useLineSave,
} from "./LineParts";
import { LinkPaymentDialog } from "./LinkPaymentDialog";
import { lineName } from "./lineName";
import { useMoney, withAmount } from "./money";
import { OneOffs } from "./OneOffs";
import { isConfirmed, isFrozen } from "./planState";

/** A sentence with one <link>label</link> in it (Trans drops a link component given no children). */
export function linkSentence(text: string, link: (label: string) => ReactNode) {
  const m = /^([\s\S]*)<link>([\s\S]*)<\/link>([\s\S]*)$/.exec(text);
  if (!m) return text;
  return (
    <>
      {m[1]}
      {link(m[2] ?? "")}
      {m[3]}
    </>
  );
}

const ROW = "grid grid-cols-[1.25rem_minmax(0,1fr)_auto] gap-x-3";

function BillRow({
  bill,
  month,
  currency,
  readOnly,
  linkable,
  onLinked,
}: {
  bill: BillLine;
  month: string;
  currency: string;
  readOnly: boolean;
  /** A bill added by hand with no payment linked yet: it offers Link payment. */
  linkable: boolean;
  onLinked: () => void;
}) {
  const { t } = useTranslation();
  const { money, locale } = useMoney(currency);
  const name = lineName(bill, locale, t);
  const [linking, setLinking] = useState(false);
  const linked = useRef(false);
  const linkRef = useRef<HTMLButtonElement>(null);
  const [closes, setCloses] = useState(0);
  // Once the picker has gone: back to the button, or, after a link, wherever the card says
  // (the button is about to go with the refetch).
  useEffect(() => {
    if (!closes) return;
    if (linked.current) {
      linked.current = false;
      onLinked();
    } else linkRef.current?.focus();
    // onLinked is the card's own focus mover.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closes]);
  const schedule =
    bill.schedule && bill.schedule.frequency !== "monthly"
      ? formatSchedule(bill.schedule, locale, t)
      : undefined;
  const planned: PlannedBill = {
    id: bill.rule_id,
    label: bill.label,
    amount: bill.estimate,
    currency,
    schedule: bill.schedule ?? MONTHLY_DRAFT,
  };
  const { save, saving, error } = useLineSave(month, bill.rule_id);
  const [invalid, setInvalid] = useState(false);
  const errorId = useId();
  const muted = !bill.paid && !bill.included;
  const editable = !readOnly && !bill.paid;

  const lead = bill.paid ? (
    <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-success" />
  ) : editable ? (
    <input
      type="checkbox"
      aria-label={name}
      checked={bill.included}
      disabled={saving}
      onChange={() =>
        void save({
          amount: bill.overridden ? bill.amount : null,
          included: !bill.included,
        })
      }
    />
  ) : muted ? (
    <Minus aria-hidden="true" className="h-5 w-5 text-text-muted" />
  ) : (
    <span />
  );

  const withSchedule = (state: string) =>
    schedule ? `${schedule} · ${state}` : state;
  const hint = bill.paid ? (
    <span className="text-xs text-text-muted">
      {withSchedule(t("plan.bills.paid"))}
    </span>
  ) : muted ? (
    <span className="text-xs text-text-muted">
      {withSchedule(t("plan.bills.notExpected"))}
    </span>
  ) : (
    <LineHint line={bill} currency={currency} prefix={schedule} />
  );

  return (
    <li
      className={`${ROW} min-h-12 items-center gap-y-1 py-2 ${muted ? "text-text-muted" : "text-text"}`}
    >
      {lead}
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium">{name}</span>
        {hint}
      </div>
      {bill.paid ? (
        <span className="text-sm tabular-nums text-text-muted">
          {money(bill.paid_amount ?? bill.amount)}
        </span>
      ) : editable ? (
        <span className="flex items-center gap-1">
          <AmountEditor
            label={t("plan.amountLabel", { label: name })}
            value={bill.amount}
            disabled={saving || !bill.included}
            invalid={invalid}
            errorId={errorId}
            onInvalid={setInvalid}
            onCommit={(amount) => save({ amount, included: bill.included })}
          />
          <ResetSlot
            saving={saving}
            overridden={bill.overridden && bill.included}
            label={name}
            onReset={() => void save({ amount: null, included: bill.included })}
          />
        </span>
      ) : (
        <span className="text-sm tabular-nums">{money(bill.amount)}</span>
      )}
      {/* Under the name, so the amount column keeps its width at every size; it reaches
          under the amount too, so it keeps to one line beside a narrow name. */}
      {linkable && (
        <Button
          ref={linkRef}
          variant="secondary"
          size="sm"
          className="col-span-2 col-start-2 mt-1 justify-self-start whitespace-nowrap"
          icon={<Link2 aria-hidden="true" className="h-4 w-4" />}
          aria-label={t("plan.bills.linkLabel", { name })}
          onClick={() => setLinking(true)}
        >
          {t("plan.bills.link")}
        </Button>
      )}
      <div className="col-span-3 flex flex-col gap-2 empty:hidden">
        <LineFeedback invalid={invalid} errorId={errorId} error={error} />
      </div>
      {linking && (
        <LinkPaymentDialog
          open
          bill={planned}
          month={month}
          onLinked={() => {
            linked.current = true;
          }}
          onClose={() => {
            setLinking(false);
            setCloses((n) => n + 1);
          }}
        />
      )}
    </li>
  );
}

function Bills({
  plan,
  month,
  readOnly,
}: {
  plan: Plan;
  month: string;
  readOnly: boolean;
}) {
  const { t } = useTranslation();
  const paid = plan.bills.filter((b) => b.paid);
  const toCome = plan.bills.filter((b) => !b.paid);
  // A frozen line keeps `planned` after its bill is linked: only a bill still unlinked offers it.
  const unlinked = new Set((usePlannedBills().data ?? []).map((b) => b.id));
  const headingRef = useRef<HTMLHeadingElement>(null);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3
          ref={headingRef}
          tabIndex={-1}
          className="text-sm font-semibold text-text"
        >
          {t("plan.bills.title")}
        </h3>
        {plan.bills.length > 0 && (
          <span className="text-xs text-text-muted">
            {t("plan.bills.count", {
              toCome: toCome.length,
              paid: paid.length,
            })}
          </span>
        )}
      </div>
      {plan.bills.length === 0 ? (
        <p className="text-sm text-text-muted">
          {linkSentence(t("plan.bills.empty"), (label) => (
            <AppLink
              to="/admin/plan"
              className="font-medium text-primary underline underline-offset-2"
            >
              {label}
            </AppLink>
          ))}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {[...toCome, ...paid].map((bill) => (
            <BillRow
              key={bill.rule_id}
              bill={bill}
              month={month}
              currency={plan.currency}
              readOnly={readOnly}
              linkable={bill.planned && unlinked.has(bill.rule_id)}
              onLinked={() => headingRef.current?.focus()}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** Every expected income in one place: the lines behind "Income still to arrive" (feedback spec §3.2). */
function Incomes({
  plan,
  month,
  frozen,
}: {
  plan: Plan;
  month: string;
  frozen: boolean;
}) {
  const { t } = useTranslation();
  const arrived = plan.incomes.filter((i) => i.arrived).length;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-sm font-semibold text-text">
          {t("plan.incomes.title")}
        </h3>
        <span className="text-xs text-text-muted">
          {t("plan.incomes.count", {
            toArrive: plan.incomes.length - arrived,
            arrived,
          })}
        </span>
      </div>
      <ul className="flex flex-col divide-y divide-border">
        {byArrival(plan.incomes).map((income) => (
          <IncomeRow
            key={income.rule_id}
            income={income}
            month={month}
            currency={plan.currency}
            frozen={frozen}
          />
        ))}
      </ul>
    </div>
  );
}

type Operator = "minus" | "plus" | "equals";
const GLYPH: Record<Operator, string> = { minus: "−", plus: "+", equals: "=" };

function SumRow({
  op,
  label,
  note,
  value,
  sub,
  total,
}: {
  op?: Operator;
  label: string;
  note?: string;
  value: ReactNode;
  sub?: ReactNode;
  total?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div
      className={`col-span-3 grid grid-cols-subgrid items-baseline ${total ? "border-t border-border pt-3" : ""}`}
    >
      <span className="text-text-muted">
        {op && (
          <>
            <span aria-hidden="true">{GLYPH[op]}</span>
            <span className="sr-only">{t(`plan.available.${op}`)}</span>
          </>
        )}
      </span>
      <dt
        className={`flex min-w-0 flex-col text-sm ${total ? "font-semibold text-text" : "text-text"}`}
      >
        <span>
          {label}
          {note && <span className="ml-1 text-text-muted">{note}</span>}
        </span>
        {sub}
      </dt>
      <dd
        className={`text-right tabular-nums ${total ? "text-xl font-semibold" : "text-sm"}`}
      >
        {value}
      </dd>
    </div>
  );
}

function SubRows({ rows }: { rows: { name: string; value: ReactNode }[] }) {
  return (
    <>
      {rows.map((r) => (
        <div
          key={r.name}
          className="col-span-3 grid grid-cols-subgrid items-baseline text-xs text-text-muted"
        >
          <span />
          <dt>{r.name}</dt>
          <dd className="text-right tabular-nums">{r.value}</dd>
        </div>
      ))}
    </>
  );
}

function Sum({ plan }: { plan: Plan }) {
  const { t } = useTranslation();
  const { money } = useMoney(plan.currency);
  const b = plan.breakdown;
  const multiple = plan.balances.length > 1;
  const single = plan.balances[0];
  const noBalance = plan.balances.filter((x) => x.balance == null);
  const short = sign(b.available) <= 0;
  const noBalanceText = (
    <span className="text-text-muted">{t("plan.available.noBalance")}</span>
  );
  const sub = (text: string) => (
    <span className="text-xs text-text-muted">{text}</span>
  );

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <dl className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] gap-x-3 gap-y-2">
        <SumRow
          label={t("plan.available.everyday", { count: multiple ? 2 : 1 })}
          sub={!multiple && single ? sub(single.display_name) : undefined}
          value={
            !multiple && single?.balance == null && single
              ? noBalanceText
              : money(b.everyday_total)
          }
        />
        {multiple && (
          <SubRows
            rows={plan.balances.map((x) => ({
              name: x.display_name,
              value: x.balance == null ? noBalanceText : money(x.balance),
            }))}
          />
        )}
        {/* Have + coming − owed = available: the estimate sits right after the balance. */}
        {sign(b.incomes_expected) > 0 && (
          <SumRow
            op="plus"
            label={t("plan.available.incomes")}
            note={t("plan.available.estimatedNote")}
            value={money(b.incomes_expected)}
          />
        )}
        <SumRow
          op="minus"
          label={t("plan.available.billsToCome")}
          value={money(b.bills_to_come)}
        />
        <SumRow
          op="minus"
          label={t("plan.available.oneOffs")}
          value={money(b.one_offs_total)}
        />
        <SumRow
          op="minus"
          label={t("plan.available.buffer", { count: multiple ? 2 : 1 })}
          sub={
            !multiple && single
              ? sub(
                  t("plan.available.keptIn", { account: single.display_name }),
                )
              : undefined
          }
          value={money(b.buffers_total)}
        />
        {multiple && (
          <SubRows
            rows={plan.balances.map((x) => ({
              name: x.display_name,
              value: money(x.buffer),
            }))}
          />
        )}
        <SumRow
          total
          op="equals"
          label={t("plan.available.total")}
          value={
            <span className={short ? "text-danger" : "text-text"}>
              {money(b.available)}
            </span>
          }
        />
      </dl>
      {/* Always one line tall, so editing a bill never moves what is below. */}
      <p className="min-h-5 text-sm text-text-muted">
        {short
          ? withAmount(t, "plan.available.short", money(b.short))
          : t("plan.available.totalNote")}
      </p>
      {noBalance.map((x) => (
        <Alert
          key={x.account_id}
          tone="warning"
          action={
            <AppLink
              to="/admin/accounts"
              className="font-medium text-primary underline underline-offset-2"
            >
              {t("plan.available.goToAccounts")}
            </AppLink>
          }
        >
          {t("plan.available.noBalanceAlert", { account: x.display_name })}
        </Alert>
      ))}
    </div>
  );
}

/**
 * Card 2: what there is to split, how it adds up, and the incomes, bills and one-offs behind
 * it (UX spec §4; feedback spec §3.2).
 */
export function AvailableCard({
  plan,
  month,
  className = "",
}: {
  plan: Plan;
  month: string;
  /** How the card sits in its row: h-full to end level with its neighbour. */
  className?: string;
}) {
  const { t } = useTranslation();
  const confirmed = isConfirmed(plan);
  const readOnly = isFrozen(plan);
  // While waiting the Waiting card lists the incomes: never twice.
  const incomes = plan.incomes.length > 0 && plan.status !== "waiting";
  return (
    <section
      aria-labelledby={AVAILABLE_TITLE_ID}
      className={`${CARD} ${CARD_PADDING} flex flex-col gap-4 [container-type:inline-size] ${className}`}
    >
      <SectionHeader
        titleId={AVAILABLE_TITLE_ID}
        title={t("plan.available.title")}
        headingTabIndex={-1}
        actions={
          confirmed ? (
            <Badge icon={<Lock aria-hidden="true" className="h-3.5 w-3.5" />}>
              {t("plan.available.asConfirmed")}
            </Badge>
          ) : sign(plan.breakdown.incomes_expected) > 0 ? (
            <Badge
              icon={<Hourglass aria-hidden="true" className="h-3.5 w-3.5" />}
            >
              {t("plan.available.estimated")}
            </Badge>
          ) : undefined
        }
      />
      <div className="grid flex-1 grid-cols-1 gap-4 [@container(min-width:44rem)]:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] [@container(min-width:44rem)]:gap-8">
        <Sum plan={plan} />
        <div className="flex min-w-0 flex-col gap-4 border-t border-border pt-4 [@container(min-width:44rem)]:border-l [@container(min-width:44rem)]:border-t-0 [@container(min-width:44rem)]:pl-8 [@container(min-width:44rem)]:pt-0">
          {incomes && <Incomes plan={plan} month={month} frozen={readOnly} />}
          <div className={incomes ? "border-t border-border pt-4" : ""}>
            <Bills plan={plan} month={month} readOnly={readOnly} />
          </div>
          <div className="border-t border-border pt-4">
            <OneOffs plan={plan} month={month} readOnly={readOnly} />
          </div>
        </div>
      </div>
    </section>
  );
}
