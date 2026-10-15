import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorMessage } from "@/shared/api/errorMessage";
import { useToast } from "@/shared/ui/Toast";
import { useSaveRole } from "./api";
import {
  draftErrors,
  toRoleBody,
  type Draft,
  type FieldErrors,
  type RoledAccount,
} from "./roleDraft";

/**
 * Editing and saving the buffer or share of one account in the routine (Admin → Monthly plan
 * keeps every row's draft for the Shares card). `edit` clears the last errors and passes the
 * draft on; `save` checks it, names a bad field under that field, sends it with the stored
 * role, then says Saved or shows the server's refusal as `serverError`.
 */
export function useRoleDraftSave(
  account: RoledAccount,
  draft: Draft,
  setDraft: (d: Draft) => void,
) {
  const { t } = useTranslation();
  const toast = useToast();
  const { save: saveRole, pending } = useSaveRole();
  const [fieldError, setFieldError] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);

  const edit = (d: Draft) => {
    setFieldError({});
    setServerError(null);
    setDraft(d);
  };

  const save = async () => {
    const keys = draftErrors(account, draft);
    const errors: FieldErrors = {
      buffer: keys.buffer && t(keys.buffer),
      share: keys.share && t(keys.share),
    };
    setFieldError(errors);
    if (errors.buffer || errors.share) return;
    setServerError(null);
    try {
      await saveRole(account.account_id, toRoleBody(account, draft));
      toast.push({ kind: "success", message: t("common.saved") });
    } catch (e) {
      setServerError(errorMessage(e, t));
    }
  };

  return { fieldError, serverError, pending, edit, save };
}
