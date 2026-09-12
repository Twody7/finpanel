/** Mirrors the backend rule: 12+ chars with an uppercase letter, a lowercase letter, a digit and a symbol. */
export const PASSWORD_MIN = 12;

export type PasswordProblem =
  | "tooShort"
  | "needsUpper"
  | "needsLower"
  | "needsDigit"
  | "needsSymbol"
  | null;

export function passwordProblem(value: string): PasswordProblem {
  if (value.length < PASSWORD_MIN) return "tooShort";
  if (!/[A-Z]/.test(value)) return "needsUpper";
  if (!/[a-z]/.test(value)) return "needsLower";
  if (!/\d/.test(value)) return "needsDigit";
  if (!/[^A-Za-z0-9]/.test(value)) return "needsSymbol";
  return null;
}

/** i18n key (under `setup.account`) for a given problem. */
export const passwordProblemKey: Record<
  Exclude<PasswordProblem, null>,
  string
> = {
  tooShort: "setup.account.tooShort",
  needsUpper: "setup.account.needsUpper",
  needsLower: "setup.account.needsLower",
  needsDigit: "setup.account.needsDigit",
  needsSymbol: "setup.account.needsSymbol",
};
