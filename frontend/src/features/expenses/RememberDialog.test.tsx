import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { server } from "@/test/server";
import { TestProviders } from "@/test/providers";
import { txn } from "./fixtures";
import { RememberDialog } from "./RememberDialog";

const row = txn({
  id: "t1",
  counterparty_name: "CORNER GROCER BRAGA 4421",
  description: "CORNER GROCER BRAGA 4421",
});
const preview = {
  pattern: "corner grocer",
  matches: 23,
  unsorted_in_month: 4,
  samples: [],
  already_sorted: 2,
  already_sorted_samples: [],
  overlaps: [{ id: "r9", pattern: "corner" }],
};

test("prefills the pattern, previews it live and saves a rule", async () => {
  const previews: unknown[] = [];
  let created: unknown;
  server.use(
    http.post("/api/v1/rules/preview", async ({ request }) => {
      previews.push(await request.json());
      return HttpResponse.json(preview);
    }),
    http.post("/api/v1/rules", async ({ request }) => {
      created = await request.json();
      return HttpResponse.json(
        {
          rule: {
            id: "r1",
            pattern: "corner grocer",
            action: "categorise",
            category_ids: ["c-food"],
            is_recurring: false,
            enabled: true,
            paused: false,
            matched_this_year: 23,
            last_match: "2026-09-27",
            created_at: "2026-09-30T00:00:00Z",
          },
          applied: 4,
        },
        { status: 201 },
      );
    }),
  );
  const user = userEvent.setup();
  render(
    <TestProviders>
      <RememberDialog
        open
        onClose={() => {}}
        month="2026-09"
        mode={{
          kind: "create",
          row,
          outcome: { kind: "category", category_id: "c-food" },
        }}
      />
    </TestProviders>,
  );
  const pattern = await screen.findByLabelText(
    "Matches when the description contains",
  );
  expect(pattern).toHaveValue("corner grocer braga");
  await user.clear(pattern);
  await user.type(pattern, "corner grocer");
  expect(
    await screen.findByText(
      "Matches 23 entries in the last 12 months · 4 unsorted in September",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/2 already sorted differently — they won’t change/),
  ).toBeInTheDocument();
  expect(screen.getByText(/Overlaps the rule “corner”/)).toBeInTheDocument();
  const buttons = screen.getAllByRole("button");
  expect(buttons.at(-1)).toHaveTextContent("Save rule");
  await user.click(screen.getByRole("button", { name: "Save rule" }));
  await waitFor(() =>
    expect(created).toMatchObject({
      pattern: "corner grocer",
      action: "categorise",
      category_ids: ["c-food"],
      apply: true,
    }),
  );
  expect(
    await screen.findByText(/Rule saved · applied to 4 other entries/),
  ).toBeInTheDocument();
});

test("offering another category turns the rule into a shortlist", async () => {
  const user = userEvent.setup();
  render(
    <TestProviders>
      <RememberDialog
        open
        onClose={() => {}}
        month="2026-09"
        mode={{
          kind: "create",
          row,
          outcome: { kind: "category", category_id: "c-health" },
        }}
      />
    </TestProviders>,
  );
  await user.click(
    await screen.findByRole("button", { name: "+ Offer another category" }),
  );
  expect(screen.getAllByLabelText(/^Category/)).toHaveLength(2);
});
