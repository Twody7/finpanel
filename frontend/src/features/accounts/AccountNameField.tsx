import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { Input } from "@/shared/ui/Input";
import { asName, bankName, isRenamed, NAME_MAX } from "./names";
import { useAccountMutations, type Account } from "./useAccounts";

/**
 * The account's name: the one finpanel shows everywhere. The bank's own name stays on the
 * account (`provider_name`, `product`) and is said in the hint once the two differ.
 *
 * Saved on leaving the field and on Enter, when the trimmed name changed; Escape puts the saved
 * name back without leaving the dialog. An empty name is said on leaving the field, never while
 * typing, and nothing is sent.
 *
 * `hint` replaces the default hint (the new-accounts panel's row says which account it is);
 * `offerBankName` shows "Use the bank’s name" while the account goes by another.
 */
export function AccountNameField({
  account,
  hint,
  offerBankName = true,
}: {
  account: Account;
  hint?: string;
  offerBankName?: boolean;
}) {
  const { t } = useTranslation();
  // Its own mutation, so a name being saved never holds the row's other controls.
  const { update } = useAccountMutations();
  const saved = account.display_name;
  const bank = bankName(account);
  const renamed = isRenamed(account);

  // What the person typed, until the saved name catches up with it; null shows the saved name.
  const [draft, setDraft] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  // Set on leaving the field empty; cleared as soon as there is a name again.
  const [left, setLeft] = useState(false);
  // The name last sent, until the saved name changes: Enter then leaving the field (or the
  // reverse) sends it once, not again while it is saving or once it is saved.
  const [sent, setSent] = useState<string | null>(null);
  // The saved name changed (this field's save read back, the bank's name chosen, a rename
  // elsewhere): show it, unless the person is typing something else.
  const [seen, setSeen] = useState(saved);
  if (seen !== saved) {
    setSeen(saved);
    setSent(null);
    if (draft !== null && (!editing || draft.trim() === saved)) setDraft(null);
  }

  const value = draft ?? saved;
  const empty = left && value.trim() === "";

  function save(name: string) {
    setSent(name);
    update.mutate(
      { id: account.id, patch: { display_name: name } },
      // The toast says what went wrong; the field goes back to the name that is stored.
      {
        onError: () => {
          setSent(null);
          setDraft(null);
        },
      },
    );
  }

  function commit() {
    if (draft === null) return;
    const name = draft.trim();
    if (!name) {
      setLeft(true);
      return;
    }
    if (name === saved) setDraft(null);
    else if (name !== sent) save(name);
  }

  const toSave = bank === null ? null : asName(bank);

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Input
        className="w-full"
        label={t("accounts.manage.name")}
        maxLength={NAME_MAX}
        hint={
          hint ??
          (renamed
            ? t("accounts.manage.nameHintBank", { bankName: bank })
            : t("accounts.manage.nameHint"))
        }
        error={empty ? t("accounts.manage.nameRequired") : undefined}
        value={value}
        onFocus={() => setEditing(true)}
        onChange={(e) => {
          setDraft(e.target.value);
          if (e.target.value.trim()) setLeft(false);
        }}
        onBlur={() => {
          setEditing(false);
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          } else if (e.key === "Escape" && (draft !== null || left)) {
            // Undoes the edit only: the dialog it sits in stays open. With nothing to undo,
            // Escape closes the dialog as usual.
            e.preventDefault();
            e.stopPropagation();
            setDraft(null);
            setLeft(false);
          }
        }}
      />
      {offerBankName && renamed && toSave && (
        <Button
          variant="secondary"
          size="sm"
          className="self-start"
          // Keeps the focus in the field: leaving it would save what was typed first, and two
          // names would race to be the one saved.
          onMouseDown={(e) => e.preventDefault()}
          loading={
            update.isPending && update.variables?.patch.display_name === toSave
          }
          onClick={() => {
            setLeft(false);
            setDraft(toSave);
            save(toSave);
          }}
        >
          {t("accounts.manage.useBankName")}
        </Button>
      )}
    </div>
  );
}
