import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  refreshAfterChildren,
  useActiveChildren,
} from "@/features/children/api";
import { api, unwrap } from "@/shared/api/client";
import { errorMessage } from "@/shared/api/errorMessage";
import { Select } from "@/shared/ui/Select";
import { useToast } from "@/shared/ui/Toast";
import type { Account } from "./useAccounts";

// Each change gets its own toast: an earlier one's Undo puts back what came before it.
let changes = 0;

/**
 * Manage account's "Belongs to" (children's UX review §5.1): the household or one of the
 * children, saved on change. A child's account leaves the household's totals (Home, the
 * Investments page) and counts on that child's page. Shown only while children are on and at
 * least one exists. A refusal (another child holds units there) is said under the select,
 * which keeps the owner the account has.
 */
export function AccountOwnerSelect({ account }: { account: Account }) {
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const children = useActiveChildren();
  const [error, setError] = useState<string>();
  const save = useMutation({
    mutationFn: async (owner: string | null) =>
      unwrap(
        await api.PATCH("/accounts/{account_id}", {
          params: { path: { account_id: account.id } },
          body: { owner_child_id: owner },
        }),
      ),
    onSuccess: (saved) => {
      // The select shows the new owner at once, not after the list is read again.
      qc.setQueryData<Account[]>(["accounts"], (list) =>
        list?.map((a) => (a.id === saved.id ? saved : a)),
      );
      return refreshAfterChildren(qc);
    },
  });
  if (children.length === 0) return null;

  const nameOf = (id: string | null) => children.find((c) => c.id === id)?.name;

  async function change(next: string | null, undo = false) {
    // Busy, not disabled (a disabled control drops the keyboard focus out of the dialog):
    // a change made while one saves is ignored.
    if (save.isPending) return;
    const before = account.owner_child_id;
    setError(undefined);
    try {
      const saved = await save.mutateAsync(next);
      const name = nameOf(saved.owner_child_id);
      toast.push({
        kind: "success",
        message: name
          ? t("accounts.owner.saved", {
              account: saved.display_name,
              name,
            })
          : t("accounts.owner.savedHousehold", {
              account: saved.display_name,
            }),
        dedupeKey: `account-owner-${account.id}-${++changes}`,
        ...(undo
          ? {}
          : {
              action: {
                label: t("common.undo"),
                onClick: () => void change(before, true),
              },
            }),
      });
    } catch (err) {
      setError(errorMessage(err, t));
    }
  }

  return (
    <Select
      className="w-full"
      label={t("accounts.owner.label")}
      hint={t("accounts.owner.hint")}
      error={error}
      aria-busy={save.isPending}
      value={
        save.isPending ? (save.variables ?? "") : (account.owner_child_id ?? "")
      }
      onChange={(e) => void change(e.target.value || null)}
      options={[
        { value: "", label: t("accounts.owner.household") },
        ...children.map((c) => ({ value: c.id, label: c.name })),
      ]}
    />
  );
}
