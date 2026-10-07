import { forwardRef, useId } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Input } from "@/shared/ui/Input";

/**
 * The check behind every type-the-name confirmation. Case-insensitive, because phones
 * capitalise the first letter and this is about intent, not spelling; inner whitespace and
 * accents must still match. The server applies the same rule to `confirm_name`.
 */
export const nameMatches = (input: string, name: string): boolean =>
  input.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase();

type Props = {
  /** The name to type: an account's display name or a bank's name. */
  name: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
};

/**
 * "Type <b>name</b> to confirm". The visible label bolds the name; the accessible name is the
 * plain sentence. Paste is allowed: the point is to stop a stray click, not to test typing.
 */
export const ConfirmNameField = forwardRef<HTMLInputElement, Props>(
  function ConfirmNameField({ name, value, onChange, disabled }, ref) {
    const { t } = useTranslation();
    const id = useId();
    return (
      <div className="flex max-w-prose flex-col gap-1.5">
        <label htmlFor={id} className="text-sm text-text">
          <Trans
            i18nKey="accounts.delete.typeLabel"
            values={{ name }}
            components={{ b: <b className="font-semibold" /> }}
          />
        </label>
        <Input
          ref={ref}
          id={id}
          hideLabel
          label={t("accounts.delete.typeLabelPlain", { name })}
          value={value}
          disabled={disabled}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
    );
  },
);
