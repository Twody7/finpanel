import type { Txn } from "../api";

/**
 * The bank's own text for an entry, when it says more than the cleaned description. Rows show
 * the description alone; this is for the hover title and the phone sheet.
 */
export function rawText(row: Txn): string | undefined {
  const text = row.remittance_information?.trim();
  if (!text) return undefined;
  return text.toLowerCase() === row.description.trim().toLowerCase()
    ? undefined
    : text;
}
