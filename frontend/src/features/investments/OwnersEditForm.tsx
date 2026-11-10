import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Trans, useTranslation } from "react-i18next";
import { DialogActions } from "@/features/accounts/DialogActions";
import type { Account } from "@/features/accounts/useAccounts";
import type { Child } from "@/features/children/api";
import { todayIso } from "@/features/expenses/month";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { abs } from "@/shared/decimal";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Input } from "@/shared/ui/Input";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import {
  useOwnerUnits,
  useRecordEntry,
  type EntryIn,
  type Line,
  type OwnerUnits,
} from "./api";
import {
  OwnersEditSummary,
  useEntryPreview,
  type OwnerChange,
} from "./EntrySummary";
import {
  addUnits,
  checkDay,
  checkOwnerRow,
  compareUnits,
  decimalMark,
  isUpcoming,
  ownerDelta,
  plainUnits,
  type How,
  type Problem,
} from "./entryForm";
import {
  AccountField,
  accountChoice,
  eligibleAccounts,
  exactUnits,
  LineSubtitle,
  lineChoices,
  readRefusal,
  usePlainFigures,
  useSavedToast,
} from "./holdingParts";
import { UpcomingPanel } from "./UpcomingPanel";

const HOWS: How[] = ["set", "add", "take"];
/** The household's row, before each child's. */
const YOU = "household";

type Row = {
  key: string;
  childId?: string;
  name: string;
  /** Inside a sentence: "you", or the child's name. */
  object: string;
  now: string;
};

/**
 * Edit units on the household's page while children's savings is on (children's UX review
 * §2): one figure per owner, the household's and each child's, in the account chosen, so
 * units move between them in one save. Set, Add or Take off applies to every row; no price,
 * no fees, no cash. What each holds there is read from the server (`useOwnerUnits`).
 */
export function OwnersEditForm({
  line,
  onClose,
  accounts,
  childList,
  title,
}: {
  line: Line;
  onClose: () => void;
  accounts: Account[];
  /** The household's children, in the server's order. */
  childList: Child[];
  title: string;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const howId = useId();
  const summaryId = useId();
  const dayRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef(new Map<string, HTMLInputElement>());
  const youRef = useRef<HTMLInputElement | null>(null);
  const { instrument } = line;
  const [today] = useState(() => todayIso());

  // The accounts holding it first, then any other it could move into: as for one owner.
  const choices = lineChoices(line, accounts);
  const others = eligibleAccounts(accounts, undefined, instrument.kind)
    .filter((a) => !choices.some((c) => c.id === a.id))
    .map(accountChoice);
  const offered = [...choices, ...others];
  const [accountId, setAccountId] = useState(offered[0]?.id ?? "");
  const account = offered.find((c) => c.id === accountId) ?? offered[0];
  const owners = useOwnerUnits(instrument.id, account?.id ?? "");
  const shown = (units: string) =>
    plainUnits(units).replace(".", decimalMark(locale));

  const [how, setHow] = useState<How>("set");
  const [texts, setTexts] = useState<Record<string, string>>({});
  // The rows a person typed in since they were last filled in for them: leaving a figure
  // that opened there isn't an attempt (Save still checks it).
  const [typed, setTyped] = useState<Record<string, boolean>>({});
  // The account the rows were filled in for, and the read they were filled from: until a
  // fresh read of its owners is in, they wait.
  // (A read is told apart by its answer: an unchanged answer keeps its identity, a new one
  // doesn't.)
  const [filled, setFilled] = useState<{
    account: string;
    read: OwnerUnits;
  }>();
  const [day, setDay] = useState(today);
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [dayError, setDayError] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const [saved, setSaved] = useState<{
    message: string;
    entryIds: string[];
  }>();
  const record = useRecordEntry();
  const toast = useSavedToast();
  const plain = usePlainFigures();
  const say = (p?: Problem) => (p ? t(p.key, p.values) : undefined);
  const same = t("investments.form.errors.ownersSame");

  const names = new Map(childList.map((c) => [c.id, c.name]));
  const rowsOf = (data: OwnerUnits): Row[] => [
    {
      key: YOU,
      name: t("investments.form.owners.you"),
      object: t("investments.form.owners.youObject"),
      now: data.household,
    },
    ...data.children
      .filter((c) => names.has(c.child_id))
      .map((c) => ({
        key: c.child_id,
        childId: c.child_id,
        name: names.get(c.child_id)!,
        object: names.get(c.child_id)!,
        now: c.units,
      })),
  ];
  const fill = (next: How, data: OwnerUnits) =>
    next === "set"
      ? Object.fromEntries(rowsOf(data).map((r) => [r.key, shown(r.now)]))
      : {};

  // Only a read made since the dialog opened: a cached one may be from before a change made
  // meanwhile (a toast's Undo, a sale, another tab), and rows filled from it would save that
  // difference as a change nobody typed. The rows wait until it is in.
  const data =
    owners.data &&
    owners.data.account_id === account?.id &&
    owners.isFetchedAfterMount
      ? owners.data
      : undefined;
  const fresh = !!data && !owners.isFetching;
  useEffect(() => {
    if (!fresh || !data) return;
    if (filled?.account === data.account_id && filled.read === data) return;
    const read = { account: data.account_id, read: data };
    // A newer read of the same account (the window refocused): what someone typed stays, and
    // every row they didn't type in follows it, so its "now" never moves away from its figure
    // into a change nobody typed.
    if (
      filled?.account === data.account_id &&
      Object.values(typed).some(Boolean)
    ) {
      const fresh = fill(how, data);
      setTexts((x) =>
        Object.fromEntries(
          rowsOf(data).map((r) => [
            r.key,
            typed[r.key] ? (x[r.key] ?? "") : (fresh[r.key] ?? ""),
          ]),
        ),
      );
      setErrors((x) =>
        Object.fromEntries(Object.entries(x).filter(([key]) => typed[key])),
      );
      setFilled(read);
      return;
    }
    setTexts(fill(how, data));
    setTyped({});
    setErrors({});
    setFilled(read);
    // `fill`, `how` and `typed` are read as they are when the owners arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh, data]);
  const ready = !!data && filled?.account === data.account_id;
  // The first time the rows are there, the household's takes focus (the dialog opened before).
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (ready && !focused) {
      setFocused(true);
      youRef.current?.focus();
    }
  }, [ready, focused]);

  const rows = ready && data ? rowsOf(data) : [];
  const read = rows.map((r) => {
    const text = texts[r.key] ?? "";
    const held = {
      units: r.now,
      label: exactUnits(r.now, locale),
      account: account?.name ?? "",
      owner: r.childId ? r.name : undefined,
    };
    const problem = checkOwnerRow(how, text, { locale, held });
    const delta = problem ? "0" : ownerDelta(how, text, r.now, locale);
    return { ...r, text, problem, delta, after: addUnits(r.now, delta) };
  });
  const valid = read.every((r) => !r.problem);
  const changes: OwnerChange[] = read.filter(
    (r) => compareUnits(r.delta, "0") !== 0,
  );
  const fromChildren = changes.filter((c) => c.childId);
  const trimmedNote = note.trim();
  const body: EntryIn | null =
    valid && changes.length && account && !checkDay(day, today)
      ? {
          type: "adjust",
          instrument_id: instrument.id,
          account_id: account.id,
          day,
          // The account's change for every owner together; each child's below.
          units: changes.reduce((sum, c) => addUnits(sum, c.delta), "0"),
          ...(fromChildren.length
            ? {
                children: fromChildren.map((c) => ({
                  child_id: c.childId!,
                  units: c.delta,
                })),
              }
            : {}),
          ...(trimmedNote ? { note: trimmedNote } : {}),
        }
      : null;
  const preview = useEntryPreview(body);
  const before = read.reduce((sum, r) => addUnits(sum, r.now), "0");
  const after = read.reduce((sum, r) => addUnits(sum, r.after), "0");

  function chooseAccount(id: string) {
    setAccountId(id);
    setFilled(undefined);
    setTexts({});
    setTyped({});
    setErrors({});
  }

  function chooseHow(next: How) {
    setHow(next);
    setTexts(data ? fill(next, data) : {});
    setTyped({});
    setErrors({});
  }

  function savedSentence() {
    const symbol = instrument.symbol;
    const accountName = account!.name;
    const [a, b] = changes;
    if (
      changes.length === 2 &&
      a &&
      b &&
      compareUnits(addUnits(a.delta, b.delta), "0") === 0
    ) {
      const [from, to] = compareUnits(a.delta, "0") < 0 ? [a, b] : [b, a];
      return t("investments.saved.moved", {
        units: plain.units(abs(to.delta)),
        symbol,
        from: from.object,
        to: to.object,
        account: accountName,
      });
    }
    const afterOf = (c: OwnerChange) => addUnits(c.now, c.delta);
    if (changes.length === 1 && a)
      return a.childId
        ? t("investments.saved.editedFor", {
            name: a.name,
            units: plain.units(afterOf(a)),
            symbol,
            account: accountName,
          })
        : t("investments.saved.edited", {
            units: plain.units(afterOf(a)),
            symbol,
            account: accountName,
          });
    const you = read.find((r) => r.key === YOU)!;
    return t("investments.saved.editedSplit", {
      account: accountName,
      units: plain.units(you.after),
      symbol,
      parts: fromChildren
        .map((c) =>
          t("investments.saved.holdsPart", {
            name: c.name,
            units: plain.units(afterOf(c)),
          }),
        )
        .join(" · "),
    });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready || !account) return;
    const next: Record<string, string | undefined> = Object.fromEntries(
      read.map((r) => [r.key, say(r.problem)]),
    );
    const nothing = valid && changes.length === 0;
    if (nothing) next[YOU] = same;
    const dayProblem = say(checkDay(day, today));
    setErrors(next);
    setDayError(dayProblem);
    // Reading order: the rows, then Date.
    const first = read.find((r) => next[r.key]);
    if (first) {
      rowRefs.current.get(first.key)?.focus();
      return;
    }
    if (dayProblem) {
      dayRef.current?.focus();
      return;
    }
    if (!body) return;
    setFailure(undefined);
    try {
      const out = await record.mutateAsync(body);
      const entryIds = out.entries.map((x) => x.id);
      const message = savedSentence();
      if (isUpcoming(day, new Date())) setSaved({ message, entryIds });
      else {
        toast(message, entryIds);
        onClose();
      }
    } catch (err) {
      refused(err);
    }
  }

  /** The ledger's refusal, on the row whose units it is about, else said under the form. */
  function refused(err: unknown) {
    const refusal = readRefusal(err, t);
    if (refusal.field === "units") {
      setErrors((x) => ({
        ...x,
        [YOU]: t("investments.form.errors.takeAboveHeld", {
          units: exactUnits(refusal.held, locale),
          account: account!.name,
        }),
      }));
      rowRefs.current.get(YOU)?.focus();
      return;
    }
    if (refusal.field === "day") {
      setDayError(t("investments.form.errors.dayFuture"));
      dayRef.current?.focus();
      return;
    }
    // A child's part of the edit: the ledger says whose by the child's id.
    const about = isApiError(err) ? err.extensions.child_id : undefined;
    const row = read.find((r) => r.childId && r.childId === about);
    if (row && isApiError(err)) {
      const holds = /^.+ holds (\S+) there$/.exec(err.detail);
      setErrors((x) => ({
        ...x,
        [row.key]: holds
          ? t("investments.form.errors.takeAboveHeldChild", {
              name: row.name,
              units: exactUnits(holds[1]!, locale),
              account: account!.name,
            })
          : err.detail,
      }));
      rowRefs.current.get(row.key)?.focus();
      return;
    }
    setFailure("message" in refusal ? refusal.message : errorMessage(err, t));
  }

  const rowCount = 1 + childList.length;
  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={record.isPending}
      initialFocus={youRef}
      title={title}
    >
      {!saved && <LineSubtitle line={line} show="units" />}
      {saved ? (
        <UpcomingPanel
          message={saved.message}
          entryIds={saved.entryIds}
          onClose={onClose}
        />
      ) : (
        <form
          noValidate
          onSubmit={(e) => void submit(e)}
          className="flex flex-col gap-4"
        >
          {account && (
            <AccountField
              label={t("investments.form.account")}
              choices={choices}
              others={others}
              value={account.id}
              onChange={chooseAccount}
            />
          )}
          {/* All three in view, one tap apart: the expenses direction toggle's look. */}
          <div className="flex flex-col gap-1.5">
            <span id={howId} className="text-sm font-medium text-text">
              {t("investments.form.how")}
            </span>
            <div
              role="group"
              aria-labelledby={howId}
              className="flex min-h-10 gap-0.5 rounded-md border border-border bg-surface-subtle p-0.5"
            >
              {HOWS.map((h) => (
                <button
                  key={h}
                  type="button"
                  aria-pressed={how === h}
                  onClick={() => chooseHow(h)}
                  className={`flex flex-1 items-center justify-center rounded-[calc(var(--radius-md)-3px)] px-2 py-1.5 text-center text-sm text-text transition-colors ${how === h ? "bg-surface font-medium shadow-sm ring-1 ring-border" : "hover:bg-surface/60"}`}
                >
                  {t(`investments.form.${h}`)}
                </button>
              ))}
            </div>
          </div>
          {owners.isError ? (
            <Alert
              tone="danger"
              role="alert"
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void owners.refetch()}
                >
                  {t("investments.form.owners.retry")}
                </Button>
              }
            >
              {t("investments.form.owners.readFailed")}
            </Alert>
          ) : (
            <fieldset className="flex min-w-0 flex-col gap-2">
              <legend className="mb-1.5 text-sm font-medium text-text">
                {t(`investments.form.owners.legend.${how}`)}
              </legend>
              {ready ? (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {read.map((r) => (
                      <Input
                        key={r.key}
                        ref={(el) => {
                          if (el) rowRefs.current.set(r.key, el);
                          else rowRefs.current.delete(r.key);
                          if (r.key === YOU) youRef.current = el;
                        }}
                        label={r.name}
                        hint={
                          <Trans
                            i18nKey="investments.form.owners.now"
                            values={{ units: exactUnits(r.now, locale) }}
                            components={{ units: <Sensitive /> }}
                          />
                        }
                        error={errors[r.key]}
                        inputMode="decimal"
                        autoComplete="off"
                        placeholder={how === "set" ? undefined : "0"}
                        className="text-right tabular-nums"
                        value={r.text}
                        // The figure is there to be replaced: selected on focus.
                        onFocus={(e) =>
                          how === "set" && e.currentTarget.select()
                        }
                        onChange={(e) => {
                          const text = e.target.value;
                          setTexts((x) => ({ ...x, [r.key]: text }));
                          setTyped((x) => ({ ...x, [r.key]: true }));
                          // "Nothing changes" holds no longer once a figure does.
                          setErrors((x) => ({
                            ...x,
                            [r.key]: undefined,
                            ...(x[YOU] === same ? { [YOU]: undefined } : {}),
                          }));
                        }}
                        // In Set an emptied row is a problem; in Add and Take off it
                        // changes nothing.
                        onBlur={() =>
                          typed[r.key] &&
                          (how === "set" || r.text.trim()) &&
                          setErrors((x) => ({ ...x, [r.key]: say(r.problem) }))
                        }
                      />
                    ))}
                  </div>
                  <p className="text-right text-sm tabular-nums text-text-muted">
                    {changes.length > 0 ? (
                      <Trans
                        i18nKey="investments.form.owners.inAllChanged"
                        values={{
                          before: exactUnits(before, locale),
                          after: exactUnits(after, locale),
                        }}
                        components={{ units: <Sensitive /> }}
                      />
                    ) : (
                      <Trans
                        i18nKey="investments.form.owners.inAll"
                        values={{ units: exactUnits(before, locale) }}
                        components={{ units: <Sensitive /> }}
                      />
                    )}
                  </p>
                </>
              ) : (
                // Shaped like the rows they stand for: a label, a field, its "now".
                <div aria-busy="true" className="flex flex-col gap-2">
                  <div className="grid gap-4 sm:grid-cols-2">
                    {Array.from({ length: rowCount }, (_, i) => (
                      <div key={i} className="flex flex-col gap-1.5">
                        <Skeleton className="h-5 w-20" />
                        <Skeleton className="h-10" />
                        <Skeleton className="h-4 w-14" />
                      </div>
                    ))}
                  </div>
                  <Skeleton className="ml-auto h-5 w-24" />
                </div>
              )}
            </fieldset>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              ref={dayRef}
              type="date"
              label={t("investments.form.date")}
              max={today}
              error={dayError}
              value={day}
              onChange={(e) => {
                setDay(e.target.value);
                setDayError(undefined);
              }}
              onBlur={() => setDayError(say(checkDay(day, today)))}
            />
          </div>
          <Input
            label={t("investments.form.note")}
            hint={t("investments.form.noteHint")}
            maxLength={200}
            autoComplete="off"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          {failure && (
            <Alert tone="danger" role="alert">
              {failure}
            </Alert>
          )}
          <DialogActions
            lead={
              changes.length > 0 && valid && account ? (
                <OwnersEditSummary
                  id={summaryId}
                  symbol={instrument.symbol}
                  account={account.name}
                  changes={changes}
                  preview={preview}
                />
              ) : undefined
            }
          >
            <Button
              variant="secondary"
              onClick={onClose}
              disabled={record.isPending}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="submit"
              loading={record.isPending}
              disabled={!ready}
              aria-describedby={
                changes.length > 0 && valid ? summaryId : undefined
              }
            >
              {t("common.save")}
            </Button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}
