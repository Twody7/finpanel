import { useId, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { DialogActions } from "@/features/accounts/DialogActions";
import { useAccounts, type Account } from "@/features/accounts/useAccounts";
import {
  useActiveChildren,
  useChildren,
  useChildrenPageOn,
} from "@/features/children/api";
import { todayIso } from "@/features/expenses/month";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Input } from "@/shared/ui/Input";
import { Skeleton } from "@/shared/ui/Skeleton";
import { useRecordEntry, type EntryIn, type Line } from "./api";
import { EditSummary, useEntryPreview } from "./EntrySummary";
import {
  addUnits,
  adjustDelta,
  checkDay,
  checkEditUnits,
  decimalMark,
  isUpcoming,
  parseNumber,
  plainUnits,
  valueOf,
  type How,
  type Problem,
} from "./entryForm";
import {
  AccountField,
  AccountsFailed,
  accountChoice,
  eligibleAccounts,
  exactUnits,
  LineSubtitle,
  lineChoices,
  readRefusal,
  usePlainFigures,
  useSavedToast,
} from "./holdingParts";
import { OwnersEditForm } from "./OwnersEditForm";
import { useOwner } from "./owner";
import { UpcomingPanel } from "./UpcomingPanel";

const HOWS: How[] = ["set", "add", "take"];
const LABEL: Record<How, string> = {
  set: "investments.form.unitsSet",
  add: "investments.form.unitsAdd",
  take: "investments.form.unitsTake",
};

/**
 * Edit units (UX review §2.1): units that came or went without a trade, like coins moved to a
 * wallet or a staking reward. Said as a new total, units added or units taken off, never a
 * signed figure: phone decimal keypads have no minus key. No price, no fees, no cash.
 */
export function EditUnitsDialog(props: { line: Line; onClose: () => void }) {
  const accounts = useAccounts();
  const title = useEditTitle(props.line);
  const owner = useOwner();
  const children = useActiveChildren();
  // Whether there are children to share with is known before the form shows, so it never
  // swaps under the person's first keystrokes.
  const childrenPage = useChildrenPageOn();
  const childrenRead = useChildren({ enabled: childrenPage && !owner });
  if (accounts.isError)
    return (
      <AccountsFailed
        title={title}
        error={accounts.error}
        onClose={props.onClose}
      />
    );
  // Titled at once, shaped like its form: hosted in a holding's view, its title and Escape
  // stand in for the view's from the first moment.
  if (!accounts.data || (childrenPage && !owner && childrenRead.isPending))
    return (
      <Dialog open size="md" onClose={props.onClose} title={title}>
        <div aria-busy="true" className="flex flex-col gap-4">
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-10 w-full" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        </div>
      </Dialog>
    );
  // The household's page with children to share with: a figure per owner (children's UX
  // review §2). A child's page, or no children, keeps the one figure.
  if (!owner && children.length > 0)
    return (
      <OwnersEditForm
        {...props}
        accounts={accounts.data}
        childList={children}
        title={title}
      />
    );
  return <EditForm {...props} accounts={accounts.data} />;
}

/** "Edit units of GIX", and on a child's page "Edit units of GIX · Mira". */
function useEditTitle(line: Line) {
  const { t } = useTranslation();
  const owner = useOwner();
  const title = t("investments.dialog.title.edit", {
    symbol: line.instrument.symbol,
  });
  return owner
    ? t("investments.dialog.titleFor", { title, name: owner.name })
    : title;
}

function EditForm({
  line,
  onClose,
  accounts,
}: {
  line: Line;
  onClose: () => void;
  accounts: Account[];
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const howId = useId();
  const summaryId = useId();
  const unitsRef = useRef<HTMLInputElement>(null);
  const dayRef = useRef<HTMLInputElement>(null);
  const { instrument } = line;
  const owner = useOwner();
  const title = useEditTitle(line);
  const [today] = useState(() => todayIso());

  // The accounts holding it first, then any other it could move into.
  const choices = lineChoices(line, accounts);
  const others = eligibleAccounts(accounts, owner?.id, instrument.kind)
    .filter((a) => !choices.some((c) => c.id === a.id))
    .map(accountChoice);
  const offered = [...choices, ...others];
  const [accountId, setAccountId] = useState(offered[0]?.id ?? "");
  const account = offered.find((c) => c.id === accountId) ?? offered[0];
  const held = account?.held ?? "0";
  // What is held, as the field shows it: the household's decimal mark, no trailing zeros.
  const shown = (units: string) =>
    plainUnits(units).replace(".", decimalMark(locale));

  const [how, setHow] = useState<How>("set");
  const [text, setText] = useState(() => shown(held));
  // Whether the person typed in the units field since it was last filled in for them: the
  // total it opens with isn't an attempt, so leaving it says nothing (Save still checks).
  const [typedIn, setTypedIn] = useState(false);
  const [day, setDay] = useState(today);
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<{ units?: string; day?: string }>({});
  const [failure, setFailure] = useState<string>();
  const [saved, setSaved] = useState<{
    message: string;
    entryIds: string[];
  }>();
  const record = useRecordEntry();
  const toast = useSavedToast();
  const plain = usePlainFigures();
  const say = (p?: Problem) => (p ? t(p.key, p.values) : undefined);

  const heldCtx = {
    locale,
    held: {
      units: held,
      label: exactUnits(held, locale),
      account: account?.name ?? "",
      owner: owner?.name,
    },
  };
  const unitsProblem = checkEditUnits(how, text, heldCtx);
  const typed = valueOf(parseNumber(text, locale));
  const delta = !unitsProblem && typed ? adjustDelta(how, typed, held) : null;
  const trimmedNote = note.trim();
  const body: EntryIn | null =
    delta && account && !checkDay(day, today)
      ? {
          type: "adjust",
          instrument_id: instrument.id,
          account_id: account.id,
          day,
          units: delta,
          ...(owner ? { owner_child_id: owner.id } : {}),
          ...(trimmedNote ? { note: trimmedNote } : {}),
        }
      : null;
  const preview = useEntryPreview(body);

  function chooseAccount(id: string) {
    setAccountId(id);
    const next = offered.find((c) => c.id === id);
    if (how === "set") {
      setText(shown(next?.held ?? "0"));
      setTypedIn(false);
    }
    setErrors((x) => ({ ...x, units: undefined }));
  }

  function chooseHow(next: How) {
    setHow(next);
    setText(next === "set" ? shown(held) : "");
    setTypedIn(false);
    setErrors((x) => ({ ...x, units: undefined }));
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next = {
      units: say(unitsProblem),
      day: say(checkDay(day, today)),
    };
    setErrors(next);
    if (next.units || next.day) {
      (next.units ? unitsRef : dayRef).current?.focus();
      return;
    }
    if (!body || !account || !delta) return;
    setFailure(undefined);
    try {
      const out = await record.mutateAsync(body);
      const entryIds = out.entries.map((e) => e.id);
      const figures = {
        units: plain.units(addUnits(held, delta)),
        symbol: instrument.symbol,
        account: account.name,
      };
      const message = owner
        ? t("investments.saved.editedFor", { ...figures, name: owner.name })
        : t("investments.saved.edited", figures);
      if (isUpcoming(day, new Date())) setSaved({ message, entryIds });
      else {
        toast(message, entryIds);
        onClose();
      }
    } catch (err) {
      const refusal = readRefusal(err, t);
      if (refusal.field === "units") {
        setErrors((x) => ({
          ...x,
          units: t(
            owner
              ? "investments.form.errors.takeAboveHeldChild"
              : "investments.form.errors.takeAboveHeld",
            {
              units: exactUnits(refusal.held, locale),
              account: account.name,
              name: owner?.name,
            },
          ),
        }));
        unitsRef.current?.focus();
      } else if (refusal.field === "day") {
        setErrors((x) => ({
          ...x,
          day: t("investments.form.errors.dayFuture"),
        }));
        dayRef.current?.focus();
      } else
        setFailure(
          "message" in refusal ? refusal.message : errorMessage(err, t),
        );
    }
  }

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={record.isPending}
      initialFocus={unitsRef}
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
              owner={owner}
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
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              ref={unitsRef}
              label={t(LABEL[how])}
              error={errors.units}
              inputMode="decimal"
              autoComplete="off"
              className="text-right tabular-nums"
              value={text}
              // The total is there to be replaced: selected on focus.
              onFocus={(e) => how === "set" && e.currentTarget.select()}
              onChange={(e) => {
                setText(e.target.value);
                setTypedIn(true);
                setErrors((x) => ({ ...x, units: undefined }));
              }}
              onBlur={() =>
                typedIn &&
                text.trim() &&
                setErrors((x) => ({ ...x, units: say(unitsProblem) }))
              }
            />
            <Input
              ref={dayRef}
              type="date"
              label={t("investments.form.date")}
              max={today}
              error={errors.day}
              value={day}
              onChange={(e) => {
                setDay(e.target.value);
                setErrors((x) => ({ ...x, day: undefined }));
              }}
              onBlur={() =>
                setErrors((x) => ({ ...x, day: say(checkDay(day, today)) }))
              }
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
              delta && account ? (
                <EditSummary
                  id={summaryId}
                  symbol={instrument.symbol}
                  account={account}
                  delta={delta}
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
              aria-describedby={delta && account ? summaryId : undefined}
            >
              {t("common.save")}
            </Button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}
