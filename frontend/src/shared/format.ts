export const formatMoney = (
  amount: number | string,
  currency: string,
  locale: string,
) =>
  new Intl.NumberFormat(locale, { style: "currency", currency }).format(
    Number(amount),
  );

export const formatDate = (
  iso: string,
  locale: string,
  opts: Intl.DateTimeFormatOptions = {
    dateStyle: "medium",
    timeStyle: "short",
  },
) => new Intl.DateTimeFormat(locale, opts).format(new Date(iso));
