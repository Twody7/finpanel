import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { Trans, useTranslation } from "react-i18next";
import { useDebounced } from "@/features/expenses/useDebounced";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { Badge } from "@/shared/ui/Badge";
import { Button, Spinner } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Sensitive } from "@/shared/ui/Sensitive";
import { compare } from "@/shared/decimal";
import { useSearch, type Line, type Listing } from "./api";
import { useOwner } from "./owner";
import { InstrumentLogo } from "./InstrumentLogo";
import { formatPrice, lineUnits } from "./units";

/** An option in a results list, and the active one (an inset bar, not colour alone). */
const OPTION = "relative flex cursor-pointer items-start gap-3 px-3 py-2";
const OPTION_ACTIVE =
  "bg-surface-subtle before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-primary";
const LISTBOX =
  "max-h-[19rem] divide-y divide-border overflow-y-auto rounded-md border border-border [scrollbar-gutter:stable]";

/** The API needs two characters; fewer asks nothing. */
const MIN_QUERY = 2;
/** The sources are rate-limited: one request once typing pauses. */
const DEBOUNCE_MS = 300;

/**
 * Whether a line is this listing: the same symbol on the same market, in the same currency,
 * and for a coin the same CoinGecko id, as two coins can share a ticker. A coin without an id
 * on either side is never matched.
 */
export const sameListing = (line: Line, l: Listing) =>
  line.instrument.kind === l.kind &&
  line.instrument.symbol === l.symbol &&
  line.instrument.exchange === l.exchange &&
  line.instrument.currency === l.currency &&
  (l.kind !== "crypto" ||
    (!!l.coingecko_id && line.instrument.coingecko_id === l.coingecko_id));

/** What a listing or an instrument shows of itself in the dialog. */
type Shown = Pick<
  Listing,
  "kind" | "name" | "symbol" | "exchange_name" | "currency" | "isin"
>;

/** "Amsterdam · EUR · IE00B3RBWM25": where it trades, its currency, and its ISIN when known. */
const whereLabel = (l: Shown) =>
  [l.exchange_name, l.currency, l.isin].filter(Boolean).join(" · ");

/**
 * Find a listing by name, ticker or ISIN (UX review §2.4): a combobox over a listbox, with
 * arrows, Home/End and Enter to pick, and Escape closing the list before the dialog. Listings
 * already held come first and say how much. Results stay until new ones arrive.
 */
export function ListingSearch({
  label,
  initialQuery = "",
  inputRef,
  error,
  heldOf,
  onPick,
  onEdit,
  askOnEdit = false,
  coins = true,
  coinsOnly = false,
}: {
  label: string;
  initialQuery?: string;
  /**
   * The initial query is a suggestion, not something the person typed: nothing is asked of
   * the sources until they edit it or press Enter (the broker import prefills a line's ISIN or
   * name, and only what the person searches leaves finpanel).
   */
  askOnEdit?: boolean;
  /** False: exchange listings only, and only Yahoo Finance is asked (the broker import). */
  coins?: boolean;
  /** Coins alone: what a crypto wallet's holding may move to (Change market). */
  coinsOnly?: boolean;
  inputRef: RefObject<HTMLInputElement>;
  /** Save pressed before a pick. */
  error?: string;
  /** The line holding a listing, if any: it goes first and says "You hold N". */
  heldOf?: (l: Listing) => Line | undefined;
  onPick: (listing: Listing, query: string) => void;
  /** The person typed: a Save error about the pick no longer applies. */
  onEdit?: () => void;
}) {
  const { t } = useTranslation();
  // A child's page says whose units these are.
  const owner = useOwner();
  const locale = useLocale();
  const listboxId = useId();
  const [query, setQuery] = useState(initialQuery);
  const [open, setOpen] = useState(true);
  const [active, setActive] = useState(-1);
  const [armed, setArmed] = useState(!askOnEdit || !initialQuery);
  const typed = query.trim();
  const asked = useDebounced(typed, DEBOUNCE_MS);
  const search = useSearch(armed ? asked : "", coins);
  const ready = armed && typed.length >= MIN_QUERY && asked.length >= MIN_QUERY;
  const held = (l: Listing) => heldOf?.(l);
  const results = ready
    ? [...(search.data ?? [])]
        .filter((l) => !coinsOnly || l.kind === "crypto")
        .sort((a, b) => Number(!!held(b)) - Number(!!held(a)))
    : [];
  const shown = open && results.length > 0;
  const answered = ready && search.isSuccess && !search.isPlaceholderData;
  const nothing = answered && results.length === 0;
  const searching = ready && search.isFetching;
  const failure =
    ready && search.isError && !search.isFetching
      ? isApiError(search.error) && search.error.status === 429
        ? t("investments.search.busy")
        : errorMessage(search.error, t)
      : undefined;
  const status = searching
    ? t("investments.search.searching")
    : answered
      ? results.length
        ? t("investments.search.results", { count: results.length })
        : t("investments.search.none")
      : "";
  const optionId = (i: number) => `${listboxId}-${i}`;

  // Whether results are hidden below the list's edge: then a fade says so, as an overlay
  // scrollbar (macOS) takes no room and shows nothing until the list is scrolled.
  const listRef = useRef<HTMLUListElement>(null);
  const [more, setMore] = useState(false);
  const measure = () => {
    const el = listRef.current;
    setMore(!!el && el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  };
  useLayoutEffect(measure, [shown, results.length]);

  function pick(l: Listing) {
    onPick(l, query);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const n = results.length;
    const move = (to: number) => {
      e.preventDefault();
      setOpen(true);
      setActive(((to % n) + n) % n);
    };
    switch (e.key) {
      case "ArrowDown":
        if (n) move(shown ? active + 1 : 0);
        return;
      case "ArrowUp":
        if (n) move(shown ? (active < 0 ? n - 1 : active - 1) : n - 1);
        return;
      case "Home":
        if (shown) move(0);
        return;
      case "End":
        if (shown) move(n - 1);
        return;
      case "Enter":
        // A suggested query is asked on Enter.
        if (!armed) {
          e.preventDefault();
          setArmed(true);
          return;
        }
        // Enter picks; with the list open and nothing active it does nothing, rather than
        // submit a form that has no listing yet.
        if (!shown) return;
        e.preventDefault();
        if (active >= 0) pick(results[active]!);
        return;
      case "Escape":
        // The list first: a second Escape closes the dialog.
        if (!shown) return;
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        setActive(-1);
        return;
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Input
        ref={inputRef}
        label={label}
        hint={
          !typed
            ? t("investments.search.hint")
            : armed
              ? undefined
              : t("investments.import.chooser.searchHint")
        }
        error={error ?? failure}
        role="combobox"
        aria-expanded={shown}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-activedescendant={
          shown && active >= 0 ? optionId(active) : undefined
        }
        autoComplete="off"
        spellCheck={false}
        className="w-full pr-9"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setArmed(true);
          setOpen(true);
          setActive(-1);
          onEdit?.();
        }}
        onKeyDown={onKeyDown}
        // Always there, so the field never remounts (and loses focus) as the spinner comes
        // and goes.
        endAdornment={
          <span
            aria-hidden="true"
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-text-muted"
          >
            {searching && <Spinner />}
          </span>
        }
      />
      {/* A count, said once it changes; never the results themselves. */}
      <span aria-live="polite" className="sr-only">
        {status}
      </span>
      {shown && (
        <>
          <div className="relative">
            <ul
              ref={listRef}
              role="listbox"
              id={listboxId}
              aria-label={label}
              onScroll={measure}
              // Ends mid-item, so more results are visibly there; the scrollbar stays.
              className={LISTBOX}
            >
              {results.map((l, i) => {
                const line = held(l);
                return (
                  <li
                    key={`${l.kind}|${l.symbol}|${l.exchange}|${l.currency}|${l.coingecko_id ?? ""}|${i}`}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === active}
                    // Keep focus in the field: the pick moves it on.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(l)}
                    className={`${OPTION} ${i === active ? OPTION_ACTIVE : "hover:bg-surface-subtle/60"}`}
                  >
                    {/* Held: its logo; not held yet: its letter, as it has none yet. */}
                    <InstrumentLogo
                      instrument={line?.instrument ?? l}
                      size="sm"
                    />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="text-sm font-medium text-text">
                          {l.name} · {l.symbol}
                        </span>
                        <Badge>{t(`investments.kind.${l.kind}`)}</Badge>
                      </span>
                      <span className="text-xs text-text-muted">
                        {whereLabel(l)}
                        {line && (
                          <>
                            {" · "}
                            <Trans
                              i18nKey={
                                owner
                                  ? "investments.search.youHoldChild"
                                  : "investments.search.youHold"
                              }
                              values={{
                                name: owner?.name,
                                units: lineUnits(
                                  line.units,
                                  line.instrument.kind,
                                  locale,
                                ),
                              }}
                              components={{ units: <Sensitive /> }}
                            />
                          </>
                        )}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
            {more && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-px bottom-px h-12 rounded-b-md bg-gradient-to-t from-surface to-transparent"
              />
            )}
          </div>
          <p className="text-xs text-text-muted">
            {t("investments.search.pickHint")}
          </p>
        </>
      )}
      {nothing && (
        <p className="text-sm text-text-muted">
          {t("investments.search.empty", { query: asked })}
        </p>
      )}
    </div>
  );
}

/**
 * The listing picked, in the search's place: its logo, name · symbol and its kind, where it
 * trades, what is held of it when it is, and Change to search again.
 */
export function PickedListing({
  listing,
  line,
  onChange,
}: {
  listing: Shown;
  line?: Line;
  onChange: () => void;
}) {
  const { t } = useTranslation();
  // A child's page says whose units these are.
  const owner = useOwner();
  const locale = useLocale();
  return (
    <div className="flex items-start justify-between gap-3 rounded-md bg-surface-subtle px-3 py-2.5">
      <div className="flex min-w-0 items-start gap-3">
        <InstrumentLogo instrument={line?.instrument ?? listing} size="md" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-medium text-text">
              {listing.name} · {listing.symbol}
            </span>
            <Badge>{t(`investments.kind.${listing.kind}`)}</Badge>
          </span>
          <span className="text-xs text-text-muted">{whereLabel(listing)}</span>
          {line && (
            <span className="text-xs text-text-muted">
              <Trans
                i18nKey={
                  owner
                    ? "investments.dialog.youHoldChild"
                    : "investments.dialog.youHold"
                }
                values={{
                  name: owner?.name,
                  units: lineUnits(line.units, line.instrument.kind, locale),
                }}
                components={{ units: <Sensitive /> }}
              />
              {line.price &&
                ` · ${t("investments.dialog.today", {
                  price: formatPrice(
                    line.price.amount,
                    line.price.currency,
                    locale,
                  ),
                })}`}
            </span>
          )}
        </div>
      </div>
      <Button variant="secondary" size="sm" onClick={onChange}>
        {t("investments.search.change")}
      </Button>
    </div>
  );
}

/** Sell's order: the largest holding first, never-priced ones last, each by name. */
export const sellOrder = (a: Line, b: Line) =>
  (a.value === null ? 1 : 0) - (b.value === null ? 1 : 0) ||
  (a.value !== null && b.value !== null ? compare(b.value, a.value) : 0) ||
  a.instrument.name.localeCompare(b.instrument.name);

/**
 * Sell's picker: what is held by hand, filtered here as the person types (no search goes
 * out), largest value first, each with its logo, name · symbol and how much is held. The
 * same combobox as the search: arrows, Home/End, Enter to pick, Escape closes the list first.
 */
export function HeldSearch({
  label,
  lines,
  inputRef,
  error,
  onPick,
  onEdit,
}: {
  label: string;
  /** The lines with units held by hand. */
  lines: Line[];
  inputRef: RefObject<HTMLInputElement>;
  error?: string;
  onPick: (line: Line) => void;
  onEdit?: () => void;
}) {
  const { t } = useTranslation();
  // A child's page says whose units these are.
  const owner = useOwner();
  const locale = useLocale();
  const listboxId = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(true);
  const [active, setActive] = useState(-1);
  const q = query.trim().toLowerCase();
  const results = lines
    .filter(
      (l) =>
        !q ||
        [l.instrument.name, l.instrument.symbol, l.instrument.isin ?? ""].some(
          (x) => x.toLowerCase().includes(q),
        ),
    )
    .sort(sellOrder);
  const shown = open && results.length > 0;
  const optionId = (i: number) => `${listboxId}-${i}`;

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const n = results.length;
    const move = (to: number) => {
      e.preventDefault();
      setOpen(true);
      setActive(((to % n) + n) % n);
    };
    switch (e.key) {
      case "ArrowDown":
        if (n) move(shown ? active + 1 : 0);
        return;
      case "ArrowUp":
        if (n) move(shown ? (active < 0 ? n - 1 : active - 1) : n - 1);
        return;
      case "Home":
        if (shown) move(0);
        return;
      case "End":
        if (shown) move(n - 1);
        return;
      case "Enter":
        if (!shown) return;
        e.preventDefault();
        if (active >= 0) onPick(results[active]!);
        return;
      case "Escape":
        if (!shown) return;
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        setActive(-1);
        return;
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <Input
        ref={inputRef}
        label={label}
        error={error}
        role="combobox"
        aria-expanded={shown}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-activedescendant={
          shown && active >= 0 ? optionId(active) : undefined
        }
        autoComplete="off"
        spellCheck={false}
        className="w-full"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActive(-1);
          onEdit?.();
        }}
        onKeyDown={onKeyDown}
      />
      {shown && (
        <ul
          role="listbox"
          id={listboxId}
          aria-label={label}
          className={LISTBOX}
        >
          {results.map((line, i) => (
            <li
              key={line.instrument.id}
              id={optionId(i)}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onPick(line)}
              className={`${OPTION} ${i === active ? OPTION_ACTIVE : "hover:bg-surface-subtle/60"}`}
            >
              <InstrumentLogo instrument={line.instrument} size="sm" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium text-text">
                  {line.instrument.name} · {line.instrument.symbol}
                </span>
                <span className="text-xs text-text-muted">
                  <Trans
                    i18nKey={
                      owner
                        ? "investments.search.youHoldChild"
                        : "investments.search.youHold"
                    }
                    values={{
                      name: owner?.name,
                      units: lineUnits(
                        line.units,
                        line.instrument.kind,
                        locale,
                      ),
                    }}
                    components={{ units: <Sensitive /> }}
                  />
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {q && results.length === 0 && (
        <p className="text-sm text-text-muted">
          {owner
            ? t("investments.search.noneHeldChild", {
                query: query.trim(),
                name: owner.name,
              })
            : t("investments.search.noneHeld", { query: query.trim() })}
        </p>
      )}
    </div>
  );
}
