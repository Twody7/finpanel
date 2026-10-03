import type { Category } from "@/features/categories/useCategories";
import { sign } from "@/shared/decimal";
import type { TFunction } from "i18next";
import { formatMoney } from "@/shared/format";
import type { Outcome, Txn } from "../api";

export type PickerOption =
  | { kind: "possible_transfer"; key: string; peerId: string; label: string }
  | {
      kind: "category";
      key: string;
      categoryId: string;
      emoji: string;
      label: string;
      shortcut: number | null;
      group: "shortlist" | "match" | "other";
    }
  | { kind: "transfer"; key: "transfer"; label: string }
  | { kind: "excluded"; key: "excluded"; label: string };

type Input = {
  categories: Category[];
  amount: string;
  shortlist: string[];
  possibleTransfer: { id: string; label: string } | null;
  labels: { transfer: string; exclude: string };
};

/**
 * The picker's options in the order the UX review settled: the strongest suggestion first,
 * then the rule's shortlist (never a restriction: every category stays reachable below it),
 * then categories whose kind fits the money's direction, then the rest.
 */
export function buildOptions(i: Input): PickerOption[] {
  const active = i.categories
    .filter((c) => !c.archived_at)
    .sort((a, b) => a.sort_order - b.sort_order);
  const byId = new Map(active.map((c) => [c.id, c]));
  const short = i.shortlist
    .map((id) => byId.get(id))
    .filter((c): c is Category => !!c);
  const shortIds = new Set(short.map((c) => c.id));
  const wanted = sign(i.amount) < 0 ? "expense" : "income";
  const rest = active.filter((c) => !shortIds.has(c.id));
  const cat = (
    c: Category,
    group: "shortlist" | "match" | "other",
    shortcut: number | null,
  ): PickerOption => ({
    kind: "category",
    key: `c:${c.id}`,
    categoryId: c.id,
    emoji: c.emoji,
    label: c.name,
    shortcut,
    group,
  });
  return [
    ...(i.possibleTransfer
      ? [
          {
            kind: "possible_transfer" as const,
            key: `p:${i.possibleTransfer.id}`,
            peerId: i.possibleTransfer.id,
            label: i.possibleTransfer.label,
          },
        ]
      : []),
    ...short.map((c, n) => cat(c, "shortlist", n < 9 ? n + 1 : null)),
    ...rest.filter((c) => c.kind === wanted).map((c) => cat(c, "match", null)),
    ...rest.filter((c) => c.kind !== wanted).map((c) => cat(c, "other", null)),
    { kind: "transfer", key: "transfer", label: i.labels.transfer },
    { kind: "excluded", key: "excluded", label: i.labels.exclude },
  ];
}

const fold = (s: string) =>
  s.normalize("NFKD").replace(/\p{M}/gu, "").toLocaleLowerCase();

export function filterOptions(
  options: PickerOption[],
  query: string,
): PickerOption[] {
  const q = fold(query.trim());
  if (!q) return options;
  const prefix: PickerOption[] = [];
  const contains: PickerOption[] = [];
  for (const o of options) {
    const label = fold(o.label);
    if (label.startsWith(q)) prefix.push(o);
    else if (label.includes(q)) contains.push(o);
  }
  return [...prefix, ...contains];
}

export const shortcutOption = (options: PickerOption[], n: number) =>
  options.find((o) => o.kind === "category" && o.shortcut === n) ?? null;

export function outcomeOf(o: PickerOption): Outcome {
  switch (o.kind) {
    case "category":
      return { kind: "category", category_id: o.categoryId };
    case "possible_transfer":
      return { kind: "transfer", peer_id: o.peerId };
    case "transfer":
      return { kind: "transfer" };
    case "excluded":
      return { kind: "excluded" };
  }
}

type RowOptionsInput = {
  row: Txn;
  categories: Category[];
  locale: string;
  t: TFunction;
};

/** The options for one row, with the possible-transfer peer labelled in the household's format. */
export function optionsForRow({ row, categories, locale, t }: RowOptionsInput) {
  const peer = row.possible_transfer;
  return buildOptions({
    categories,
    amount: row.amount,
    shortlist: row.shortlist,
    possibleTransfer: peer
      ? {
          id: peer.id,
          label: t("expenses.picker.possibleTransfer", {
            account: peer.account_name,
            amount: formatMoney(peer.amount, peer.currency, locale, {
              signDisplay: "exceptZero",
            }),
          }),
        }
      : null,
    labels: {
      transfer: t("expenses.picker.transfer"),
      exclude: t("expenses.picker.exclude"),
    },
  });
}
