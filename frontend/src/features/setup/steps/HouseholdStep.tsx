import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { Button } from "@/shared/ui/Button";
import { errorMessage } from "@/shared/api/errorMessage";
import {
  useHousehold,
  useUpdateHousehold,
} from "@/features/household/useHousehold";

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

type Props = {
  onDone: () => void;
  onSkip: () => void;
  onFinishLater: () => void;
};

export function HouseholdStep({ onDone, onSkip, onFinishLater }: Props) {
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
      onDone();
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">{t("setup.household.title")}</h2>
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
        value={locale}
        onChange={(e) => setLocale(e.target.value)}
        options={LOCALES.map((l) => ({ value: l, label: l }))}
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
      <div className="flex items-center gap-2">
        <Button type="submit" loading={update.isPending}>
          {t("common.continue")}
        </Button>
        <Button type="button" variant="ghost" onClick={onSkip}>
          {t("common.skip")}
        </Button>
        <Button type="button" variant="ghost" onClick={onFinishLater}>
          {t("common.finishLater")}
        </Button>
      </div>
    </form>
  );
}
