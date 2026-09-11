import { useHousehold } from "./useHousehold";

/**
 * The household's locale, which is what the wizard asked for — dates used to be formatted
 * with the browser's locale instead, ignoring the answer entirely.
 */
export function useLocale(): string {
  const { data } = useHousehold();
  return data?.locale || "en-GB";
}
