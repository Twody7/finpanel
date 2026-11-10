import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/shared/ui/Alert";
import { Dialog } from "@/shared/ui/Dialog";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { errorMessage } from "@/shared/api/errorMessage";
import { CURRENCIES, currencyLabel } from "@/shared/currencies";
import { useHousehold } from "@/features/household/useHousehold";
import { useInvestmentsPageOn } from "@/features/investments/api";
import {
  useAccountMutations,
  type Account,
  type ManualAccountIn,
} from "./useAccounts";

const FALLBACK_CURRENCY = "EUR";

type Props = {
  open: boolean;
  onClose: () => void;
  /** The account just created, so the tab can offer it a role. */
  onCreated?: (account: Account) => void;
};

// The two crypto choices read as a pair: the exchange's is the money, the wallet's the coins.
const MANUAL_KINDS: ManualAccountIn["manual_kind"][] = [
  "broker_cash",
  "exchange_cash",
  "crypto_wallet",
  "cash",
  "other",
];

/**
 * Create a manual account: name, kind, currency and its opening balance. A crypto wallet
 * takes a name only: it holds coins, recorded on Investments, so it is offered only while that
 * page is on, and its currency and balance fields go (what was typed in them stays, should
 * another type be chosen again).
 */
export function ManualAccountDialog({ open, onClose, onCreated }: Props) {
  const { t, i18n } = useTranslation();
  const { createManual } = useAccountMutations();
  const household = useHousehold();
  const baseCurrency = household.data?.base_currency || FALLBACK_CURRENCY;
  const investmentsOn = useInvestmentsPageOn();
  const kinds = MANUAL_KINDS.filter(
    (k) => k !== "crypto_wallet" || investmentsOn,
  );

  const [name, setName] = useState("");
  const [kind, setKind] = useState<ManualAccountIn["manual_kind"]>("cash");
  // Seeded from the household's base currency the moment it resolves (see the effect below,
  // guarded the same way `HouseholdForm`'s `initialised` guards its own fields) rather than
  // starting blank: a blank value with no matching `<option>` would paint the browser's own
  // first option while this state stayed "", so `canSubmit` would stay false with no visible
  // reason why.
  const [currency, setCurrency] = useState(baseCurrency);
  const [currencyInitialised, setCurrencyInitialised] = useState(
    !!household.data,
  );
  const [amount, setAmount] = useState("");

  useEffect(() => {
    if (!currencyInitialised && household.data) {
      setCurrency(household.data.base_currency || FALLBACK_CURRENCY);
      setCurrencyInitialised(true);
    }
  }, [currencyInitialised, household.data]);

  const currencyOptions = useMemo(() => {
    const rest = CURRENCIES.filter((c) => c !== baseCurrency);
    return [baseCurrency, ...rest].map((c) => ({
      value: c,
      // A currency name is vocabulary, not typography: it takes the UI language, never the
      // household's own locale (which would leave e.g. a pt-PT household reading "dólar dos
      // Estados Unidos" on an English-only screen).
      label: currencyLabel(c, i18n.language),
    }));
  }, [baseCurrency, i18n.language]);

  function reset() {
    setName("");
    setKind("cash");
    setCurrency(baseCurrency);
    setAmount("");
  }

  function handleClose() {
    reset();
    onClose();
  }

  // Investments turned off while a wallet was chosen: back to the default, as the list shows.
  const chosen = kinds.includes(kind) ? kind : "cash";
  const wallet = chosen === "crypto_wallet";
  const canSubmit =
    name.trim().length > 0 &&
    (wallet || (currency.trim().length === 3 && amount.trim().length > 0));

  function submit() {
    if (!canSubmit) return;
    createManual.mutate(
      wallet
        ? { display_name: name.trim(), manual_kind: chosen }
        : {
            display_name: name.trim(),
            manual_kind: chosen,
            currency: currency.trim().toUpperCase(),
            amount: amount.trim(),
          },
      {
        onSuccess: (account) => {
          onCreated?.(account);
          handleClose();
        },
      },
    );
  }

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={t("accounts.manual.addTitle")}
    >
      {/* A fixed column on wider screens: the dialog sizes to its content, and bare inputs
          alone would leave it narrower than the labels and options deserve. */}
      <div className="flex flex-col gap-4 sm:w-96">
        <Input
          className="w-full"
          label={t("accounts.manual.name")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Select
          className="w-full"
          label={t("accounts.manual.kindLabel")}
          // A native select cannot describe its options: the chosen one is explained below.
          hint={t(`accounts.manual.kindHint.${chosen}`)}
          value={chosen}
          onChange={(e) =>
            setKind(e.target.value as ManualAccountIn["manual_kind"])
          }
          options={kinds.map((k) => ({
            value: k,
            label: t(`accounts.manual.kind.${k}`),
          }))}
        />
        {/* A wallet holds coins, not money: its type's hint says so, and the fields below
            go (only the actions move up; nothing above the Type select moves). */}
        {!wallet && (
          <>
            <Select
              className="w-full"
              label={t("accounts.manual.currency")}
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              options={currencyOptions}
            />
            <Input
              className="w-full text-right tabular-nums sm:w-48"
              label={t("accounts.manual.openingBalance")}
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </>
        )}

        {createManual.isError && (
          <Alert tone="danger" role="alert">
            {errorMessage(createManual.error, t)}
          </Alert>
        )}

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button type="button" variant="secondary" onClick={handleClose}>
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            onClick={submit}
            disabled={!canSubmit}
            loading={createManual.isPending}
          >
            {t("accounts.manual.add")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
