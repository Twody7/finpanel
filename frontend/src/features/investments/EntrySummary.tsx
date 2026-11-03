import { useMemo, type ReactNode } from "react";
import { Trans } from "react-i18next";
import { AlertTriangle } from "lucide-react";
import { useDebounced } from "@/features/expenses/useDebounced";
import { useLocale } from "@/features/household/useLocale";
import { abs, add, negate, sign } from "@/shared/decimal";
import { formatMoney, formatUnits } from "@/shared/format";
import { isApiError } from "@/shared/api/errors";
import { Sensitive } from "@/shared/ui/Sensitive";
import { usePreview, type EntryIn } from "./api";
import { addUnits, compareUnits, subUnits } from "./entryForm";
import { UnitsFigure, type Choice } from "./holdingParts";
import { lineUnits } from "./units";
import type { Kind, Line } from "./api";
import type { Owner } from "./owner";

/** The ledger's "You hold N there": the units field says that one in its own words. */
const HELD = /^you hold \S+ there$/i;

/** The dry-run is asked for once typing pauses. */
const DEBOUNCE_MS = 300;

/**
 * The server's dry-run of an entry, asked for once the body stops changing. `stale` while the
 * answer on screen is for an earlier body (or a new one is on its way); `failed` when the
 * dry-run was refused or didn't answer, and only the client's units part can be said.
 */
export function useEntryPreview(body: EntryIn | null) {
  const key = body ? JSON.stringify(body) : null;
  const asked = useDebounced(key, DEBOUNCE_MS);
  const askedBody = useMemo(
    () => (asked ? (JSON.parse(asked) as EntryIn) : null),
    [asked],
  );
  const preview = usePreview(askedBody);
  const failed = preview.isError && !preview.isFetching;
  const refused = isApiError(preview.error) && preview.error.status === 409;
  return {
    data: key ? preview.data : undefined,
    stale: key !== asked || preview.isFetching,
    failed,
    /** A refusal Save would meet that no field can point at (exchange rates not loaded yet):
     *  said in the summary, so it is known before Save. */
    refusal:
      key &&
      failed &&
      refused &&
      isApiError(preview.error) &&
      !HELD.test(preview.error.detail)
        ? preview.error.detail
        : undefined,
    /** The dry-run failed some other way (no answer, a server error): what it would have
     *  said isn't known, though Save is still checked by the server. */
    unanswered: Boolean(key) && failed && !refused,
  };
}

type Preview = ReturnType<typeof useEntryPreview>;

const SEP = " · ";

/** An amount in a sentence: never broken across lines (a minus sign left at a line's end
 *  reads as a dash), and blurred under Hide amounts. `Trans` fills it in. */
function Money({ children }: { children?: ReactNode }) {
  return (
    <span className="whitespace-nowrap">
      <Sensitive>{children}</Sensitive>
    </span>
  );
}

function Summary({
  id,
  dim,
  parts,
  warning,
  note,
}: {
  id: string;
  dim: boolean;
  parts: ReactNode[];
  warning?: ReactNode;
  /** A muted aside under the parts. */
  note?: ReactNode;
}) {
  // Not a live region: Save is described by it, so it is heard on reaching Save without
  // chattering on every keystroke.
  return (
    <div
      id={id}
      className={`flex flex-col gap-1.5 text-sm text-text transition-opacity ${dim ? "opacity-60" : ""}`}
    >
      <p>
        {parts.map((p, i) => (
          <span key={i}>
            {i > 0 && SEP}
            {p}
          </span>
        ))}
      </p>
      {note && <p className="text-text-muted">{note}</p>}
      {warning && (
        <p className="flex items-start gap-1.5 text-text">
          <AlertTriangle
            aria-hidden="true"
            className="mt-0.5 h-4 w-4 shrink-0 text-warning"
          />
          <span>{warning}</span>
        </p>
      )}
    </div>
  );
}

/**
 * What a buy or a sale will do (UX review §2.3): the units held once it is in, and the cash
 * it moves, both from the server's dry-run. "You'll hold N" is the line's total (every
 * account), worked out here as the line's units ± the entry; "none at X" is the account's
 * own units after, from the dry-run. When the dry-run fails, only the units part is said,
 * and, for a priced entry, that the cash effect couldn't be worked out.
 *
 * On a child's page the units part names the child ("Mira will hold 12 SXR8"). A household
 * buy shared with children says the household's part from what is left of it (left out when
 * nothing is), then each child's ("6 for Mira"); the cash part is the whole buy's
 * (children's UX review §3.7, §4.4).
 */
export function TradeSummary({
  id,
  type,
  line,
  symbol,
  kind,
  account,
  units,
  priced,
  preview,
  owner,
  split = [],
}: {
  id: string;
  type: "buy" | "sell";
  line?: Line;
  symbol: string;
  kind: Kind;
  account: Choice;
  /** The units typed, valid and above zero. */
  units: string;
  /** Whether a price was given: a bank account's cash then moves with its own sync. */
  priced: boolean;
  preview: Preview;
  /** A child's page: the units are that child's. */
  owner?: Owner;
  /** A household buy's units given to children, each above zero. */
  split?: { name: string; units: string }[];
}) {
  const locale = useLocale();
  const answer = preview.failed ? undefined : preview.data;
  // What the household (or the page's child) gets of it: a shared buy's remainder.
  const own = split.reduce((left, p) => subUnits(left, p.units), units);
  const lineAfter = line
    ? type === "buy"
      ? addUnits(line.units, own)
      : subUnits(line.units, units)
    : own;
  const accountAfter =
    answer?.units_after ??
    (type === "buy"
      ? addUnits(account.held, own)
      : subUnits(account.held, units));
  const none = compareUnits(accountAfter, "0") === 0;
  const named = { account: account.name, symbol, name: owner?.name };
  const figures = {
    units: <UnitsFigure />,
    m: <Money />,
    delta: <Sensitive />,
  };
  const key = (household: string, child: string) =>
    `investments.summary.${owner ? child : household}`;

  const parts: ReactNode[] = [];
  // All of it to children: the household's part says nothing.
  if (!(split.length && compareUnits(own, "0") === 0))
    parts.push(
      !line ? (
        <Trans
          i18nKey={key("newHolding", "childNewHolding")}
          values={{ ...named, units: lineUnits(own, kind, locale) }}
          components={figures}
        />
      ) : none ? (
        <Trans i18nKey={key("holdNone", "childHoldNone")} values={named} />
      ) : (
        <Trans
          i18nKey={key("hold", "childHold")}
          values={{ ...named, units: lineUnits(lineAfter, kind, locale) }}
          components={figures}
        />
      ),
    );
  for (const p of split)
    parts.push(
      <Trans
        i18nKey="investments.summary.forChild"
        values={{ name: p.name, units: lineUnits(p.units, kind, locale) }}
        components={figures}
      />,
    );
  const cash = answer?.cash;
  let warning: ReactNode;
  if (cash) {
    const money = (amount: string) =>
      formatMoney(amount, cash.currency, locale);
    const fresh = account.account ? account.account.balance === null : false;
    const key = `${type === "buy" ? "off" : "in"}${fresh ? "New" : ""}${answer.converted ? "About" : ""}`;
    parts.push(
      <Trans
        i18nKey={`investments.summary.cash.${key}`}
        values={{
          account: account.name,
          amount: money(abs(add(cash.after, negate(cash.before)))),
          before: money(cash.before),
          after: money(cash.after),
        }}
        components={figures}
      />,
    );
    if (sign(cash.after) < 0)
      warning = (
        <Trans
          i18nKey="investments.summary.belowZero"
          values={{ account: account.name }}
        />
      );
  } else if (preview.refusal) {
    warning = preview.refusal;
  } else if (answer && priced && account.account?.kind === "bank") {
    parts.push(
      <Trans
        i18nKey="investments.summary.bankSync"
        values={{ account: account.name }}
      />,
    );
  } else if (line && !none && split.length === 0) {
    // After the children's parts a bare "at Broker A" no longer reads: they already say it
    // is one buy, and the account shows in the form.
    parts.push(
      <Trans
        i18nKey="investments.summary.at"
        values={{ account: account.name }}
      />,
    );
  }
  // A price moves cash: when the dry-run couldn't say how, the summary says it doesn't know.
  const note =
    priced && preview.unanswered ? (
      <Trans i18nKey="investments.summary.unanswered" />
    ) : undefined;
  return (
    <Summary
      id={id}
      dim={preview.stale}
      parts={parts}
      warning={warning}
      note={note}
    />
  );
}

/** Edit units' summary: what the account will hold, the change, and that cash stays. */
export function EditSummary({
  id,
  symbol,
  account,
  delta,
  preview,
}: {
  id: string;
  symbol: string;
  account: Choice;
  /** The signed change. */
  delta: string;
  preview: Preview;
}) {
  const locale = useLocale();
  const after =
    (preview.failed ? undefined : preview.data?.units_after) ??
    addUnits(account.held, delta);
  return (
    <Summary
      id={id}
      dim={preview.stale}
      parts={[
        <Trans
          i18nKey="investments.summary.edit"
          values={{
            account: account.name,
            symbol,
            units: formatUnits(after, locale),
            delta: formatUnits(delta, locale, { signDisplay: "exceptZero" }),
          }}
          components={{ units: <UnitsFigure />, delta: <Sensitive /> }}
        />,
        <Trans i18nKey="investments.summary.untouched" />,
      ]}
    />
  );
}

/** One owner's change in Edit units shared with children. */
export type OwnerChange = {
  /** Absent: the household's own. */
  childId?: string;
  /** As the row names them ("You", "Mira"). */
  name: string;
  /** Inside a sentence ("you", "Mira"). */
  object: string;
  /** What they hold there now. */
  now: string;
  /** The signed change, never zero. */
  delta: string;
};

/**
 * Edit units shared with children (children's UX review §2): a move between two owners ("2
 * GIX from you to Mira"), one owner's new total (the household's in today's words, a child's
 * named), or each changed owner's total "at Broker One"; then that cash isn't touched.
 */
export function OwnersEditSummary({
  id,
  symbol,
  account,
  changes,
  preview,
}: {
  id: string;
  symbol: string;
  account: string;
  changes: OwnerChange[];
  preview: Preview;
}) {
  const locale = useLocale();
  // From the rows' own "now" (the end of today, as the owners read and the overview count),
  // so the summary never disagrees with the hints: the dry-run's totals also count units
  // dated tomorrow. The dry-run still checks the save, and dims this while it runs.
  const afterOf = (c: OwnerChange) => addUnits(c.now, c.delta);
  const figures = { units: <UnitsFigure />, delta: <Sensitive /> };
  let said: ReactNode;
  const [a, b] = changes;
  if (
    changes.length === 2 &&
    a &&
    b &&
    compareUnits(addUnits(a.delta, b.delta), "0") === 0
  ) {
    const [from, to] = sign(a.delta) < 0 ? [a, b] : [b, a];
    said = (
      <Trans
        i18nKey="investments.summary.move"
        values={{
          units: formatUnits(to.delta, locale),
          symbol,
          from: from.object,
          to: to.object,
        }}
        components={figures}
      />
    );
  } else if (changes.length === 1 && a) {
    said = (
      <Trans
        i18nKey={
          a.childId ? "investments.summary.editFor" : "investments.summary.edit"
        }
        values={{
          account,
          symbol,
          name: a.name,
          units: formatUnits(afterOf(a), locale),
          delta: formatUnits(a.delta, locale, { signDisplay: "exceptZero" }),
        }}
        components={figures}
      />
    );
  } else {
    said = (
      <>
        {changes.map((c, i) => (
          <span key={c.childId ?? "household"}>
            {i > 0 && SEP}
            <Trans
              i18nKey="investments.summary.editOwners"
              values={{ name: c.name, units: formatUnits(afterOf(c), locale) }}
              components={figures}
            />
          </span>
        ))}{" "}
        <Trans i18nKey="investments.summary.at" values={{ account }} />
      </>
    );
  }
  return (
    <Summary
      id={id}
      dim={preview.stale}
      parts={[
        said,
        <Trans key="untouched" i18nKey="investments.summary.untouched" />,
      ]}
    />
  );
}
