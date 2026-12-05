import { useEffect, useState, type ReactNode, type Ref } from "react";
import { Trans, useTranslation } from "react-i18next";
import { isWallet, type Account } from "@/features/accounts/useAccounts";
import { useLocale } from "@/features/household/useLocale";
import { errorMessage } from "@/shared/api/errorMessage";
import { isApiError } from "@/shared/api/errors";
import { formatMoney, formatUnits } from "@/shared/format";
import { useHideAmounts } from "@/shared/privacy";
import { DialogActions } from "@/features/accounts/DialogActions";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { Dialog } from "@/shared/ui/Dialog";
import { Select } from "@/shared/ui/Select";
import { Sensitive } from "@/shared/ui/Sensitive";
import { useToast } from "@/shared/ui/Toast";
import { useUndoSave, type Line } from "./api";
import { HOLDINGS_HEADING_ID } from "./HoldingsCard";
import { InstrumentLogo } from "./InstrumentLogo";
import { useOwner, type Owner } from "./owner";
import { formatPrice, lineUnits } from "./units";

/** A unit count in a summary: bold, and blurred under Hide amounts. */
export function UnitsFigure({ children }: { children?: ReactNode }) {
  return (
    <strong className="font-semibold text-text">
      <Sensitive>{children}</Sensitive>
    </strong>
  );
}

/** Units as typed and stored, exactly ("0.0064"), in the household's typography. */
export const exactUnits = (units: string, locale: string) =>
  formatUnits(units, locale);

/**
 * Under a dialog's title: the holding's logo, name and market, and, where the form changes
 * it, what is held and today's price ("Global Index Fund · Xetra · You hold 12 · today
 * €100.00").
 */
export function LineSubtitle({
  line,
  show = "holding",
  flush = false,
}: {
  line: Line;
  /** "holding": units and price; "units": units only (Edit units); "name": neither. */
  show?: "holding" | "units" | "name";
  /** In a holder that already sits it close under the title (a holding's view). */
  flush?: boolean;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const { instrument } = line;
  const owner = useOwner();
  const crypto = instrument.kind === "crypto";
  return (
    <p
      className={`${flush ? "" : "-mt-3 "}flex items-start gap-2 text-sm text-text-muted`}
    >
      <InstrumentLogo instrument={instrument} size="xs" />
      <span className="min-w-0">
        {crypto || show === "units"
          ? instrument.name
          : t("investments.dialog.subtitle", {
              name: instrument.name,
              exchange: instrument.exchange_name,
            })}
        {show !== "name" && (
          <>
            {" · "}
            <Trans
              i18nKey={
                owner
                  ? "investments.dialog.youHoldChild"
                  : "investments.dialog.youHold"
              }
              values={{
                units: lineUnits(line.units, instrument.kind, locale),
                name: owner?.name,
              }}
              components={{ units: <Sensitive /> }}
            />
          </>
        )}
        {show === "holding" &&
          line.price &&
          ` · ${t("investments.dialog.today", {
            price: formatPrice(line.price.amount, line.price.currency, locale),
          })}`}
      </span>
    </p>
  );
}

/** An account an entry can go into, as the forms offer it. */
export type Choice = {
  id: string;
  name: string;
  /** What is held of the line there ("0" where nothing is). */
  held: string;
  account?: Account;
};

/** The order the review asks for: the places that hold investments (by-hand broker and
 * exchange cash, and crypto wallets), other manual, then banks. */
const rank = (a: Account) =>
  a.kind === "manual"
    ? a.manual_kind === "broker_cash" ||
      a.manual_kind === "exchange_cash" ||
      isWallet(a)
      ? 0
      : 1
    : 2;

/**
 * Every open account an entry can be recorded in (an exchange's units come from it): the
 * household's own, and on a child's page that child's too. Another child's never. A crypto
 * wallet holds coins only: it is offered for an instrument of `kind` "crypto" alone.
 */
export function eligibleAccounts(
  accounts: Account[],
  owner?: string,
  kind?: string,
): Account[] {
  return accounts
    .filter(
      (a) =>
        !a.archived_at &&
        a.kind !== "exchange" &&
        (kind === "crypto" || !isWallet(a)) &&
        (a.owner_child_id == null || a.owner_child_id === owner),
    )
    .sort(
      (a, b) =>
        rank(a) - rank(b) || a.display_name.localeCompare(b.display_name),
    );
}

/** The accounts a line is held in by hand, where its entries can go. */
export function lineChoices(line: Line, accounts: Account[]): Choice[] {
  return line.accounts
    .filter((a) => a.by_hand)
    .map((a) => ({
      id: a.account_id,
      name: a.display_name,
      held: a.units,
      account: accounts.find((x) => x.id === a.account_id),
    }));
}

export const accountChoice = (a: Account): Choice => ({
  id: a.id,
  name: a.display_name,
  held: "0",
  account: a,
});

/**
 * Where an entry goes: a select when there is a choice (the line's accounts, then "Other
 * accounts" when given), else the one account named as fixed text, as ManualEntryDialog does.
 * On a child's page, offering both the child's accounts and the household's, the two are
 * grouped under the child's name, then Household (UX review §3.7).
 */
export function AccountField({
  label,
  choices,
  others = [],
  value,
  onChange,
  hint,
  selectRef,
  owner,
}: {
  label: string;
  choices: Choice[];
  others?: Choice[];
  value: string;
  onChange: (id: string) => void;
  hint?: ReactNode;
  selectRef?: Ref<HTMLSelectElement>;
  owner?: Owner;
}) {
  const { t } = useTranslation();
  const option = (c: Choice) => ({
    value: c.id,
    // A wallet's stored currency means nothing: it says what it is instead.
    label: c.account
      ? isWallet(c.account)
        ? t("investments.form.accountOptionKind", {
            name: c.name,
            kind: t("accounts.manual.kind.crypto_wallet"),
          })
        : t("investments.form.accountOption", {
            name: c.name,
            currency: c.account.currency,
          })
      : c.name,
  });
  if (choices.length + others.length <= 1) {
    return (
      <div className="flex flex-col gap-1.5">
        <span className="text-sm font-medium text-text">{label}</span>
        <span className="text-sm text-text">
          {(choices[0] ?? others[0])?.name}
        </span>
        {hint && <p className="text-xs text-text-muted">{hint}</p>}
      </div>
    );
  }
  const all = [...choices, ...others];
  const theirs = owner
    ? all.filter((c) => c.account?.owner_child_id === owner.id)
    : [];
  if (theirs.length > 0 && theirs.length < all.length)
    return (
      <Select
        ref={selectRef}
        label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        hint={hint}
        options={[]}
        groups={[
          { label: owner!.name, options: theirs.map(option) },
          {
            label: t("investments.form.ownerGroupHousehold"),
            options: all.filter((c) => !theirs.includes(c)).map(option),
          },
        ]}
      />
    );
  return (
    <Select
      ref={selectRef}
      label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      hint={hint}
      options={choices.map(option)}
      groups={
        others.length
          ? [
              {
                label: t("investments.form.otherAccounts"),
                options: others.map(option),
              },
            ]
          : []
      }
    />
  );
}

/**
 * A form that couldn't load the accounts it records into: the reason, and Close. Never "no
 * account yet", which would send the person off to add one they already have.
 */
export function AccountsFailed({
  title,
  error,
  onClose,
}: {
  title: string;
  error: unknown;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open size="md" onClose={onClose} title={title}>
      <Alert tone="danger" role="alert">
        {errorMessage(error, t)}
      </Alert>
      <DialogActions>
        <Button variant="secondary" onClick={onClose}>
          {t("common.close")}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** What a refused save means for the form: a field to point at, or a message to show. */
export type Refusal =
  | { field: "units"; held: string }
  | { field: "day" }
  | { field: "fees" }
  | { field: "children" }
  | { field?: undefined; message: string };

/**
 * The ledger's refusals, read for the field they concern. Its words are already a problem and
 * a next step; the form says them in its own (§2.2), naming the account.
 */
export function readRefusal(
  err: unknown,
  t: Parameters<typeof errorMessage>[1],
): Refusal {
  if (isApiError(err)) {
    const held = /^you hold (\S+) there$/i.exec(err.detail);
    if (err.status === 409 && held) return { field: "units", held: held[1]! };
    if (err.status === 422 && /in the future/i.test(err.detail))
      return { field: "day" };
    const said = [err.detail, ...err.errors.map((e) => e.message)].join(" ");
    if (err.status === 422 && /fees go with a price/i.test(said))
      return { field: "fees" };
    // A split the schema refuses: more than the buy, or a child twice.
    if (
      err.status === 422 &&
      /children's units add up|each child appears once/i.test(said)
    )
      return { field: "children" };
  }
  return { message: errorMessage(err, t) };
}

/** Each save's toast has its own Undo, so two saves never collapse into one. */
let saves = 0;

/**
 * The toast after a save, with Undo, which takes back every entry the save wrote (the ledger
 * reverses its cash once). A failed Undo stays on screen as an error; a good one just
 * refreshes.
 */
export function useSavedToast() {
  const toast = useToast();
  const undo = useUndoSaved();
  return (message: string, entryIds: string[]) =>
    toast.push({
      kind: "success",
      message,
      dedupeKey: `investments-saved-${entryIds.join(",")}-${++saves}`,
      action: { label: undo.label, onClick: () => void undo.run(entryIds) },
    });
}

/**
 * Takes back a save just made, all its entries in one call, from the page's owner's view
 * (`useUndoSave`, which refreshes); a failure is said in an error toast. The toast's Undo runs
 * after the dialog has closed: a mutation's own callbacks still run then, only per-call ones
 * would not.
 */
export function useUndoSaved() {
  const { t } = useTranslation();
  const owner = useOwner();
  const undo = useUndoSave(owner?.id);
  const toast = useToast();
  return {
    label: t("common.undo"),
    run: async (entryIds: string[]) => {
      try {
        await undo.mutateAsync(entryIds);
        return true;
      } catch (e) {
        toast.push({ kind: "error", message: errorMessage(e, t) });
        return false;
      }
    },
  };
}

/** A figure for a toast, which is plain text: "hidden" under Hide amounts. */
export function usePlainFigures() {
  const { t } = useTranslation();
  const locale = useLocale();
  const [hidden] = useHideAmounts();
  const veil = (s: string) => (hidden ? t("common.amountHidden") : s);
  return {
    units: (units: string, opts?: { signed?: boolean }) =>
      veil(
        formatUnits(units, locale, {
          signDisplay: opts?.signed ? "exceptZero" : "auto",
        }),
      ),
    money: (amount: string, currency: string) =>
      veil(formatMoney(amount, currency, locale)),
  };
}

/**
 * Focus goes back where it came from once the dialog closes; when that is gone (selling
 * everything takes the line and its buttons away), to the Holdings heading.
 */
export function useReturnFocus() {
  const [opener] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      if (
        opener instanceof HTMLElement &&
        opener !== document.body &&
        opener.isConnected
      )
        opener.focus();
      else document.getElementById(HOLDINGS_HEADING_ID)?.focus();
    },
    [opener],
  );
}

const REMEMBERED = "finpanel.investments.boughtAt";

/** The account the viewer last recorded a new holding in, if this browser kept it. */
export function rememberedAccount() {
  try {
    return localStorage.getItem(REMEMBERED) ?? undefined;
  } catch {
    return undefined;
  }
}

export function rememberAccount(id: string) {
  try {
    localStorage.setItem(REMEMBERED, id);
  } catch {
    /* storage unavailable: the first account is offered next time */
  }
}
