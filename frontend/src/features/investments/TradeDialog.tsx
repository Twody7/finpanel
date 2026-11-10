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
import {
  isWallet,
  useAccounts,
  type Account,
} from "@/features/accounts/useAccounts";
import { todayIso } from "@/features/expenses/month";
import { useLocale } from "@/features/household/useLocale";
import { useActiveChildren, type Child } from "@/features/children/api";
import { compareUnits } from "./entryForm";
import { displayLocale } from "@/shared/format";
import { errorMessage } from "@/shared/api/errorMessage";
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
  checkChildUnits,
  checkTradeField,
  childrenSum,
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
import { useOwner, type Owner } from "./owner";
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
  const owner = useOwner();
  const accounts = useAccounts();
  if (accounts.isError)
    return (
      <AccountsFailed
        title={titleOf(props.mode, props.line, owner, t)}
        error={accounts.error}
        onClose={props.onClose}
      />
    );
  if (!accounts.data) return null;
  return <TradeForm {...props} accounts={accounts.data} />;
}

/** "Buy GIX", and on a child's page "Buy GIX · Mira": whose units change, said up front. */
function titleOf(
  mode: Mode,
  given: Line | undefined,
  owner: Owner | undefined,
  t: ReturnType<typeof useTranslation>["t"],
) {
  const title =
    given && mode !== "trade"
      ? t(`investments.dialog.title.${mode}`, {
          symbol: given.instrument.symbol,
        })
      : t("investments.dialog.title.trade");
  return owner
    ? t("investments.dialog.titleFor", { title, name: owner.name })
    : title;
}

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
  // A child's page: every entry is that child's. The household's: a buy may give children
  // some of its units (the "For <name>" fields).
  const owner = useOwner();
  const activeChildren = useActiveChildren();
  // The lines held: one sold out is bought again as a new holding.
  const lines =
    useOverview(owner?.id)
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

  // The listing: a line's own, or the one picked in Trade's search.
  const [picked, setPicked] = useState<Listing | null>(null);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(mode === "trade");
  const [created, setCreated] = useState<Instrument | null>(null);
  const creating = useRef<Promise<Instrument> | null>(null);
  const create = useCreateInstrument();
  const instrument = given?.instrument ?? created;
  // A picked listing already held is a row's Buy in all but the title.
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
  const eligible = eligibleAccounts(accounts, owner?.id, kind);
  const held = line ? lineChoices(line, accounts) : [];
  // A row's Buy on a line held only where nothing is entered by hand (a coin at Kraken): a
  // new holding in any account it can go into, never the exchange's.
  const elsewhere = !!line && !searchBuy && type === "buy" && held.length === 0;
  const choices = line && !elsewhere ? held : eligible.map(accountChoice);
  // A buy from the search of something held may still go to an account that doesn't hold
  // it yet.
  const others =
    searchBuy && line
      ? eligible
          .filter((a) => !held.some((c) => c.id === a.id))
          .map(accountChoice)
      : [];
  // Held in several accounts: the default is where the newest entry went.
  const entries = useEntries(line?.instrument.id ?? "", owner?.id, {
    enabled: held.length > 1,
  });
  const newest = entries.data?.find((e) =>
    held.some((c) => c.id === e.account_id),
  )?.account_id;
  const [chosen, setChosen] = useState<string>();
  // The default once the person starts typing: it never changes under them after that.
  const [kept, setKept] = useState<string>();
  const offered = [...choices, ...others];
  const remembered = !line || elsewhere ? rememberedAccount() : undefined;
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
  // The "For <name>" fields, by child id: kept across Buy | Sell like the other figures.
  const [childUnits, setChildUnits] = useState<Record<string, string>>({});
  const [childErrors, setChildErrors] = useState<
    Record<string, string | undefined>
  >({});
  const childRefs = useRef(new Map<string, HTMLInputElement>());
  const childrenHintId = useId();
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<{
    message: string;
    entryIds: string[];
  }>();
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
            owner: owner?.name,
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
    setChildErrors({});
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
    // A new total for Units: the children's figures are checked against it again.
    if (field === "units") recheckChildren();
    if (field !== "day" && !values[field].trim()) return;
    setErrors((x) => ({
      ...x,
      [field]: say(checkTradeField(field, values, ctx)),
    }));
  };

  /** Every child field with a figure, against the Units as they are now. */
  function recheckChildren() {
    setChildErrors(
      Object.fromEntries(
        forChildren
          .filter((c) => childText(c).trim())
          .map((c) => [c.id, say(childCheck(c))]),
      ),
    );
  }

  const setChild = (c: Child) => (text: string) => {
    if (!kept) setKept(accountId);
    setChildUnits((v) => ({ ...v, [c.id]: text }));
    setChildErrors((x) => ({ ...x, [c.id]: undefined }));
  };
  const blurChild = (c: Child) => () => {
    // A "together" error elsewhere follows the figures: a lower figure here can clear it.
    const together = units
      ? t("investments.form.errors.childrenUnitsAbove", {
          units: plain.units(units),
        })
      : undefined;
    setChildErrors((x) => ({
      ...x,
      ...Object.fromEntries(
        forChildren
          .filter((o) => o.id !== c.id && together && x[o.id] === together)
          .map((o) => [o.id, say(childCheck(o))]),
      ),
      ...(childText(c).trim() ? { [c.id]: say(childCheck(c)) } : {}),
    }));
  };

  const units = valueOf(parseNumber(values.units, locale));
  // The household's page, a buy, and children to give units to (UX review §4.1).
  const forChildren = !owner && type === "buy" ? activeChildren : [];
  const childText = (c: Child) => childUnits[c.id] ?? "";
  const childCheck = (c: Child, unitsValue = units) =>
    checkChildUnits(childText(c), {
      locale,
      units: unitsValue,
      label: unitsValue ? plain.units(unitsValue) : "",
      sum: childrenSum(forChildren.map(childText), locale),
    });
  // Each child given units, in the server's order.
  const split = forChildren
    .map((c) => ({
      child: c,
      units: valueOf(parseNumber(childText(c), locale)),
    }))
    .filter(
      (p): p is { child: Child; units: string } =>
        !!p.units && compareUnits(p.units, "0") > 0,
    );
  const childrenOk = forChildren.every((c) => !childCheck(c));
  const price = valueOf(parseNumber(values.price, locale));
  const fees = valueOf(parseNumber(values.fees, locale, FEE_DECIMALS));
  const unitsOk = !checkTradeField("units", values, ctx);
  const complete =
    Object.keys(validateTrade(values, { ...ctx, submit: true })).length === 0 &&
    childrenOk;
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
          ...(owner ? { owner_child_id: owner.id } : {}),
          ...(split.length
            ? {
                children: split.map((p) => ({
                  child_id: p.child.id,
                  units: p.units,
                })),
              }
            : {}),
        }
      : null;
  const preview = useEntryPreview(
    instrument && complete ? bodyFor(instrument.id) : null,
  );
  const showSummary =
    !searching && !!account && !!units && unitsOk && childrenOk && !!symbol;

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
    const childProblems = Object.fromEntries(
      forChildren.map((c) => [c.id, say(childCheck(c))]),
    );
    setChildErrors(childProblems);
    // Reading order: Units, Date, each child, Price, Fees.
    const order = [
      problems.units && unitsRef.current,
      problems.day && dayRef.current,
      ...forChildren.map(
        (c) => childProblems[c.id] && childRefs.current.get(c.id),
      ),
      problems.price && priceRef.current,
      problems.fees && feesRef.current,
    ];
    const first = order.find((el): el is HTMLInputElement => !!el);
    if (first) {
      first.focus();
      return;
    }
    if (!account) return;
    setFailure(undefined);
    setBusy(true);
    try {
      const body = bodyFor((await instrumentNow()).id)!;
      const out = await record.mutateAsync(body);
      if (!line || elsewhere) rememberAccount(account.id);
      done(out);
    } catch (err) {
      const refusal = readRefusal(err, t);
      if (refusal.field === "children" && forChildren[0]) {
        const firstChild = forChildren[0];
        setChildErrors((x) => ({
          ...x,
          [firstChild.id]: t("investments.form.errors.childrenUnitsAbove", {
            units: plain.units(units!),
          }),
        }));
        childRefs.current.get(firstChild.id)?.focus();
      } else if (refusal.field === "units") {
        const figures = {
          units: exactUnits(refusal.held, locale),
          account: account.name,
        };
        setErrors((x) => ({
          ...x,
          units: owner
            ? t("investments.form.errors.unitsAboveHeldChild", {
                ...figures,
                name: owner.name,
              })
            : t("investments.form.errors.unitsAboveHeld", figures),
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
      } else
        setFailure(
          "message" in refusal ? refusal.message : errorMessage(err, t),
        );
    } finally {
      setBusy(false);
    }
  }

  /** What the toast says was saved: whose, and how a shared buy was split. */
  function savedSentence() {
    const figures = {
      units: plain.units(units!),
      symbol,
      date: shortDay(values.day, vocab),
    };
    if (owner)
      return t(
        type === "buy"
          ? "investments.saved.boughtFor"
          : "investments.saved.soldFor",
        { ...figures, name: owner.name },
      );
    if (type === "buy" && split.length)
      return t("investments.saved.boughtSplit", {
        ...figures,
        split: new Intl.ListFormat(i18n.language, { type: "unit" }).format(
          split.map((p) =>
            t("investments.saved.splitPart", {
              units: plain.units(p.units),
              name: p.child.name,
            }),
          ),
        ),
      });
    return t(
      type === "buy" ? "investments.saved.bought" : "investments.saved.sold",
      figures,
    );
  }

  function done(out: Recorded) {
    // A buy shared with children wrote one entry per owner: Undo takes them all back.
    const entryIds = out.entries.map((e) => e.id);
    const cashAt = out.cash
      ? accounts.find((a) => a.id === out.cash!.account_id)
      : undefined;
    const message = [
      savedSentence(),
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
    if (isUpcoming(values.day, new Date())) setSaved({ message, entryIds });
    else {
      toast(message, entryIds);
      onClose();
    }
  }

  const title = titleOf(mode, opened, owner, t);
  const noAccount = offered.length === 0;
  // Before a pick, any account at all will do: a crypto wallet takes a coin, if not a fund.
  const noAccountAtAll =
    eligibleAccounts(accounts, owner?.id, "crypto").length === 0;
  // Nowhere to record anything: the alert stands in for the search.
  const blocked = (searchBuy && noAccountAtAll) || (elsewhere && noAccount);
  // A listing picked that no account takes (a fund, with only crypto wallets): the alert sits
  // under it, and Change picks another.
  const nowhere = !blocked && searchBuy && !!picked && !searching && noAccount;
  const where = t(
    type === "sell" ? "investments.form.soldFrom" : "investments.form.boughtAt",
  );
  // Where it goes, when there is a choice or a new holding to place.
  const showWhere = !line || elsewhere || held.length > 1 || others.length > 0;
  const fields = !searching && (given || picked) && !noAccount;
  const summary = fields && showSummary && account && (
    <TradeSummary
      id={summaryId}
      type={type}
      line={elsewhere ? undefined : line}
      symbol={symbol}
      kind={kind}
      account={account}
      units={units!}
      priced={!!price}
      preview={preview}
      owner={owner}
      split={split.map((p) => ({ name: p.child.name, units: p.units }))}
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
          entryIds={saved.entryIds}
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
          {blocked ? (
            <NoAccount />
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
          {nowhere && <NoAccount />}
          {fields && (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  ref={unitsRef}
                  label={t("investments.form.units")}
                  hint={
                    ctx.held && (
                      <Trans
                        i18nKey={
                          owner
                            ? "investments.form.heldHintChild"
                            : "investments.form.heldHint"
                        }
                        values={{
                          units: ctx.held.label,
                          account: ctx.held.account,
                          name: owner?.name,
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
                  hint={
                    !line || elsewhere
                      ? t("investments.form.dayHint")
                      : undefined
                  }
                  max={today}
                  error={errors.day}
                  value={values.day}
                  onChange={(e) => set("day")(e.target.value)}
                  onBlur={blur("day")}
                />
              </div>
              {forChildren.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <div className="grid gap-4 sm:grid-cols-2">
                    {forChildren.map((c) => {
                      const id = `${childrenHintId}-${c.id}`;
                      const error = childErrors[c.id];
                      return (
                        <Input
                          key={c.id}
                          id={id}
                          ref={(el) => {
                            if (el) childRefs.current.set(c.id, el);
                            else childRefs.current.delete(c.id);
                          }}
                          label={t("investments.form.forChild", {
                            name: c.name,
                          })}
                          error={error}
                          aria-describedby={
                            error
                              ? `${childrenHintId} ${id}-err`
                              : childrenHintId
                          }
                          placeholder="0"
                          inputMode="decimal"
                          autoComplete="off"
                          className="text-right tabular-nums"
                          value={childText(c)}
                          onChange={(e) => setChild(c)(e.target.value)}
                          onBlur={blurChild(c)}
                        />
                      );
                    })}
                  </div>
                  <p id={childrenHintId} className="text-xs text-text-muted">
                    {t("investments.form.childrenHint")}
                  </p>
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  ref={priceRef}
                  label={t("investments.form.price", { currency })}
                  // A wallet holds no money: whatever the price, no cash moves. Follows the
                  // account chosen below.
                  hint={t(
                    account?.account && isWallet(account.account)
                      ? "investments.form.priceHintWallet"
                      : type === "sell"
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
              {showWhere && account && (
                <AccountField
                  label={where}
                  choices={choices}
                  others={others}
                  value={account.id}
                  onChange={setChosen}
                  owner={owner}
                  hint={
                    !line || elsewhere ? (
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
                        `investments.form.${type === "sell" ? "whereHintSold" : "whereHint"}${owner ? "Child" : ""}`,
                        { count: held.length, name: owner?.name },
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
            {!blocked && !nowhere && (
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

/** No account to record it in yet, and which ones to add. */
function NoAccount() {
  return (
    <Alert tone="info">
      <Trans
        i18nKey="investments.form.noAccount"
        components={{
          accounts: <AccountsLink />,
        }}
      />
    </Alert>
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
