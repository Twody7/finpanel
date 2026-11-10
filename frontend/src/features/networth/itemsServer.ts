import { http, HttpResponse, problem, server } from "@/test/server";
import type { Item, ItemIn, ItemPatch, Value, ValueIn } from "./api";

// Tests only: the items API as a small store, so a write is seen in the next read.

const OWED = new Set(["mortgage", "loan", "other_debt"]);

/** Newest first, as the API lists them. */
const newestFirst = (vs: Value[]) =>
  [...vs].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));

/** Four decimals, as the API sends money. */
const stored = (amount: string | number) => {
  const [whole, fraction = ""] = String(amount).split(".");
  return `${whole}.${fraction.padEnd(4, "0")}`;
};

export type Sent = {
  items: ItemIn[];
  patches: { id: string; body: ItemPatch }[];
  added: { itemId: string; body: ValueIn }[];
  updated: { itemId: string; valueId: string; body: ValueIn }[];
  deleted: { itemId: string; valueId: string }[];
  itemsDeleted: string[];
};

export function serveItems(
  initial: Item[] = [],
  initialValues: Record<string, Value[]> = {},
) {
  let items = [...initial];
  const values: Record<string, Value[]> = { ...initialValues };
  // An item without values listed has one: its newest, as ItemOut says.
  for (const i of items)
    values[i.id] ??= [{ id: `${i.id}-v1`, day: i.value_day, amount: i.value }];
  let next = 1;
  const sent: Sent = {
    items: [],
    patches: [],
    added: [],
    updated: [],
    deleted: [],
    itemsDeleted: [],
  };
  const refresh = (id: string) => {
    const vs = newestFirst(values[id] ?? []);
    items = items.map((i) =>
      i.id === id
        ? {
            ...i,
            value: vs[0]!.amount,
            value_day: vs[0]!.day,
            since: vs.at(-1)!.day,
          }
        : i,
    );
  };
  server.use(
    http.get("/api/v1/networth/items", () => HttpResponse.json(items)),
    http.post("/api/v1/networth/items", async ({ request }) => {
      const body = (await request.json()) as ItemIn;
      sent.items.push(body);
      const item: Item = {
        id: `new-${next++}`,
        name: body.name,
        kind: body.kind,
        side: OWED.has(body.kind) ? "owed" : "owned",
        currency: body.currency,
        liquid: body.liquid,
        value: stored(body.value),
        value_day: body.since,
        since: body.since,
      };
      items.push(item);
      values[item.id] = [
        { id: `${item.id}-v1`, day: body.since, amount: item.value },
      ];
      return HttpResponse.json(item, { status: 201 });
    }),
    http.patch("/api/v1/networth/items/:id", async ({ request, params }) => {
      const body = (await request.json()) as ItemPatch;
      const id = params.id as string;
      sent.patches.push({ id, body });
      items = items.map((i) =>
        i.id === id
          ? {
              ...i,
              ...(body.name ? { name: body.name } : {}),
              ...(body.kind ? { kind: body.kind } : {}),
              ...(body.liquid !== undefined && body.liquid !== null
                ? { liquid: body.liquid }
                : {}),
            }
          : i,
      );
      return HttpResponse.json(items.find((i) => i.id === id));
    }),
    http.delete("/api/v1/networth/items/:id", ({ params }) => {
      const id = params.id as string;
      sent.itemsDeleted.push(id);
      items = items.filter((i) => i.id !== id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get("/api/v1/networth/items/:id/values", ({ params }) =>
      HttpResponse.json(newestFirst(values[params.id as string] ?? [])),
    ),
    http.post(
      "/api/v1/networth/items/:id/values",
      async ({ request, params }) => {
        const itemId = params.id as string;
        const body = (await request.json()) as ValueIn;
        sent.added.push({ itemId, body });
        if ((values[itemId] ?? []).some((v) => v.day === body.day))
          return problem(
            409,
            "conflict",
            "There's already a value on that day",
          );
        const value = {
          id: `${itemId}-v${next++}`,
          day: body.day,
          amount: stored(body.amount),
        };
        values[itemId] = [...(values[itemId] ?? []), value];
        refresh(itemId);
        return HttpResponse.json(value, { status: 201 });
      },
    ),
    http.patch(
      "/api/v1/networth/items/:id/values/:valueId",
      async ({ request, params }) => {
        const itemId = params.id as string;
        const valueId = params.valueId as string;
        const body = (await request.json()) as ValueIn;
        sent.updated.push({ itemId, valueId, body });
        if (
          (values[itemId] ?? []).some(
            (v) => v.day === body.day && v.id !== valueId,
          )
        )
          return problem(
            409,
            "conflict",
            "There's already a value on that day",
          );
        const value = {
          id: valueId,
          day: body.day,
          amount: stored(body.amount),
        };
        values[itemId] = (values[itemId] ?? []).map((v) =>
          v.id === valueId ? value : v,
        );
        refresh(itemId);
        return HttpResponse.json(value);
      },
    ),
    http.delete("/api/v1/networth/items/:id/values/:valueId", ({ params }) => {
      const itemId = params.id as string;
      const valueId = params.valueId as string;
      sent.deleted.push({ itemId, valueId });
      values[itemId] = (values[itemId] ?? []).filter((v) => v.id !== valueId);
      refresh(itemId);
      return new HttpResponse(null, { status: 204 });
    }),
  );
  return sent;
}
