import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { Button } from "@/shared/ui/Button";
import { errorMessage } from "@/shared/api/errorMessage";
import { useHousehold, useUpdateHousehold } from "./useHousehold";

const CURRENCIES = [
  "EUR",
  "USD",
  "GBP",
  "CHF",
  "SEK",
  "NOK",
  "DKK",
  "PLN",
  "CZK",
  "BRL",
];
const LOCALES = ["en-GB", "en-US", "pt-PT", "pt-BR", "es-ES", "fr-FR", "de-DE"];
const NUMBER_FORMATS: ("auto" | "pt-PT" | "en-US")[] = [
  "auto",
  "pt-PT",
  "en-US",
];

/** "en-GB" is developer vocabulary; show the region it means, with the tag after it. */
function localeLabel(tag: string): string {
  try {
    const region = new Intl.Locale(tag).region;
    const name = region
      ? new Intl.DisplayNames([tag], { type: "region" }).of(region)
      : undefined;
    return name ? `${name} — ${tag}` : tag;
  } catch {
    return tag;
  }
}

type Props = {
  submitLabel: string;
  onSaved?: () => void;
  /** Lets a host lay out the whole action row around the submit button (the wizard does). */
  renderActions?: (submit: ReactNode) => ReactNode;
};

/** The household fields shared by the setup wizard's HouseholdStep and the admin GeneralTab. */
export function HouseholdForm({ submitLabel, onSaved, renderActions }: Props) {
  const { t } = useTranslation();
  const household = useHousehold();
  const update = useUpdateHousehold();
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("EUR");
  const [locale, setLocale] = useState("en-GB");
  const [numberFormat, setNumberFormat] = useState<"auto" | "pt-PT" | "en-US">(
    "auto",
  );
  const [initialised, setInitialised] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialised && household.data) {
      setName(household.data.name);
      setCurrency(household.data.base_currency);
      setLocale(household.data.locale);
      setNumberFormat(
        household.data.number_format as "auto" | "pt-PT" | "en-US",
      );
      setInitialised(true);
    }
  }, [initialised, household.data]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await update.mutateAsync({
        name,
        base_currency: currency,
        locale,
        number_format: numberFormat,
      });
      onSaved?.();
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Input
        label={t("setup.household.name")}
        value={name}
        onChange={(e) => setName(e.target.value)}
        required
      />
      <Select
        label={t("setup.household.currency")}
        value={currency}
        onChange={(e) => setCurrency(e.target.value)}
        options={CURRENCIES.map((c) => ({ value: c, label: c }))}
      />
      <Select
        label={t("setup.household.locale")}
        hint={t("setup.household.localeHint")}
        value={locale}
        onChange={(e) => setLocale(e.target.value)}
        options={LOCALES.map((l) => ({ value: l, label: localeLabel(l) }))}
      />
      <Select
        label={t("setup.household.numberFormat")}
        value={numberFormat}
        onChange={(e) =>
          setNumberFormat(e.target.value as "auto" | "pt-PT" | "en-US")
        }
        options={NUMBER_FORMATS.map((f) => ({ value: f, label: f }))}
      />
      {error && (
        <p role="alert" className="text-sm text-negative">
          {error}
        </p>
      )}
      {(renderActions ?? ((submit) => submit))(
        <Button type="submit" loading={update.isPending}>
          {submitLabel}
        </Button>,
      )}
    </form>
  );
}
