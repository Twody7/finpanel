import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "@/shared/api/errorMessage";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { useToast } from "@/shared/ui/Toast";
import { isWallet, useAccounts } from "@/features/accounts/useAccounts";
import { useRelist, type Line, type Listing } from "./api";
import { ListingSearch, PickedListing } from "./ListingSearch";

/**
 * Change market (UX review §2.7), for a line no price has reached: the search,
 * prefilled with the ISIN (else the name), and everything held of it, history included,
 * follows the market picked. No Undo: choosing again moves it back.
 */
export function RelistDialog({
  line,
  onClose,
}: {
  line: Line;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { instrument } = line;
  const searchRef = useRef<HTMLInputElement>(null);
  const followRef = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState(instrument.isin ?? instrument.name);
  const [picked, setPicked] = useState<Listing | null>(null);
  const [pickError, setPickError] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const relist = useRelist();
  // A crypto wallet holds coins only: a line held in one moves onto another coin alone.
  const accounts = useAccounts().data ?? [];
  const inWallet = line.accounts.some((h) =>
    accounts.some((a) => a.id === h.account_id && isWallet(a)),
  );
  const [focusNext, setFocusNext] = useState<"follow" | "search">();
  useEffect(() => {
    if (focusNext === "follow") followRef.current?.focus();
    if (focusNext === "search") searchRef.current?.focus();
  }, [focusNext]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!picked) {
      setPickError(t("investments.search.pickMarket"));
      searchRef.current?.focus();
      return;
    }
    setFailure(undefined);
    try {
      const out = await relist.mutateAsync({
        instrument_id: instrument.id,
        listing: picked,
      });
      toast.push({
        kind: "success",
        message: t("investments.relist.done", {
          old: instrument.symbol,
          symbol: out.symbol,
          exchange: out.exchange_name,
        }),
        dedupeKey: `investments-relist-${instrument.id}-${out.id}`,
      });
      onClose();
    } catch (err) {
      setFailure(errorMessage(err, t));
    }
  }

  return (
    <Dialog
      open
      size="md"
      onClose={onClose}
      closeDisabled={relist.isPending}
      initialFocus={searchRef}
      title={t("investments.dialog.title.relist", {
        symbol: instrument.symbol,
      })}
    >
      <form
        noValidate
        onSubmit={(e) => void submit(e)}
        className="flex flex-col gap-4"
      >
        <p className="text-sm text-text">
          {t("investments.relist.body", { symbol: instrument.symbol })}
        </p>
        {picked ? (
          <PickedListing
            listing={picked}
            onChange={() => {
              setPicked(null);
              setFocusNext("search");
            }}
          />
        ) : (
          <ListingSearch
            label={t("investments.search.relistLabel")}
            coinsOnly={inWallet}
            initialQuery={query}
            inputRef={searchRef}
            error={pickError}
            onPick={(listing, typed) => {
              setPicked(listing);
              setQuery(typed);
              setPickError(undefined);
              setFocusNext("follow");
            }}
            onEdit={() => setPickError(undefined)}
          />
        )}
        {failure && (
          <Alert tone="danger" role="alert">
            {failure}
          </Alert>
        )}
        <div className="flex justify-end gap-2">
          <Button
            variant="secondary"
            onClick={onClose}
            disabled={relist.isPending}
          >
            {t("common.cancel")}
          </Button>
          <Button ref={followRef} type="submit" loading={relist.isPending}>
            {t("investments.relist.follow")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
