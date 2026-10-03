/**
 * Mirrors the backend's normalise() in modules/expenses/normalise.py: the Remember dialog
 * pre-fills the same text a rule will match. Keep the two in step.
 */
export function normalise(text: string | null | undefined): string {
  if (!text) return "";
  const folded = text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  return folded
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter((t) => t && !/\p{Nd}/u.test(t))
    .join(" ");
}

export const matchText = (
  counterparty: string | null | undefined,
  remittance: string | null | undefined,
) => normalise(counterparty) || normalise(remittance);
