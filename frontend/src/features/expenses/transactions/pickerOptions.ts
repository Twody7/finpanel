import type { Category } from "@/features/categories/useCategories";
import { sign } from "@/shared/decimal";
import type { TFunction } from "i18next";
import { formatMoney } from "@/shared/format";
import { trackerGroups } from "@/features/trackers/grouping";
import type { Tracker } from "@/features/trackers/api";
import type { Outcome, Txn } from "../api";

/** An option that gives the row an outcome. */
export type OutcomeOption = { current?: boolean } & (
  | { kind: "possible_transfer"; key: string; peerId: string; label: string }
  | {
      kind: "category";
      key: string;
      categoryId: string;
      emoji: string;
      label: string;
      group: "shortlist" | "match" | "other" | "tracker";
      /** A tracker's category: the tracker it belongs to (a group in the list). */
      trackerId?: string;
      trackerName?: string;
      /**
       * The category's kind runs against the money's direction: money in under an expense
       * counts as a refund, money out under income as a reversal. Allowed, and said so.
       */
      against?: "refund" | "reversal";
    }
  | { kind: "transfer"; key: "transfer"; label: string }
  | { kind: "excluded"; key: "excluded"; label: string }
);

/**
 * `current`: the row already has this outcome, so picking it again changes nothing.
 * `none` (No category) takes the row's outcome away: it is offered first, and only to a row
 * that has one.
 */
export type PickerOption =
  | OutcomeOption
  | { kind: "none"; key: "none"; label: string; current?: undefined };

type Input = {
  categories: Category[];
  /** Every tracker, for naming and grouping their categories; archived ones are not offered. */
  trackers?: Tracker[];
  amount: string;
  shortlist: string[];
  possibleTransfer: { id: string; label: string } | null;
  labels: { transfer: string; exclude: string };
  /** Categories only: no possible transfer, Internal transfer or Exclude. */
  categoriesOnly?: boolean;
};

/**
 * The picker's options in the order the UX review settled: the strongest suggestion first,
 * then the rule's shortlist (never a restriction: every category stays reachable below it),
 * then categories whose kind fits the money's direction, then the rest, then each active
 * tracker's categories as a group (in the tracker's order; within it, those fitting the
 * direction first, each side in its own order).
 */
export function buildOptions(i: Input): OutcomeOption[] {
  const groups = trackerGroups(i.categories, i.trackers ?? []);
  const trackerOf = new Map(
    groups.flatMap((g) => g.categories.map((c) => [c.id, g.tracker] as const)),
  );
  const active = i.categories
    .filter((c) => !c.archived_at && (!c.tracker_id || trackerOf.has(c.id)))
    .sort((a, b) => a.sort_order - b.sort_order);
  const byId = new Map(active.map((c) => [c.id, c]));
  const short = i.shortlist
    .map((id) => byId.get(id))
    .filter((c): c is Category => !!c);
  const shortIds = new Set(short.map((c) => c.id));
  const direction = sign(i.amount);
  const wanted = direction < 0 ? "expense" : "income";
  const rest = active.filter((c) => !shortIds.has(c.id) && !c.tracker_id);
  const against = (c: Category) =>
    direction > 0 && c.kind === "expense"
      ? ("refund" as const)
      : direction < 0 && c.kind === "income"
        ? ("reversal" as const)
        : undefined;
  const cat = (
    c: Category,
    group: "shortlist" | "match" | "other" | "tracker",
  ): OutcomeOption => {
    const a = against(c);
    const tr = trackerOf.get(c.id);
    return {
      kind: "category",
      key: `c:${c.id}`,
      categoryId: c.id,
      emoji: c.emoji,
      label: c.name,
      group,
      ...(tr ? { trackerId: tr.id, trackerName: tr.name } : {}),
      ...(a ? { against: a } : {}),
    };
  };
  const categoryOptions: OutcomeOption[] = [
    ...short.map((c) => cat(c, "shortlist")),
    ...rest.filter((c) => c.kind === wanted).map((c) => cat(c, "match")),
    ...rest.filter((c) => c.kind !== wanted).map((c) => cat(c, "other")),
    // Within each tracker too, the categories fitting the direction first: the list lands
    // on its first option, which must not file a cost as a reversal of income.
    ...groups.flatMap((g) => {
      const left = g.categories.filter((c) => !shortIds.has(c.id));
      return [
        ...left.filter((c) => c.kind === wanted),
        ...left.filter((c) => c.kind !== wanted),
      ].map((c) => cat(c, "tracker"));
    }),
  ];
  if (i.categoriesOnly) return categoryOptions;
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
    ...categoryOptions,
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
    // Not a category: a filter is looking for one.
    if (o.kind === "none") continue;
    const label = fold(o.label);
    if (label.startsWith(q)) prefix.push(o);
    // A category also answers to its tracker's name.
    else if (
      label.includes(q) ||
      (o.kind === "category" &&
        o.trackerName &&
        fold(o.trackerName).includes(q))
    )
      contains.push(o);
  }
  // A tracker's options stay together under one label, wherever their best match falls:
  // each sits where its tracker's first match does.
  const found = [...prefix, ...contains];
  const own = (o: PickerOption) =>
    o.kind === "category" && o.group === "tracker" ? o.trackerId : undefined;
  const seen = new Set<string>();
  return found.flatMap((o) => {
    const id = own(o);
    if (!id) return [o];
    if (seen.has(id)) return [];
    seen.add(id);
    return found.filter((x) => own(x) === id);
  });
}

export function outcomeOf(o: OutcomeOption): Outcome {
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
  trackers?: Tracker[];
  locale: string;
  t: TFunction;
  /** Categories only (a dateless entry from a shared account on a tracker's page). */
  categoriesOnly?: boolean;
};

/** Whether `o` is the outcome `row` already has. */
function isCurrent(o: OutcomeOption, row: Txn): boolean {
  switch (o.kind) {
    case "category":
      return (
        row.classification === "categorised" && row.category_id === o.categoryId
      );
    case "transfer":
      return row.classification === "transfer";
    case "excluded":
      return row.classification === "excluded";
    case "possible_transfer":
      return false;
  }
}

/**
 * Where a freshly opened (or refiltered) list lands: its first outcome the row does not have,
 * never No category (↵ on arrival must not take the outcome away).
 */
export const landingOption = (options: PickerOption[]) =>
  Math.max(
    options.findIndex((o) => !o.current && o.kind !== "none"),
    0,
  );

/**
 * The options for one row, with the possible-transfer peer labelled in the household's format
 * and the row's current outcome marked; No category first when the row has an outcome to take
 * away (never when it must keep a category: `categoriesOnly`).
 */
export function optionsForRow({
  row,
  categories,
  trackers,
  locale,
  t,
  categoriesOnly,
}: RowOptionsInput): PickerOption[] {
  const peer = row.possible_transfer;
  const options = buildOptions({
    categories,
    trackers,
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
    categoriesOnly,
  });
  const marked: PickerOption[] = options.map((o) =>
    isCurrent(o, row) ? { ...o, current: true } : o,
  );
  return row.classification !== null && !categoriesOnly
    ? [
        {
          kind: "none",
          key: "none",
          label: t("expenses.picker.noCategory"),
        },
        ...marked,
      ]
    : marked;
}
