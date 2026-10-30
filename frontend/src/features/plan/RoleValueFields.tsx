import { useTranslation } from "react-i18next";
import { Input } from "@/shared/ui/Input";
import { Adornment } from "./Adornment";
import {
  isDestination,
  type Draft,
  type FieldErrors,
  type RoledAccount,
  takesMatchText,
} from "./roleDraft";
import { ShareField } from "./ShareField";

function currencySymbol(currency: string, locale: string) {
  const part = new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
  })
    .formatToParts(0)
    .find((p) => p.type === "currency");
  return part?.value ?? currency;
}

/**
 * The fields an account's stored role takes in Admin → Monthly plan: a buffer for everyday; a
 * share and, for an account tracked by hand, what transfers to it look like, for savings and
 * investing. The role itself is chosen on the Accounts tab.
 */
export function RoleValueFields({
  account,
  draft,
  locale,
  fieldError,
  onChange,
}: {
  account: RoledAccount;
  draft: Draft;
  locale: string;
  fieldError: FieldErrors;
  onChange: (draft: Draft) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {account.role === "everyday" && (
        <Input
          label={t("admin.plan.accounts.buffer")}
          hint={t("admin.plan.accounts.bufferHint")}
          inputMode="decimal"
          // Full width, so the unit sits at the input's own right edge, not the row's.
          className="w-full pr-10"
          value={draft.buffer}
          error={fieldError.buffer}
          onChange={(e) => onChange({ ...draft, buffer: e.target.value })}
          endAdornment={
            <Adornment>{currencySymbol(account.currency, locale)}</Adornment>
          }
        />
      )}
      {isDestination(account.role) && (
        <ShareField
          value={draft.share}
          error={fieldError.share}
          onChange={(share) => onChange({ ...draft, share })}
        />
      )}
      {isDestination(account.role) && takesMatchText(account.kind) && (
        <Input
          label={t("admin.plan.accounts.matchText")}
          hint={t("admin.plan.accounts.matchHint")}
          value={draft.match}
          onChange={(e) => onChange({ ...draft, match: e.target.value })}
        />
      )}
    </div>
  );
}
