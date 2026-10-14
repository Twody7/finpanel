import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocale } from "@/features/household/useLocale";
import { add } from "@/shared/decimal";
import { Alert } from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import type { PlanAccount } from "./api";
import {
  isDestination,
  isDirty,
  savedDraft,
  shareTotalHint,
  validShare,
  type Draft,
} from "./roleDraft";
import { RoleFields } from "./RoleFields";
import { useRoleDraftSave } from "./useRoleDraftSave";

/**
 * One account's monthly-plan role, edited on its own (the Accounts tab): the same fields as
 * Admin → Monthly plan, the same endpoints and cache, and its own Save role. Under a share it
 * says what all shares come to with this one, since the Shares card isn't on this tab. An
 * account in another currency can't take a role, so it gets no Save role at all.
 *
 * `layout="row"` hands its pieces (the select, the fields, Save role, an error) to the
 * parent's grid as cells: the new-accounts offer lays them out in a 48rem container grid.
 */
export function RoleEditor({
  account,
  base,
  othersTotal,
  layout = "stack",
}: {
  account: PlanAccount;
  base: string;
  /** The other destinations' saved shares (`othersShareTotal`). */
  othersTotal: string;
  layout?: "stack" | "row";
}) {
  const row = layout === "row";
  const { t } = useTranslation();
  const locale = useLocale();
  const [draft, setDraft] = useState<Draft>(() => savedDraft(account));
  const { fieldError, serverError, pending, edit, save } = useRoleDraftSave(
    account,
    draft,
    setDraft,
  );

  // A refetch after a save (here, or in Admin → Monthly plan) starts again from what is saved.
  // It depends on the saved values, not the object: a refetch that only moves the balance
  // must not wipe a half-edited draft.
  const { role, buffer, share, match_text } = account;
  useEffect(() => {
    setDraft(savedDraft({ ...account, role, buffer, share, match_text }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role, buffer, share, match_text]);

  // An unreadable share counts as nothing until it is fixed (Save says what is wrong).
  let shareHint: string | undefined;
  if (isDestination(draft.role)) {
    const mine = validShare(draft.share) ? draft.share.trim() : "0";
    const h = shareTotalHint(add(othersTotal, mine));
    shareHint = t(h.key, h.values);
  }

  return (
    <div className={row ? "contents" : "flex flex-col gap-3"}>
      <RoleFields
        account={account}
        draft={draft}
        base={base}
        locale={locale}
        fieldError={fieldError}
        shareHint={shareHint}
        onChange={edit}
      />
      {account.eligible && (
        <div
          className={
            row
              ? // Level with the select below its label, once the row is wide enough.
                "flex justify-end [@container(min-width:48rem)]:pt-6"
              : "flex justify-end"
          }
        >
          <Button
            variant="secondary"
            size="sm"
            disabled={!isDirty(account, draft)}
            loading={pending}
            onClick={() => void save()}
          >
            {t("accounts.role.save")}
          </Button>
        </div>
      )}
      {serverError && (
        <Alert
          tone="danger"
          role="alert"
          className={row ? "col-span-full" : ""}
        >
          {serverError}
        </Alert>
      )}
    </div>
  );
}
