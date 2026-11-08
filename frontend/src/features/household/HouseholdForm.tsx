import {
  useEffect,
  useId,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { errorMessage } from "@/shared/api/errorMessage";
import { CURRENCIES, currencyLabel } from "@/shared/currencies";
import { useHousehold, useUpdateHousehold } from "./useHousehold";

const LOCALES = ["en-GB", "en-US", "pt-PT", "pt-BR", "es-ES", "fr-FR", "de-DE"];
const NUMBER_FORMATS: ("auto" | "pt-PT" | "en-US")[] = [
  "auto",
  "pt-PT",
  "en-US",
];

/**
 * "en-GB" is developer vocabulary; show the region it means, with the tag after it.
 *
 * Deliberate exception to "vocabulary follows the UI language": a locale picker labels its
 * own options in each locale's own language (endonyms — "Deutschland", "España"), because
 * its whole purpose is to let someone who cannot yet read the current UI language find their
 * own row. Do not change this to `i18n.language` — a currency or country name has no self-
 * name of its own to honour, but a locale's row about itself does.
 */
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

/** "auto" / "pt-PT" / "en-US" are developer vocabulary too; show the outcome instead. */
function numberFormatLabel(format: string, t: TFunction): string {
  return t(`setup.household.numberFormatOptions.${format}`);
}

type Props = {
  submitLabel: string;
  onSaved?: () => void;
  /** Lets a host lay out the whole action row around the submit button (the wizard does). */
  renderActions?: (submit: ReactNode, busy: boolean) => ReactNode;
  /**
   * How many columns the host gives this form. `1` (the default) keeps the setup wizard
   * exactly as it was: one flowing row that wraps. `2` pairs currency and locale into a
   * predictable sub-grid, for the admin GeneralTab's half-width card, where a wrapping
   * row would otherwise drop one field per line inside the narrower track.
   */
  columns?: 1 | 2;
  /** More fields under the household's own, saved with them (the setup's children). */
  extra?: ReactNode;
  /** Runs first; false stops the save (the host has shown why). */
  beforeSave?: () => boolean | Promise<boolean>;
  /** Runs after the household is saved; false keeps the form open (the host has shown why),
   *  a throw shows as the form's error. */
  afterSave?: () => Promise<boolean>;
};

/** The household fields shared by the setup wizard's HouseholdStep and the admin GeneralTab. */
export function HouseholdForm({
  submitLabel,
  onSaved,
  renderActions,
  columns = 1,
  extra,
  beforeSave,
  afterSave,
}: Props) {
  const { t, i18n } = useTranslation();
  const localeHintId = useId();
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
  const [following, setFollowing] = useState(false);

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
    setFollowing(true);
    try {
      if (beforeSave && !(await beforeSave())) return;
      await update.mutateAsync({
        name,
        base_currency: currency,
        locale,
        number_format: numberFormat,
      });
      if (afterSave && !(await afterSave())) return;
      onSaved?.();
    } catch (err) {
      setError(errorMessage(err, t));
    } finally {
      setFollowing(false);
    }
  }

  return (
    <form
      onSubmit={submit}
      className={
        columns === 2
          ? "flex w-full flex-col gap-4 [container-type:inline-size]"
          : "flex w-full max-w-2xl flex-col gap-4"
      }
    >
      <Input
        className="w-full max-w-sm"
        label={t("setup.household.name")}
        value={name}
        onChange={(e) => setName(e.target.value)}
        required
      />
      <div
        className={
          columns === 2
            ? "grid grid-cols-1 gap-4 [@container(min-width:36rem)]:grid-cols-2"
            : "flex flex-wrap items-start gap-4"
        }
      >
        <Select
          className="w-full max-w-xs"
          label={t("setup.household.currency")}
          value={currency}
          onChange={(e) => setCurrency(e.target.value)}
          options={CURRENCIES.map((c) => ({
            value: c,
            // The UI language, never the form's own `locale` state: a currency name is
            // vocabulary, so it must not re-language itself live as the locale field is
            // scrubbed, and must not follow the household's locale at all.
            label: currencyLabel(c, i18n.language),
          }))}
        />
        <Select
          className="w-full max-w-xs"
          label={t("setup.household.locale")}
          aria-describedby={localeHintId}
          value={locale}
          onChange={(e) => setLocale(e.target.value)}
          options={LOCALES.map((l) => ({ value: l, label: localeLabel(l) }))}
        />
        <Select
          className="w-full max-w-xs"
          label={t("setup.household.numberFormat")}
          value={numberFormat}
          onChange={(e) =>
            setNumberFormat(e.target.value as "auto" | "pt-PT" | "en-US")
          }
          options={NUMBER_FORMATS.map((f) => ({
            value: f,
            label: numberFormatLabel(f, t),
          }))}
        />
        {/* Its own row spanning both sub-columns, not the locale Select's hint: as a per-field
            hint it inflated the locale cell's row height and read as a caption for Region
            alone, when it is actually about the whole locale/format group. The col-span is
            inert (and harmless) in the columns===1 flex-wrap layout. */}
        <p
          id={localeHintId}
          className="max-w-prose text-xs text-text-muted [@container(min-width:36rem)]:col-span-2"
        >
          {t("setup.household.localeHint")}
        </p>
      </div>
      {extra}
      {error && (
        <Alert tone="danger" role="alert">
          {error}
        </Alert>
      )}
      {(
        renderActions ??
        // Without a host's action row, Save closes the card on the right like every other
        // admin card's primary action.
        ((submit) => (
          <div className="flex justify-end gap-2 pt-2">{submit}</div>
        ))
      )(
        <Button type="submit" loading={update.isPending || following}>
          {submitLabel}
        </Button>,
        update.isPending || following,
      )}
    </form>
  );
}
