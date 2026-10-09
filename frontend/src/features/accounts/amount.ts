/**
 * A stored amount ("2300.0000", scale 4) as an input shows it: at least two decimals, and more
 * only when they are not zeros ("0.1234" stays whole, "5.1200" becomes "5.12"). By string,
 * never through Number, so an edit can never silently shorten a stored value.
 */
export function amountForInput(value: string): string {
  const [whole = "0", fraction = ""] = value.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return `${whole}.${trimmed.padEnd(2, "0")}`;
}
