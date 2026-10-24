import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Trans, useTranslation } from "react-i18next";
import { AppLink } from "@/app/AppLink";
import { DialogActions } from "@/features/accounts/DialogActions";
import { useAccounts, type Account } from "@/features/accounts/useAccounts";
import { todayIso } from "@/features/expenses/month";
import { useLocale } from "@/features/household/useLocale";
import { compareUnits } from "./entryForm";
import { displayLocale } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Delayed } from "@/shared/ui/Delayed";
import { Dialog } from "@/shared/ui/Dialog";
import { Input } from "@/shared/ui/Input";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Skeleton } from "@/shared/ui/Skeleton";
import {
  useCreateInstrument,
  useEntries,
  useOverview,
  useRecordEntry,
  type EntryIn,
  type Instrument,
  type Line,
  type Listing,
  type Recorded,
} from "./api";
import { TradeSummary, useEntryPreview } from "./EntrySummary";
import {
  checkTradeField,
  FEE_DECIMALS,
  isUpcoming,
  parseNumber,
  validateTrade,
  valueOf,
  type Problem,
  type TradeField,
  type TradeValues,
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
  rememberAccount,
  rememberedAccount,
  usePlainFigures,
  useSavedToast,
  type Choice,
} from "./holdingParts";
import {
  HeldSearch,
  ListingSearch,
  PickedListing,
  sameListing,
} from "./ListingSearch";
import { UpcomingPanel } from "./UpcomingPanel";
import { shortDay } from "./units";

type Mode = "trade" | "more" | "sold";
type Side = "buy" | "sell";

/**
 * Trade (from the Holdings header: Buy from the search, or Sell from what is held), and a
 * line's Buy and Sell: Units, Date, Price per unit and Fees, where the entry goes when there
 * is a choice, and the server's summary of what it will do (UX review §2.1–§2.5, feedback-1
 * §7). Mounted while open; it waits for the accounts, so the field it focuses first is there
 * when it opens.
 */
export function TradeDialog(props: {
  mode: Mode;
  line?: Line;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const accounts = useAccounts();
  if (accounts.isError)
    return (
      <AccountsFailed
        title={titleOf(props.mode, props.line, t)}
        error={accounts.error}
        onClose={props.onClose}
      />
    );
  if (!accounts.data) return null;
  return <TradeForm {...props} accounts={accounts.data} />;
}

const titleOf = (
  mode: Mode,
  given: Line | undefined,
  t: ReturnType<typeof useTranslation>["t"],
) =>
  given && mode !== "trade"
    ? t(`investments.dialog.title.${mode}`, { symbol: given.instrument.symbol })
    : t("investments.dialog.title.trade");

/** Units held by hand somewhere: there is something to sell. */
const sellable = (l: Line) =>
  l.accounts.some((a) => a.by_hand && compareUnits(a.units, "0") > 0);

function TradeForm({
  mode,
  line: opened,
  onClose,
  accounts,
}: {
  mode: Mode;
  line?: Line;
  onClose: () => void;
  accounts: Account[];
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  // The lines held: one sold out is bought again as a new holding.
  const lines =
    useOverview()
      .data?.groups.flatMap((g) => g.lines)
      .filter((l) => !l.sold_out) ?? [];
  const toSell = lines.filter(sellable);
  // Trade's Buy | Sell; a line's Buy and Sell come with their side chosen. No switch when
  // nothing can be sold: a Sell that leads nowhere never shows.
  const [side, setSide] = useState<Side>(mode === "sold" ? "sell" : "buy");
  const switchable = mode === "trade" && toSell.length > 0;
  const type = side;
  // Sell from Trade: the line picked from what is held.
  const [sellPick, setSellPick] = useState<Line | null>(null);
  const given =
    opened ?? (side === "sell" ? (sellPick ?? undefined) : undefined);
  // Buy from Trade: a listing from the search.
  const searchBuy = mode === "trade" && side === "buy";
  const searchRef = useRef<HTMLInputElement>(null);
  const unitsRef = useRef<HTMLInputElement>(null);
  const dayRef = useRef<HTMLInputElement>(null);
  const priceRef = useRef<HTMLInputElement>(null);
  const feesRef = useRef<HTMLInputElement>(null);
  const summaryId = useId();
  const [today] = useState(() => todayIso());

  // The listing: a line's own, or the one picked in the search (Record a buy).
  const [picked, setPicked] = useState<Listing | null>(null);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(mode === "trade");
  const [created, setCreated] = useState<Instrument | null>(null);
  const creating = useRef<Promise<Instrument> | null>(null);
  const create = useCreateInstrument();
  const instrument = given?.instrument ?? created;
  // A picked listing already held is Bought more in all but the title.
  const line =
    given ??
    (picked
      ? lines.find((l) =>
          created ? l.instrument.id === created.id : sameListing(l, picked),
        )
      : undefined);
  const symbol = instrument?.symbol ?? picked?.symbol ?? "";
  const kind = instrument?.kind ?? picked?.kind ?? "other";
  const currency = instrument?.currency ?? picked?.currency ?? "";

  // Where it goes: the line's by-hand accounts; for a new holding every eligible account.
  const eligible = eligibleAccounts(accounts);
  const held = line ? lineChoices(line, accounts) : [];
  const choices = line ? held : eligible.map(accountChoice);
  // A buy from the search of something held may still go to an account that doesn't hold
  // it yet.
  const others =
    searchBuy && line
      ? eligible
          .filter((a) => !held.some((c) => c.id === a.id))
          .map(accountChoice)
      : [];
  // Held in several accounts: the default is where the newest entry went.
  const entries = useEntries(line?.instrument.id ?? "", undefined, {
    enabled: held.length > 1,
  });
  const newest = entries.data?.find((e) =>
    held.some((c) => c.id === e.account_id),
  )?.account_id;
  const [chosen, setChosen] = useState<string>();
  // The default once the person starts typing: it never changes under them after that.
  const [kept, setKept] = useState<string>();
  const offered = [...choices, ...others];
  const remembered = !line ? rememberedAccount() : undefined;
  const accountId =
    [chosen, kept, newest, remembered].find(
      (id) => id && offered.some((c) => c.id === id),
    ) ?? offered[0]?.id;
  const account: Choice | undefined = offered.find((c) => c.id === accountId);

  const [values, setValues] = useState<TradeValues>({
    units: "",
    day: today,
    price: "",
    fees: "",
  });
  const [errors, setErrors] = useState<
    Partial<Record<TradeField | "listing", string>>
  >({});
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<{ message: string; entryId: string }>();
  const record = useRecordEntry();
  const toast = useSavedToast();
  const plain = usePlainFigures();

  const ctx = {
    type,
    locale,
    today,
    held:
      type === "sell" && account
        ? {
            units: account.held,
            label: exactUnits(account.held, locale),
            account: account.name,
          }
        : undefined,
  } as const;
  const say = (p?: Problem) => (p ? t(p.key, p.values) : undefined);

  // Focus follows the steps: Units once a listing is picked, the search again on Change or
  // on switching sides. A new object each time, so asking twice for the same field works.
  const [focusNext, setFocusNext] = useState<{ to: "units" | "search" }>();
  useEffect(() => {
    if (focusNext?.to === "units") unitsRef.current?.focus();
    if (focusNext?.to === "search") searchRef.current?.focus();
  }, [focusNext]);

  function pick(listing: Listing, typed: string) {
    setPicked(listing);
    setQuery(typed);
    setSearching(false);
    setCreated(null);
    // Another listing: its own default account, not the one kept for the last.
    setKept(undefined);
    setErrors((x) => ({ ...x, listing: undefined }));
    setFocusNext({ to: "units" });
    // Added now, so the dry-run can run on it; the same listing gives back the same
    // instrument, so a cancelled form leaves nothing that is held.
    const pending = create.mutateAsync(listing);
    creating.current = pending;
    pending.then(
      (i) => {
        if (creating.current === pending) setCreated(i);
      },
      () => {},
    );
  }

  function change() {
    setSearching(true);
    setFocusNext({ to: "search" });
  }

  /** Sell from Trade: a held line picked, whose Sell form follows. */
  function pickHeld(l: Line) {
    setSellPick(l);
    setSearching(false);
    setChosen(undefined);
    setKept(undefined);
    setErrors({});
    setFocusNext({ to: "units" });
  }

  /** Buy | Sell: the figures typed stay; the pick goes, and focus returns to the search. */
  function switchTo(next: Side) {
    if (next === side) return;
    setSide(next);
    setPicked(null);
    setQuery("");
    setCreated(null);
    creating.current = null;
    setSellPick(null);
    setChosen(undefined);
    setKept(undefined);
    setSearching(true);
    setErrors({});
    setFailure(undefined);
    setFocusNext({ to: "search" });
  }

  const set = (field: TradeField) => (text: string) => {
    if (!kept) setKept(accountId);
    setValues((v) => ({ ...v, [field]: text }));
    setErrors((x) => ({ ...x, [field]: undefined }));
  };
  // On leaving a field; an empty one isn't an attempt yet (the date always is).
  const blur = (field: TradeField) => () => {
    if (field !== "day" && !values[field].trim()) return;
    setErrors((x) => ({
      ...x,
      [field]: say(checkTradeField(field, values, ctx)),
    }));
  };

  const units = valueOf(parseNumber(values.units, locale));
  const price = valueOf(parseNumber(values.price, locale));
  const fees = valueOf(parseNumber(values.fees, locale, FEE_DECIMALS));
  const unitsOk = !checkTradeField("units", values, ctx);
  const complete =
    Object.keys(validateTrade(values, { ...ctx, submit: true })).length === 0;
  const bodyFor = (instrumentId: string): EntryIn | null =>
    account && units
      ? {
          type,
          instrument_id: instrumentId,
          account_id: account.id,
          day: values.day,
          units,
          ...(price ? { price } : {}),
          ...(price && fees ? { fees } : {}),
        }
      : null;
  const preview = useEntryPreview(
    instrument && complete ? bodyFor(instrument.id) : null,
  );
  const showSummary = !searching && !!account && !!units && unitsOk && !!symbol;

  async function instrumentNow(): Promise<Instrument> {
    if (instrument) return instrument;
    try {
      return await creating.current!;
    } catch {
      // The first try failed (the sources were busy): once more, and its error is said.
      return create.mutateAsync(picked!);
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (searching || (searchBuy && !picked) || !(given || picked)) {
      setErrors({
        listing: t(
          type === "sell"
            ? "investments.search.pickSold"
            : "investments.search.pick",
        ),
      });
      searchRef.current?.focus();
      return;
    }
    const problems = validateTrade(values, { ...ctx, submit: true });
    setErrors({
      units: say(problems.units),
      day: say(problems.day),
      price: say(problems.price),
      fees: say(problems.fees),
    });
    const refs = {
      units: unitsRef,
      day: dayRef,
      price: priceRef,
      fees: feesRef,
    };
    const first = (["units", "day", "price", "fees"] as const).find(
      (f) => problems[f],
    );
    if (first) {
      refs[first].current?.focus();
      return;
    }
    if (!account) return;
    setFailure(undefined);
    setBusy(true);
    try {
      const body = bodyFor((await instrumentNow()).id)!;
      const out = await record.mutateAsync(body);
      if (!line) rememberAccount(account.id);
      done(out);
    } catch (err) {
      const refusal = readRefusal(err, t);
      if (refusal.field === "units") {
        setErrors((x) => ({
          ...x,
          units: t("investments.form.errors.unitsAboveHeld", {
            units: exactUnits(refusal.held, locale),
            account: account.name,
          }),
        }));
        unitsRef.current?.focus();
      } else if (refusal.field === "day") {
        setErrors((x) => ({
          ...x,
          day: t("investments.form.errors.dayFuture"),
        }));
        dayRef.current?.focus();
      } else if (refusal.field === "fees") {
        setErrors((x) => ({
          ...x,
          fees: t("investments.form.errors.feesNeedPrice"),
        }));
        feesRef.current?.focus();
      } else setFailure(refusal.message);
    } finally {
      setBusy(false);
    }
  }

  function done(out: Recorded) {
    const entry = out.entries[0]!;
    const cashAt = out.cash
      ? accounts.find((a) => a.id === out.cash!.account_id)
      : undefined;
    const message = [
      t(
        type === "buy" ? "investments.saved.bought" : "investments.saved.sold",
        {
          units: plain.units(units!),
          symbol,
          date: shortDay(values.day, vocab),
        },
      ),
      out.cash && cashAt
        ? t("investments.saved.cash", {
            account: cashAt.display_name,
            amount: plain.money(out.cash.after, cashAt.currency),
          })
        : null,
    ]
      .filter(Boolean)
      .join(" ");
    // Dated after the server's day: it won't show yet, so the dialog says so instead of a
    // toast that vanishes while the page still shows the old units.
    if (isUpcoming(values.day, new Date()))
      setSaved({ message, entryId: entry.id });
    else {
      toast(message, entry.id);
      onClose();
    }
  }

  const title = titleOf(mode, opened, t);
  const noAccount = offered.length === 0;
  const where = t(
    type === "sell" ? "investments.form.soldFrom" : "investments.form.boughtAt",
  );
  const fields = !searching && (given || picked) && !noAccount;
  const summary = fields && showSummary && account && (
    <TradeSummary
      id={summaryId}
      type={type}
      line={line}
      symbol={symbol}
      kind={kind}
      account={account}
      units={units!}
      priced={!!price}
      preview={preview}
    />
  );

  // A line held in several accounts shows its fields once it is known where its newest entry
  // went, so the account shown first is the one it stays on; a slow answer shows the dialog
  // loading meanwhile.
  if (opened && held.length > 1 && entries.isPending)
    return (
      <Delayed>
        <Dialog open size="md" onClose={onClose} title={title}>
          <LineSubtitle line={opened} />
          <div aria-busy="true" className="flex flex-col gap-4">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        </Dialog>
      </Delayed>
    );

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={busy}
      initialFocus={mode === "trade" ? searchRef : unitsRef}
      title={title}
    >
      {opened && !saved && <LineSubtitle line={opened} />}
      {saved ? (
        <UpcomingPanel
          message={saved.message}
          entryId={saved.entryId}
          onClose={onClose}
        />
      ) : (
        <form
          noValidate
          onSubmit={(e) => void submit(e)}
          className="flex flex-col gap-4"
        >
          {switchable && (
            <SideSwitch label={title} side={side} onChange={switchTo} />
          )}
          {searchBuy && noAccount ? (
            <Alert tone="info">
              <Trans
                i18nKey="investments.form.noAccount"
                components={{
                  accounts: <AccountsLink />,
                }}
              />
            </Alert>
          ) : mode === "trade" &&
            side === "sell" &&
            (searching || !sellPick) ? (
            <HeldSearch
              label={t("investments.search.sellLabel")}
              lines={toSell}
              inputRef={searchRef}
              error={errors.listing}
              onPick={pickHeld}
              onEdit={() => setErrors((x) => ({ ...x, listing: undefined }))}
            />
          ) : mode === "trade" && side === "sell" ? (
            sellPick && (
              <PickedListing
                listing={sellPick.instrument}
                line={sellPick}
                onChange={change}
              />
            )
          ) : searchBuy && (searching || !picked) ? (
            <ListingSearch
              label={t("investments.search.label")}
              initialQuery={query}
              inputRef={searchRef}
              error={errors.listing}
              heldOf={(l) => lines.find((x) => sameListing(x, l))}
              onPick={pick}
              onEdit={() => setErrors((x) => ({ ...x, listing: undefined }))}
            />
          ) : (
            picked && (
              <PickedListing listing={picked} line={line} onChange={change} />
            )
          )}
          {fields && (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  ref={unitsRef}
                  label={t("investments.form.units")}
                  hint={
                    ctx.held && (
                      <Trans
                        i18nKey="investments.form.heldHint"
                        values={{
                          units: ctx.held.label,
                          account: ctx.held.account,
                        }}
                        components={{ units: <Sensitive /> }}
                      />
                    )
                  }
                  error={errors.units}
                  inputMode="decimal"
                  autoComplete="off"
                  className="text-right tabular-nums"
                  value={values.units}
                  onChange={(e) => set("units")(e.target.value)}
                  onBlur={blur("units")}
                />
                <Input
                  ref={dayRef}
                  type="date"
                  label={t("investments.form.date")}
                  hint={!line ? t("investments.form.dayHint") : undefined}
                  max={today}
                  error={errors.day}
                  value={values.day}
                  onChange={(e) => set("day")(e.target.value)}
                  onBlur={blur("day")}
                />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  ref={priceRef}
                  label={t("investments.form.price", { currency })}
                  hint={t(
                    type === "sell"
                      ? "investments.form.priceHintSold"
                      : "investments.form.priceHintBuy",
                  )}
                  error={errors.price}
                  inputMode="decimal"
                  autoComplete="off"
                  className="text-right tabular-nums"
                  value={values.price}
                  onChange={(e) => set("price")(e.target.value)}
                  onBlur={blur("price")}
                />
                <Input
                  ref={feesRef}
                  label={t("investments.form.fees", { currency })}
                  error={errors.fees}
                  inputMode="decimal"
                  autoComplete="off"
                  className="text-right tabular-nums"
                  value={values.fees}
                  onChange={(e) => set("fees")(e.target.value)}
                  onBlur={blur("fees")}
                />
              </div>
              {(!line || held.length > 1 || others.length > 0) && account && (
                <AccountField
                  label={where}
                  choices={choices}
                  others={others}
                  value={account.id}
                  onChange={setChosen}
                  hint={
                    !line ? (
                      <Trans
                        i18nKey={
                          offered.length > 1
                            ? "investments.form.addAccountHint"
                            : "investments.form.addAccountHintOne"
                        }
                        components={{
                          accounts: <AccountsLink />,
                        }}
                      />
                    ) : held.length > 1 ? (
                      t(
                        type === "sell"
                          ? "investments.form.whereHintSold"
                          : "investments.form.whereHint",
                        { count: held.length },
                      )
                    ) : undefined
                  }
                />
              )}
            </>
          )}
          {failure && (
            <Alert tone="danger" role="alert">
              {failure}
            </Alert>
          )}
          <DialogActions lead={summary || undefined}>
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              {t("common.cancel")}
            </Button>
            {!(searchBuy && noAccount) && (
              <Button
                type="submit"
                loading={busy}
                aria-describedby={summary ? summaryId : undefined}
              >
                {t("common.save")}
              </Button>
            )}
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}

/** Admin → Accounts, where an account to record holdings in is added. */
function AccountsLink({ children }: { children?: ReactNode }) {
  return (
    <AppLink to="/admin/accounts" className="link">
      {children}
    </AppLink>
  );
}

/**
 * Trade's Buy | Sell, ManualEntryDialog's direction toggle: both in view, one tap apart,
 * pressed state by fill and ring, not colour alone. Buy first, the common path.
 */
function SideSwitch({
  label,
  side,
  onChange,
}: {
  label: string;
  side: Side;
  onChange: (side: Side) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="group"
      aria-label={label}
      className="flex h-10 gap-0.5 rounded-md border border-border bg-surface-subtle p-0.5"
    >
      {(["buy", "sell"] as const).map((s) => (
        <button
          key={s}
          type="button"
          aria-pressed={side === s}
          onClick={() => onChange(s)}
          className={`flex flex-1 items-center justify-center whitespace-nowrap rounded-[calc(var(--radius-md)-3px)] px-3 text-sm text-text transition-colors ${side === s ? "bg-surface font-medium shadow-sm ring-1 ring-border" : "hover:bg-surface/60"}`}
        >
          {t(`investments.dialog.side.${s}`)}
        </button>
      ))}
    </div>
  );
}
