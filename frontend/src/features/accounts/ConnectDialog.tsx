import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, ExternalLink } from "lucide-react";
import { Alert } from "@/shared/ui/Alert";
import { Dialog } from "@/shared/ui/Dialog";
import { Button, Spinner } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { displayLocale, formatDate } from "@/shared/format";
import { errorMessage } from "@/shared/api/errorMessage";
import { useLocale } from "@/features/household/useLocale";
import { ProviderErrorAlert } from "./ProviderErrorAlert";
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
      {/* A fixed column on wider screens: the dialog sizes to its content, and a bank list
          that changed the dialog's width with every keystroke of the search would jump. */}
      <div className="flex flex-col gap-4 sm:w-[28rem]">
        <Select
          className="w-full"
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
          <Alert tone="danger" role="alert">
            {errorMessage(banksQuery.error, t)}
          </Alert>
        )}

        {!selectedBank && banksQuery.isLoading && (
          <p className="flex items-center gap-2 text-sm text-text-muted">
            <Spinner />
            {t("accounts.connectDialog.loading")}
          </p>
        )}

        {!selectedBank && banksQuery.data && (
          <>
            <Input
              className="w-full"
              label={t("accounts.connectDialog.search")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {filtered.length > 0 ? (
              <div className="flex max-h-72 flex-col divide-y divide-border overflow-y-auto rounded-md border border-border">
                {filtered.map((bank) => (
                  <button
                    key={`${bank.country}-${bank.name}`}
                    type="button"
                    onClick={() => setSelectedBank(bank)}
                    // Inside a scrolling box an offset ring would be clipped; draw it inset.
                    className="flex min-h-12 items-center gap-3 px-3 py-2 text-left text-sm transition-colors hover:bg-surface-subtle/60 focus-visible:outline-offset-[-2px]"
                  >
                    <BankMark name={bank.name} logo={bank.logo} />
                    <span className="min-w-0 flex-1 font-medium">
                      {bank.name}
                    </span>
                    <span className="text-xs text-text-muted">{bank.bic}</span>
                    <ChevronRight
                      aria-hidden="true"
                      className="h-4 w-4 shrink-0 text-text-muted"
                    />
                  </button>
                ))}
              </div>
            ) : (
              search.trim() && (
                <p className="rounded-md border border-border px-3 py-6 text-center text-sm text-text-muted">
                  {t("accounts.connectDialog.noMatch")}
                </p>
              )
            )}
          </>
        )}

        {selectedBank && (
          <>
            <div className="flex items-center gap-3 rounded-md border border-border px-3 py-2">
              <BankMark name={selectedBank.name} logo={selectedBank.logo} />
              <span className="min-w-0 flex-1 text-sm font-medium">
                {selectedBank.name}
              </span>
              <Button
                variant="secondary"
                size="sm"
                disabled={leaving}
                onClick={() => setSelectedBank(null)}
              >
                {t("accounts.connectDialog.changeBank")}
              </Button>
            </div>
            <Alert tone="info">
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
            </Alert>
            {authorize.isError && (
              <ProviderErrorAlert
                error={authorize.error}
                onOpenGuide={handleClose}
              />
            )}
            {leaving && (
              <p role="status" className="text-sm text-text-muted">
                {t("accounts.connectDialog.leaving", {
                  bank: selectedBank.name,
                })}
              </p>
            )}
          </>
        )}

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" onClick={handleClose}>
            {t("common.cancel")}
          </Button>
          {selectedBank && (
            <Button
              type="button"
              icon={<ExternalLink aria-hidden="true" className="h-4 w-4" />}
              onClick={goToBank}
              // Spins while the browser is on its way out; once an error has been shown
              // it stops spinning but stays disabled (see goToBank).
              loading={leaving && !authorize.isError}
              disabled={leaving || authorize.isPending || authorize.isSuccess}
            >
              {t("accounts.connectDialog.continue", {
                bank: selectedBank.name,
              })}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/**
 * The bank's own logo, untouched (a third-party mark is never recoloured or cropped into a
 * tint), or its initial when it has none or the image fails. Decorative either way: the name
 * is right beside it as real text.
 */
function BankMark({ name, logo }: { name: string; logo: string | null }) {
  const [failed, setFailed] = useState(false);
  if (logo && !failed) {
    return (
      <img
        src={logo}
        alt=""
        className="h-8 w-8 shrink-0 rounded border border-border bg-surface object-contain p-0.5"
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded border border-border bg-surface-subtle text-xs font-semibold text-text"
    >
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}
