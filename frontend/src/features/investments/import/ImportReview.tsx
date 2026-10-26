import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { DialogActions } from "@/features/accounts/DialogActions";
import { ChildMark } from "@/features/children/ChildMark";
import type { Child } from "@/features/children/api";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { displayLocale, formatMoney } from "@/shared/format";
import { Alert } from "@/shared/ui/Alert";
import { Badge } from "@/shared/ui/Badge";
import { Button } from "@/shared/ui/Button";
import { IconButton } from "@/shared/ui/IconButton";
import { InfoTip } from "@/shared/ui/InfoTip";
import { Sensitive } from "@/shared/ui/Sensitive";
import { Switch } from "@/shared/ui/Switch";
import type { Listing } from "../api";
import { compareUnits } from "../entryForm";
import { InstrumentLogo } from "../InstrumentLogo";
import { lineUnits } from "../units";
import {
  useCommitImport,
  type ImportPosition,
  type ImportPreview,
  type ImportResult,
} from "./api";
import { ListingChooser } from "./ListingChooser";
import { LotsList } from "./LotsList";
import {
  cashByDefault,
  commitBody,
  counts,
  duplicates,
  initialChoices,
  lotsOf,
  reviewOrder,
  settled,
  statementLabel,
  unresolved,
  type Choices,
  type Owners,
  type Target,
} from "./reviewState";

/** What the review knows about where the lots go. */
export type Destination = {
  /** "Broker A", or the new account's name. */
  name: string;
  currency: string;
  /** The account is in a child's name: everything in it is theirs. */
  child: Child | null;
  target: Target;
};

// Below 52rem a line takes two rows: the holding and its units, then its notes and buttons
// (a third row for the buttons under 24rem). From 52rem one row in shared columns (subgrid):
// ›, logo, holding, lots, units, buttons.
const LIST =
  "flex flex-col [@container(min-width:52rem)]:grid [@container(min-width:52rem)]:grid-cols-[2rem_1.5rem_minmax(0,1fr)_auto_auto_auto] [@container(min-width:52rem)]:gap-x-3";
const ITEM =
  "flex flex-col border-t border-border [@container(min-width:52rem)]:col-span-full [@container(min-width:52rem)]:grid [@container(min-width:52rem)]:grid-cols-subgrid";
const LINE =
  "grid grid-cols-[2rem_1.5rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2.5 [@container(min-width:52rem)]:col-span-full [@container(min-width:52rem)]:grid-cols-subgrid";
const PANEL = "[@container(min-width:52rem)]:col-span-full";

/**
 * Screen 2 of the import: every line of the statement, those needing a listing first, each
 * with its lots behind ›; the lines that aren't imported; the cash; and Save. Nothing is
 * written before Save, the new account included.
 */
export function ImportReview({
  preview,
  destination,
  activeChildren,
  onUseCurrency,
  onBack,
  onTouched,
  onSaving,
  onDone,
}: {
  preview: ImportPreview;
  destination: Destination;
  activeChildren: Child[];
  /** "Use USD": the account to be created takes the statement's currency. */
  onUseCurrency: (currency: string) => void;
  onBack: () => void;
  onTouched: () => void;
  onSaving: (saving: boolean) => void;
  onDone: (result: ImportResult, skipped: string[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const vocab = displayLocale(i18n.language, locale);
  const ids = useId();
  const commit = useCommitImport();
  const [choices, setChoices] = useState<Choices>(() =>
    initialChoices(preview),
  );
  // Sorted once: a choice never moves a line under the pointer.
  const [order] = useState(() =>
    reviewOrder(preview, initialChoices(preview), i18n.language),
  );
  const [owners, setOwners] = useState<Owners>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [chooser, setChooser] = useState<string | null>(null);
  const [cash, setCash] = useState(() => cashByDefault(preview));
  const [tried, setTried] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<{
    message: string;
    key: string | null;
    count: number;
  } | null>(null);
  const chooseRefs = useRef(new Map<string, HTMLButtonElement>());
  const rowRefs = useRef(new Map<string, HTMLLIElement>());

  const pickers = !destination.child && activeChildren.length > 0;
  const same = duplicates(order, choices);
  const open = unresolved(order, choices);
  const isNew = "newAccount" in destination.target;
  // What the preview says about the account, only for the listings it was worked out for.
  const shown = settled(preview, choices, isNew);
  const tally = counts(shown, choices);
  const statementCurrency = preview.account_currency;
  const cashMatches = statementCurrency === destination.currency;

  const touch = () => onTouched();
  const choose = (key: string, patch: Partial<Choices[string]>) => {
    setChoices((c) => ({ ...c, [key]: { ...c[key]!, ...patch } }));
    setRefused(null);
    touch();
  };
  // Back to the row's button once the panel has gone (its label may have changed with it).
  const [refocus, setRefocus] = useState<string | null>(null);
  useEffect(() => {
    if (!refocus) return;
    chooseRefs.current.get(refocus)?.focus();
    setRefocus(null);
  }, [refocus]);
  const closeChooser = (key: string) => {
    setChooser(null);
    setRefocus(key);
  };

  async function save() {
    setTried(true);
    if (open.length) {
      chooseRefs.current.get(open[0]!)?.focus();
      return;
    }
    setRefused(null);
    setSaving(true);
    onSaving(true);
    try {
      const out = await commit.mutateAsync(
        commitBody(
          shown,
          choices,
          pickers ? owners : {},
          destination.target,
          cash && cashMatches,
        ),
      );
      const skippedNames = [
        ...order
          .filter((p) => choices[p.key]?.skipped)
          .map((p) => statementLabel(p)),
        ...preview.skipped.map((s) => s.name),
      ];
      onDone(out, skippedNames);
    } catch (e) {
      const message = errorMessage(e, t);
      // A refusal naming a holding ("ALPW would go below zero…") points at its line too.
      const key =
        order.find((p) => {
          const l = choices[p.key]?.listing;
          return (
            !choices[p.key]?.skipped &&
            !!l &&
            new RegExp(`(^|\\s)${escape(l.symbol)}(\\s|:|$)`).test(message)
          );
        })?.key ?? null;
      setRefused((r) => ({ message, key, count: (r?.count ?? 0) + 1 }));
      if (key) rowRefs.current.get(key)?.scrollIntoView?.({ block: "nearest" });
      setSaving(false);
      onSaving(false);
    }
  }

  const dates =
    preview.start_day && preview.end_day
      ? formatRange(preview.start_day, preview.end_day, vocab)
      : null;
  const brokerName = t(`investments.import.${preview.broker}`);

  // The footer's fragments: lines, new lots, skipped, and what still needs a choice.
  const leadParts =
    tally.lots === 0 && tally.gaps === 0 && tally.already > 0
      ? [t("investments.import.lead.nothingNew", { count: tally.already })]
      : [
          tally.holdings > 0 &&
            t("investments.import.lead.holdings", { count: tally.holdings }),
          tally.lots > 0 && t("investments.import.lots", { count: tally.lots }),
          tally.skipped > 0 &&
            t("investments.import.lead.skipped", { count: tally.skipped }),
        ].filter((x): x is string => !!x);
  const refusedRow = refused?.key
    ? order.find((p) => p.key === refused.key)
    : undefined;
  // Only starting units (the household's) can leave a child's sale short: a line short of
  // units the other way has a refusal of its own.
  const refusedChild =
    !!refusedRow &&
    lotsOf(shown, refusedRow.key).some((l) => !!owners[l.key]) &&
    compareUnits(
      shown.reconciliation.find((r) => r.key === refusedRow.key)?.gap ?? "0",
      "0",
    ) > 0;

  return (
    <>
      <p className="-mt-3 flex min-w-0 items-center gap-2 text-sm text-text-muted">
        {destination.child && <ChildMark name={destination.child.name} />}
        <span className="min-w-0">
          {[
            brokerName,
            // A new account named after its broker reads "DEGIRO · new account", never
            // "DEGIRO · DEGIRO".
            isNew && destination.name === brokerName
              ? t("investments.import.newAccountShort")
              : destination.name,
            dates && t("investments.import.range", { dates }),
            destination.child &&
              t("investments.import.inName", { name: destination.child.name }),
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </p>
      <fieldset disabled={saving} className="flex min-w-0 flex-col gap-4">
        <div className="[container-type:inline-size]">
          <ul className={LIST}>
            <li
              aria-hidden="true"
              className="hidden pb-2 text-xs font-medium text-text-muted [@container(min-width:52rem)]:col-span-full [@container(min-width:52rem)]:grid [@container(min-width:52rem)]:grid-cols-subgrid"
            >
              <span className="col-start-3">
                {t("investments.import.columns.holding")}
              </span>
              <span className="text-right">
                {t("investments.import.columns.lots")}
              </span>
              <span className="text-right">
                {t("investments.import.columns.units")}
              </span>
            </li>
            {order.map((line) => {
              const p = shown.positions.find((q) => q.key === line.key) ?? line;
              const choice = choices[p.key]!;
              const lots = lotsOf(shown, p.key);
              const recon = shown.reconciliation.find((r) => r.key === p.key);
              const isOpen = expanded.has(p.key);
              const lotsId = `${ids}-lots-${p.key}`;
              // The statement's own ticker names the line's buttons: two lines may share a
              // listing for a while, never a ticker.
              const label = statementLabel(p);
              return (
                <li
                  key={p.key}
                  ref={(el) => {
                    if (el) rowRefs.current.set(p.key, el);
                    else rowRefs.current.delete(p.key);
                  }}
                  className={ITEM}
                >
                  <PositionLine
                    position={p}
                    listing={choice.listing}
                    skipped={choice.skipped}
                    lotCount={lots.filter((l) => !l.already).length}
                    alreadyCount={lots.filter((l) => l.already).length}
                    hasRows={
                      lots.length > 0 ||
                      (!!recon && compareUnits(recon.gap, "0") !== 0)
                    }
                    gap={recon}
                    expanded={isOpen}
                    lotsId={lotsId}
                    status={
                      choice.skipped
                        ? { tone: "skipped" }
                        : refused?.key === p.key
                          ? { tone: "danger", text: refused.message }
                          : p.key in same
                            ? {
                                tone: "danger",
                                text: t("investments.import.sameListing", {
                                  symbol: same[p.key],
                                }),
                              }
                            : !choice.listing
                              ? {
                                  tone: "warning",
                                  text: p.candidates.length
                                    ? t("investments.import.matches", {
                                        count: p.candidates.length,
                                      })
                                    : t("investments.import.noMatch"),
                                }
                              : null
                    }
                    chooseRef={(el) => {
                      if (el) chooseRefs.current.set(p.key, el);
                      else chooseRefs.current.delete(p.key);
                    }}
                    onToggle={() =>
                      setExpanded((s) => {
                        const n = new Set(s);
                        if (n.has(p.key)) n.delete(p.key);
                        else n.add(p.key);
                        return n;
                      })
                    }
                    onChoose={() =>
                      setChooser((c) => (c === p.key ? null : p.key))
                    }
                    onSkip={() => {
                      // Skipping closes the line's chooser.
                      if (chooser === p.key && !choice.skipped)
                        setChooser(null);
                      choose(p.key, { skipped: !choice.skipped });
                    }}
                    label={label}
                  />
                  {chooser === p.key && (
                    <div className={PANEL}>
                      <ListingChooser
                        position={p}
                        choice={choice}
                        onCancel={() => closeChooser(p.key)}
                        onUse={(listing: Listing, found: Listing[]) => {
                          // A skipped line given a listing is included again.
                          choose(p.key, { listing, found, skipped: false });
                          closeChooser(p.key);
                        }}
                      />
                    </div>
                  )}
                  {isOpen && (
                    <div className={PANEL}>
                      <LotsList
                        id={lotsId}
                        preview={shown}
                        position={p}
                        lots={lots}
                        listing={choice.listing}
                        pickers={pickers}
                        children={activeChildren}
                        accountChild={destination.child}
                        owners={owners}
                        onOwner={(key, child) => {
                          setOwners((o) => ({ ...o, [key]: child }));
                          setRefused(null);
                          touch();
                        }}
                        onOwnerAll={(child) => {
                          setOwners((o) => ({
                            ...o,
                            ...Object.fromEntries(
                              lots
                                .filter((l) => !l.already)
                                .map((l) => [l.key, child]),
                            ),
                          }));
                          setRefused(null);
                          touch();
                        }}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        {preview.skipped.length > 0 && (
          <details className="group text-sm">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 font-medium text-text [&::-webkit-details-marker]:hidden">
              <ChevronRight
                aria-hidden="true"
                className="h-4 w-4 text-text-muted transition-transform group-open:rotate-90"
              />
              {t("investments.import.notImported", {
                count: preview.skipped.length,
              })}
            </summary>
            <ul className="mt-2 flex flex-col gap-1 pl-6 text-text-muted">
              {preview.skipped.map((s, i) => (
                <li key={`${s.name}-${i}`}>
                  {s.name} · {s.reason}
                </li>
              ))}
            </ul>
          </details>
        )}

        {preview.cash !== null && (
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-md border border-border px-4 py-3">
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="font-medium text-text">
                {t("investments.import.cash.label")}
              </span>
              <span className="tabular-nums text-text">
                <Sensitive>
                  {cash && cashMatches
                    ? `${formatMoney(isNew ? "0" : (preview.cash_before ?? "0"), destination.currency, locale)} → ${formatMoney(preview.cash, statementCurrency, locale)}`
                    : t("investments.import.cash.stays", {
                        before: formatMoney(
                          isNew ? "0" : (preview.cash_before ?? "0"),
                          destination.currency,
                          locale,
                        ),
                      })}
                </Sensitive>
              </span>
              {!cashMatches && (
                <span className="text-xs text-text-muted">
                  {isNew
                    ? t("investments.import.cash.mismatchNew", {
                        statement: statementCurrency,
                        account: destination.currency,
                      })
                    : t("investments.import.cash.mismatch", {
                        statement: statementCurrency,
                        name: destination.name,
                        account: destination.currency,
                      })}
                </span>
              )}
              {!cashMatches && isNew && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    onUseCurrency(statementCurrency);
                    touch();
                  }}
                >
                  {t("investments.import.cash.use", {
                    currency: statementCurrency,
                  })}
                </Button>
              )}
            </div>
            <Switch
              label={t("investments.import.cash.set")}
              checked={cash && cashMatches}
              disabled={!cashMatches}
              onChange={(on) => {
                setCash(on);
                touch();
              }}
            />
          </div>
        )}
      </fieldset>

      <DialogActions
        inset="lg"
        lead={
          <div className="flex flex-col gap-2">
            {refused && (
              <Alert key={refused.count} tone="danger" role="alert">
                {refused.message}
                {refusedChild && (
                  <span className="mt-1 block text-xs text-text-muted">
                    {t("investments.import.errors.beforeRange")}
                  </span>
                )}
              </Alert>
            )}
            <p aria-live="polite" className="text-sm">
              {tried && open.length > 0 ? (
                <span className="text-danger">
                  {t("investments.import.errors.unresolved", {
                    count: open.length,
                  })}
                </span>
              ) : (
                <span className="text-text-muted">
                  {leadParts.join(" · ")}
                  {open.length > 0 && (
                    <>
                      {leadParts.length > 0 && " · "}
                      <span className="text-warning">
                        {t("investments.import.lead.toChoose", {
                          count: open.length,
                        })}
                      </span>
                    </>
                  )}
                </span>
              )}
            </p>
          </div>
        }
      >
        <Button
          variant="secondary"
          className="mr-auto"
          icon={<ArrowLeft aria-hidden="true" className="h-4 w-4" />}
          disabled={saving}
          onClick={onBack}
        >
          {t("common.back")}
        </Button>
        <Button loading={saving} onClick={() => void save()}>
          {t("investments.import.save")}
        </Button>
      </DialogActions>
    </>
  );
}

type Status =
  { tone: "skipped" } | { tone: "warning" | "danger"; text: string } | null;

/**
 * One line of the statement: ›, its logo, the listing chosen (or the statement's own ticker
 * and name until then), its new lots and the units the account will hold, a line of notes
 * (or its status), and Choose|Change then Skip|Include.
 */
function PositionLine({
  position,
  listing,
  skipped,
  lotCount,
  alreadyCount,
  hasRows,
  gap,
  expanded,
  lotsId,
  status,
  chooseRef,
  onToggle,
  onChoose,
  onSkip,
  label,
}: {
  position: ImportPosition;
  listing: Listing | null;
  skipped: boolean;
  lotCount: number;
  alreadyCount: number;
  hasRows: boolean;
  gap: ImportPreview["reconciliation"][number] | undefined;
  expanded: boolean;
  lotsId: string;
  status: Status;
  chooseRef: (el: HTMLButtonElement | null) => void;
  onToggle: () => void;
  onChoose: () => void;
  onSkip: () => void;
  label: string;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const kind = listing?.kind ?? position.kind ?? "other";
  const units = (u: string) => lineUnits(u, kind, locale);
  const gapSign = gap ? compareUnits(gap.gap, "0") : 0;
  const held = compareUnits(position.already_units, "0") > 0;
  const notes = [
    gapSign !== 0 && gap && (
      <span key="gap" className="inline-flex items-center gap-0.5">
        <span>
          {t(
            gapSign > 0
              ? "investments.import.starting"
              : "investments.import.edited",
            { units: units(gap.gap) },
          )}
        </span>
        <InfoTip
          label={t("investments.import.gapLabel")}
          tip={
            compareUnits(gap.held_units, "0") > 0
              ? t("investments.import.gapTipHeld", {
                  statement: units(gap.statement_units),
                  held: units(gap.held_units),
                  lots: units(gap.lots_units),
                })
              : t("investments.import.gapTip", {
                  statement: units(gap.statement_units),
                  lots: units(gap.lots_units),
                })
          }
        />
      </span>
    ),
    held && (
      <span key="held">
        {t("investments.import.heldHere", {
          units: units(position.already_units),
        })}
      </span>
    ),
    alreadyCount > 0 && (
      <span key="already">
        {t("investments.import.already", { count: alreadyCount })}
      </span>
    ),
  ].filter(Boolean);
  // Before a choice: the statement's own ticker and name (DEGIRO has no ticker: its name,
  // then its ISIN).
  const name = listing
    ? [
        listing.name,
        listing.kind === "crypto" ? null : listing.exchange_name,
        listing.currency,
      ]
        .filter(Boolean)
        .join(" · ")
    : position.symbol
      ? position.name
      : (position.isin ?? "");
  const shown = listing?.symbol ?? label;
  const title = [shown, name].filter(Boolean).join(" · ");
  const muted = skipped ? "text-text-muted" : "text-text";

  return (
    <div className={LINE}>
      <div className="col-start-1 row-start-1">
        {hasRows && (
          <IconButton
            size="sm"
            label={
              expanded
                ? t("investments.import.hideLots", { symbol: label })
                : t("investments.import.showLots", {
                    count: lotCount + alreadyCount,
                    symbol: label,
                  })
            }
            aria-expanded={expanded}
            aria-controls={expanded ? lotsId : undefined}
            onClick={onToggle}
            icon={
              <ChevronRight
                aria-hidden="true"
                className={`h-4 w-4 transition-transform ${expanded ? "rotate-90" : ""}`}
              />
            }
          />
        )}
      </div>
      <div className="col-start-2 row-start-1 flex">
        {/* Before a choice: a "?" in the letter badge's place. */}
        <InstrumentLogo
          instrument={listing ?? { symbol: "?", name: "?" }}
          size="sm"
        />
      </div>
      <div
        className={`col-start-3 row-start-1 min-w-0 truncate text-sm ${muted}`}
        title={title}
      >
        <span className="font-medium">{shown}</span>
        {name && <span className="text-text-muted"> · {name}</span>}
      </div>
      <div
        className={`hidden text-right text-sm tabular-nums [@container(min-width:52rem)]:col-start-4 [@container(min-width:52rem)]:row-start-1 [@container(min-width:52rem)]:block ${muted}`}
      >
        {lotCount}
      </div>
      <div
        className={`col-start-4 row-start-1 min-w-[4rem] text-right text-sm tabular-nums [@container(min-width:52rem)]:col-start-5 ${muted}`}
      >
        <Sensitive>{units(position.units)}</Sensitive>
      </div>
      <div className="col-span-2 col-start-2 row-start-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted [@container(min-width:52rem)]:col-span-1 [@container(min-width:52rem)]:col-start-3">
        {status?.tone === "skipped" ? (
          <Badge>{t("investments.import.skipped")}</Badge>
        ) : status?.tone === "warning" ? (
          <Badge tone="warning">{status.text}</Badge>
        ) : status?.tone === "danger" ? (
          <span className="text-danger">{status.text}</span>
        ) : (
          notes
        )}
        <span className="[@container(min-width:52rem)]:hidden">
          {notes.length > 0 || status ? " · " : ""}
          {t("investments.import.lots", { count: lotCount })}
        </span>
      </div>
      <div className="col-span-4 col-start-1 row-start-3 flex justify-end gap-2 [@container(min-width:24rem)]:col-span-1 [@container(min-width:24rem)]:col-start-4 [@container(min-width:24rem)]:row-start-2 [@container(min-width:52rem)]:col-start-6 [@container(min-width:52rem)]:row-span-2 [@container(min-width:52rem)]:row-start-1">
        <Button
          ref={chooseRef}
          variant="secondary"
          size="sm"
          aria-label={
            listing
              ? t("investments.import.changeFor", { symbol: label })
              : t("investments.import.chooseFor", { symbol: label })
          }
          onClick={onChoose}
        >
          {listing
            ? t("investments.import.change")
            : t("investments.import.chooseListing")}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          aria-label={
            skipped
              ? t("investments.import.includeFor", { symbol: label })
              : t("investments.import.skipFor", { symbol: label })
          }
          onClick={onSkip}
        >
          {skipped
            ? t("investments.import.include")
            : t("investments.import.skip")}
        </Button>
      </div>
    </div>
  );
}

/** "1 Jan – 24 Oct 2026": a statement's range, its days in UTC so they never slip. */
function formatRange(from: string, to: string, vocab: string) {
  const at = (d: string) => {
    const [y, m, day] = d.split("-").map(Number);
    return new Date(Date.UTC(y!, m! - 1, day!));
  };
  return new Intl.DateTimeFormat(vocab, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).formatRange(at(from), at(to));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
