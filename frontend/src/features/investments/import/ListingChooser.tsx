import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import type { Listing } from "../api";
import { InstrumentLogo } from "../InstrumentLogo";
import { ListingSearch } from "../ListingSearch";
import type { ImportPosition } from "./api";
import { listingKey, type LineChoice } from "./reviewState";

/** "ALPW · Xetra · EUR"; a coin, its symbol and currency (its "exchange" is the source). */
export const listingWhere = (l: Listing) =>
  (l.kind === "crypto"
    ? [l.symbol, l.currency]
    : [l.symbol, l.exchange_name, l.currency]
  ).join(" · ");

/**
 * Under a line of the review: the listings it may be, as radios (the line's choice, or the
 * pre-choice, checked), and "Another listing" to search for one more, which joins the radios
 * checked. Use applies, Cancel or Escape closes it unchanged; focus goes back to the row.
 */
export function ListingChooser({
  position,
  choice,
  onUse,
  onCancel,
}: {
  position: ImportPosition;
  choice: LineChoice;
  onUse: (listing: Listing, found: Listing[]) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [found, setFound] = useState<Listing[]>(choice.found);
  const options = dedupe([...position.candidates, ...found]);
  const preset =
    choice.listing ??
    (position.selected !== null
      ? (position.candidates[position.selected] ?? null)
      : null);
  const [picked, setPicked] = useState<string | null>(
    preset ? listingKey(preset) : null,
  );
  const panel = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // A listing picked from the search joins the radios, checked and focused, and the search
  // starts over (its list closed).
  const [searchKey, setSearchKey] = useState(0);
  const [focusPicked, setFocusPicked] = useState(false);
  useEffect(() => {
    if (!focusPicked) return;
    setFocusPicked(false);
    panel.current
      ?.querySelector<HTMLInputElement>('input[type="radio"]:checked')
      ?.focus();
  }, [focusPicked]);

  // Focus on the checked radio, else the first, else the search (nothing was found in time).
  useEffect(() => {
    const radios = panel.current?.querySelectorAll<HTMLInputElement>(
      'input[type="radio"]',
    );
    const checked = [...(radios ?? [])].find((r) => r.checked);
    (checked ?? radios?.[0] ?? searchRef.current)?.focus();
  }, []);

  const [unpicked, setUnpicked] = useState(false);
  function use() {
    const listing = options.find((l) => listingKey(l) === picked);
    if (!listing) {
      setUnpicked(true);
      searchRef.current?.focus();
      return;
    }
    onUse(listing, found);
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    // Escape closes the panel only (the search's own list first, which marks it handled).
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  }

  return (
    <div
      ref={panel}
      onKeyDown={onKeyDown}
      className="flex flex-col gap-3 border-t border-border bg-surface-subtle px-3 py-3 sm:px-4"
    >
      <fieldset className="flex min-w-0 flex-col gap-1">
        <legend className="mb-1 text-sm font-medium text-text">
          {t("investments.import.chooser.legend", { name: position.name })}
        </legend>
        {options.map((l) => {
          const k = listingKey(l);
          return (
            <label
              key={k}
              className="flex min-h-9 cursor-pointer items-center gap-3 text-sm text-text [@media(pointer:coarse)]:min-h-11"
            >
              <input
                type="radio"
                name={`${id}-listing`}
                checked={picked === k}
                onChange={() => {
                  setPicked(k);
                  setUnpicked(false);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    use();
                  }
                }}
              />
              <InstrumentLogo instrument={l} size="xs" />
              <span
                className="min-w-0 truncate"
                title={`${l.name} · ${listingWhere(l)}`}
              >
                <span className="font-medium">{listingWhere(l)}</span>
                <span className="text-text-muted"> · {l.name}</span>
              </span>
            </label>
          );
        })}
      </fieldset>
      <ListingSearch
        key={searchKey}
        label={t("investments.import.chooser.another")}
        initialQuery={position.isin ?? position.name}
        askOnEdit
        // A broker's line is an exchange listing: Yahoo alone is asked (Ruling 92).
        coins={false}
        inputRef={searchRef}
        error={unpicked ? t("investments.import.chooser.pickOne") : undefined}
        onPick={(l) => {
          setUnpicked(false);
          setFound((f) => dedupe([...f, l]));
          setPicked(listingKey(l));
          setSearchKey((n) => n + 1);
          setFocusPicked(true);
        }}
      />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" size="sm" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button variant="secondary" size="sm" onClick={use}>
          {t("investments.import.chooser.use")}
        </Button>
      </div>
    </div>
  );
}

const dedupe = (listings: Listing[]) => {
  const seen = new Set<string>();
  return listings.filter((l) => {
    const k = listingKey(l);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};
