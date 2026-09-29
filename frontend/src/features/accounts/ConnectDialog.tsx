import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog } from "@/shared/ui/Dialog";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { displayLocale, formatDate } from "@/shared/format";
import { errorMessage } from "@/shared/api/errorMessage";
import { useLocale } from "@/features/household/useLocale";
import { useBanks, useConnectionMutations, type Bank } from "./useAccounts";

type Props = {
  open: boolean;
  onClose: () => void;
};

// The sandbox's useful countries. The household's own is added ahead of these (deduplicated),
// so it is available without anyone having to know their own bank's country code.
const SEED_COUNTRIES = [
  "PT",
  "ES",
  "FR",
  "DE",
  "GB",
  "IE",
  "IT",
  "NL",
  "SE",
  "FI",
  "NO",
  "DK",
];
const DEFAULT_COUNTRY = "PT";

function homeCountry(locale: string): string {
  try {
    return new Intl.Locale(locale).region ?? DEFAULT_COUNTRY;
  } catch {
    return DEFAULT_COUNTRY;
  }
}

/**
 * A country name is vocabulary (a translator would translate "Germany"), so `language` here
 * is the UI language (`i18n.language`), never the household's own locale — this is the
 * primary onboarding flow's country picker, the largest block of text in the app after the
 * currency list, and it was rendering entirely in Portuguese for a pt-PT household.
 */
function countryLabel(code: string, language: string): string {
  try {
    return (
      new Intl.DisplayNames([language], { type: "region" }).of(code) ?? code
    );
  } catch {
    return code;
  }
}

/** ISO string for `days` from now, for `formatDate`. */
function daysFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

/**
 * Connect a bank: country, then a filtered list of real buttons (never a `<select>` — a
 * country can hold hundreds of ASPSPs — and never a hand-built combobox, the most reliably
 * broken widget in the a11y canon for no gain over buttons here), then a confirmation that
 * states the consent length rather than offering a control over it, then out to the bank.
 */
export function ConnectDialog({ open, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const locale = useLocale();
  const countries = useMemo(() => {
    const home = homeCountry(locale);
    const rest = SEED_COUNTRIES.filter((c) => c !== home);
    return [home, ...rest];
  }, [locale]);

  const [country, setCountry] = useState(() => countries[0] ?? DEFAULT_COUNTRY);
  const [search, setSearch] = useState("");
  const [selectedBank, setSelectedBank] = useState<Bank | null>(null);
  const [leaving, setLeaving] = useState(false);

  const banksQuery = useBanks(country);
  const { authorize } = useConnectionMutations();

  const filtered = (banksQuery.data ?? []).filter((bank) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      bank.name.toLowerCase().includes(q) ||
      (bank.bic ?? "").toLowerCase().includes(q)
    );
  });

  function reset() {
    setSearch("");
    setSelectedBank(null);
    setLeaving(false);
  }

  function handleClose() {
    reset();
    onClose();
  }

  async function goToBank() {
    if (!selectedBank) return;
    // Disabled the instant the click happens: react-query's own `isPending` flag would do,
    // but a second click landing in the gap before that flag flips would still start a
    // second authorisation session at the bank.
    setLeaving(true);
    try {
      const { url } = await authorize.mutateAsync({
        aspsp_name: selectedBank.name,
        aspsp_country: selectedBank.country,
        psu_type:
          (selectedBank.psu_types[0] as "personal" | "business") ?? "personal",
      });
      window.location.assign(url);
    } catch {
      // authorize.error renders below; the button stays disabled rather than inviting a
      // retry that could double up the session that may have started anyway.
    }
  }

  return (
    <Dialog open={open} onClose={handleClose} title={t("accounts.connect")}>
      <Select
        className="w-full max-w-xs"
        label={t("accounts.connectDialog.country")}
        value={country}
        onChange={(e) => {
          setCountry(e.target.value);
          setSelectedBank(null);
        }}
        options={countries.map((code) => ({
          value: code,
          label: countryLabel(code, i18n.language),
        }))}
      />

      {!selectedBank && banksQuery.isError && (
        <p role="alert" className="text-sm text-negative">
          {errorMessage(banksQuery.error, t)}
        </p>
      )}

      {!selectedBank && banksQuery.data && (
        <>
          <Input
            className="w-full max-w-sm"
            label={t("accounts.connectDialog.search")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="flex max-h-64 flex-col gap-1 overflow-y-auto">
            {filtered.map((bank) => (
              <button
                key={`${bank.country}-${bank.name}`}
                type="button"
                onClick={() => setSelectedBank(bank)}
                className="flex items-center gap-2 rounded px-2 py-2 text-left text-sm hover:bg-surface-muted"
              >
                {bank.logo && (
                  <img
                    src={bank.logo}
                    // Decorative: the name is right beside it as real text.
                    alt=""
                    className="h-6 w-6 shrink-0 rounded object-contain"
                    onError={(e) => {
                      e.currentTarget.style.display = "none";
                    }}
                  />
                )}
                <span className="flex-1">{bank.name}</span>
                <span className="text-xs text-text-muted">{bank.bic}</span>
              </button>
            ))}
          </div>
        </>
      )}

      {selectedBank && (
        <>
          <p className="text-sm">
            {t("accounts.connectDialog.duration", {
              // A long date spells the month, which is vocabulary, but keeps the
              // household's own day-first ordering — the composed-tag case: the UI's
              // English inside an otherwise English sentence, e.g. "23 March 2027", not
              // the household locale's "23 de março de 2027".
              date: formatDate(
                daysFromNow(selectedBank.max_consent_days),
                displayLocale(i18n.language, locale),
                { dateStyle: "long" },
              ),
            })}
          </p>
          {authorize.isError && (
            <p role="alert" className="text-sm text-negative">
              {errorMessage(authorize.error, t)}
            </p>
          )}
          {leaving && (
            <p role="status" className="text-sm text-text-muted">
              {t("accounts.connectDialog.leaving", { bank: selectedBank.name })}
            </p>
          )}
        </>
      )}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={handleClose}>
          {t("common.cancel")}
        </Button>
        {selectedBank && (
          <Button
            type="button"
            onClick={goToBank}
            disabled={leaving || authorize.isPending || authorize.isSuccess}
          >
            {t("accounts.connectDialog.continue", { bank: selectedBank.name })}
          </Button>
        )}
      </div>
    </Dialog>
  );
}
