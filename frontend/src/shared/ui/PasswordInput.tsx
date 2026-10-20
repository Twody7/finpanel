import { forwardRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "./Input";

type Props = Omit<ComponentProps<typeof Input>, "type"> & {
  /**
   * For a secret that isn't a sign-in password (an encryption key): where the browser can
   * mask a text field, it is one, so password managers don't offer to save it as the login.
   * Elsewhere it stays a password field.
   */
  textMasked?: boolean;
  /** The eye's names, for a secret that isn't a password ("Show key"). */
  eyeLabels?: { show: string; hide: string };
};

const MASK = "[-webkit-text-security:disc]";

/** Whether this browser can hide a text field's characters (Chrome, Safari, Edge). */
const canMaskText = () =>
  typeof CSS !== "undefined" &&
  typeof CSS.supports === "function" &&
  CSS.supports("-webkit-text-security", "disc");

/** A password field with an eye button that reveals or hides what was typed. */
export const PasswordInput = forwardRef<HTMLInputElement, Props>(
  function PasswordInput(
    { className = "", textMasked = false, eyeLabels, ...rest },
    ref,
  ) {
    const { t } = useTranslation();
    const [visible, setVisible] = useState(false);
    const [masked] = useState(() => textMasked && canMaskText());
    return (
      // The incoming className narrows this wrapper, not the inner control: the eye sits
      // in a box around the control alone, so the control stays full width inside it and
      // a narrowed field keeps its eye adjacent.
      <div className={className}>
        <Input
          ref={ref}
          type={visible || masked ? "text" : "password"}
          className={`w-full pr-10 ${masked && !visible ? MASK : ""}`}
          {...rest}
          endAdornment={
            // Full height of the input and 32px wide: centred on the field whatever the
            // label or hint above and below it.
            <button
              type="button"
              aria-pressed={visible}
              aria-label={
                visible
                  ? (eyeLabels?.hide ?? t("common.hidePassword"))
                  : (eyeLabels?.show ?? t("common.showPassword"))
              }
              onClick={() => setVisible((v) => !v)}
              className="absolute inset-y-0 right-1 flex w-8 items-center justify-center rounded text-text-muted hover:text-text"
            >
              {visible ? <EyeOffIcon /> : <EyeIcon />}
            </button>
          }
        />
      </div>
    );
  },
);

function EyeIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 3l18 18" />
      <path d="M10.6 10.6a3 3 0 0 0 4.2 4.2" />
      <path d="M9.9 5.2A10.9 10.9 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.1" />
      <path d="M6.6 6.6C3.9 8.5 2 12 2 12s3.5 7 10 7c1.5 0 2.9-.3 4.1-.8" />
    </svg>
  );
}
