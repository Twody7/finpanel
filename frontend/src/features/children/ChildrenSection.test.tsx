import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TestProviders } from "@/test/providers";
import { http, HttpResponse, problem, server } from "@/test/server";
import type { Child, Children } from "./api";
import { ChildrenSection } from "./ChildrenSection";

// Invented names only.
const mira: Child = { id: "c-1", name: "Mira", holdings: 2, accounts: 1 };
const maria: Child = { id: "c-2", name: "Maria", holdings: 0, accounts: 0 };

/** The household's children, as the server keeps them, and what the section sent. */
function serve(initial: Children) {
  let state = structuredClone(initial);
  const calls = {
    switched: [] as boolean[],
    added: [] as string[],
    renamed: [] as { id: string; name: string }[],
    removed: [] as string[],
  };
  server.use(
    http.get("/api/v1/household/children", () => HttpResponse.json(state)),
    http.put("/api/v1/household/children/enabled", async ({ request }) => {
      const { enabled } = (await request.json()) as { enabled: boolean };
      calls.switched.push(enabled);
      const owned = state.children.filter((c) => c.holdings || c.accounts);
      if (!enabled && owned.length === 1)
        return problem(
          409,
          "conflict",
          `Move or remove what ${owned[0]!.name} holds first: 2 holdings, 1 account.`,
        );
      state = { ...state, enabled };
      return HttpResponse.json(state);
    }),
    http.post("/api/v1/household/children", async ({ request }) => {
      const { name } = (await request.json()) as { name: string };
      calls.added.push(name);
      if (
        state.children.some((c) => c.name.toLowerCase() === name.toLowerCase())
      )
        return problem(
          409,
          "conflict",
          `There's already a child called ${name}`,
        );
      const child = { id: `c-${name}`, name, holdings: 0, accounts: 0 };
      state = { ...state, children: [...state.children, child] };
      return HttpResponse.json(child, { status: 201 });
    }),
    http.patch(
      "/api/v1/household/children/:id",
      async ({ params, request }) => {
        const { name } = (await request.json()) as { name: string };
        const id = String(params.id);
        calls.renamed.push({ id, name });
        if (state.children.some((c) => c.id !== id && c.name === name))
          return problem(
            409,
            "conflict",
            `There's already a child called ${name}`,
          );
        state = {
          ...state,
          children: state.children.map((c) =>
            c.id === id ? { ...c, name } : c,
          ),
        };
        return HttpResponse.json(state.children.find((c) => c.id === id));
      },
    ),
    http.delete("/api/v1/household/children/:id", ({ params }) => {
      const id = String(params.id);
      calls.removed.push(id);
      const gone = state.children.find((c) => c.id === id)!;
      state = { ...state, children: state.children.filter((c) => c.id !== id) };
      return HttpResponse.json({
        moved: { holdings: gone.holdings, accounts: gone.accounts },
      });
    }),
    http.get("/api/v1/settings/schema", () => HttpResponse.json([])),
  );
  return calls;
}

function show(initial: Children) {
  const calls = serve(initial);
  render(
    <TestProviders>
      <ChildrenSection />
    </TestProviders>,
  );
  return { calls, user: userEvent.setup() };
}

const card = () => screen.getByRole("region", { name: "Children's savings" });

test("off, only the header and its switch show", async () => {
  const { calls, user } = show({ enabled: false, children: [] });
  const toggle = await screen.findByRole("switch", {
    name: "Children's savings",
  });
  expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(toggle).toHaveAccessibleDescription(
    "Their own page, outside your totals.",
  );
  expect(screen.queryByLabelText("Add a child")).not.toBeInTheDocument();
  await user.click(toggle);
  await waitFor(() => expect(calls.switched).toEqual([true]));
  expect(await screen.findByText("No children yet.")).toBeInTheDocument();
  expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(screen.getByLabelText("Add a child")).toBeInTheDocument();
});

test("lists each child with what they hold, and Nothing yet", async () => {
  show({ enabled: true, children: [mira, maria] });
  const rows = await within(await screen.findByRole("list")).findAllByRole(
    "listitem",
  );
  expect(rows[0]).toHaveTextContent("Mira2 holdings · 1 account");
  expect(rows[1]).toHaveTextContent("MariaNothing yet");
  expect(
    within(rows[0]!).getByRole("button", { name: "Rename Mira" }),
  ).toBeInTheDocument();
  expect(
    within(rows[0]!).getByRole("button", { name: "Remove Mira" }),
  ).toBeInTheDocument();
});

test("switching off with a child's holdings shows the server's message and stays on", async () => {
  const { calls, user } = show({ enabled: true, children: [mira] });
  const toggle = await screen.findByRole("switch", {
    name: "Children's savings",
  });
  await screen.findByText("Mira");
  await user.click(toggle);
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent(
    "Move or remove what Mira holds first: 2 holdings, 1 account.",
  );
  expect(calls.switched).toEqual([false]);
  expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(
    within(alert).getByRole("link", { name: "Open Children" }),
  ).toHaveAttribute("href", "/children");
  // Mira owns an account: where accounts move from.
  expect(
    within(alert).getByRole("link", { name: "Open Accounts" }),
  ).toHaveAttribute("href", "/admin/accounts");
  expect(toggle).toHaveFocus();
});

test("adding a child: an empty name, a taken name, then a new one", async () => {
  const { calls, user } = show({ enabled: true, children: [mira] });
  const field = await screen.findByLabelText("Add a child");
  await user.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByText("Enter a name.")).toBeInTheDocument();
  expect(field).toHaveFocus();
  expect(calls.added).toEqual([]);

  await user.type(field, "mira{Enter}");
  expect(
    await screen.findByText("There's already a child called mira."),
  ).toBeInTheDocument();

  await user.clear(field);
  await user.type(field, "Maria{Enter}");
  await waitFor(() => expect(calls.added).toEqual(["mira", "Maria"]));
  expect(await within(card()).findByText("Maria")).toBeInTheDocument();
  expect(field).toHaveValue("");
  expect(field).toHaveFocus();
  expect(within(card()).getByRole("status")).toHaveTextContent("Maria added");
});

test("renaming inline: Esc cancels, Enter saves with a toast", async () => {
  const { calls, user } = show({ enabled: true, children: [mira, maria] });
  const rename = await screen.findByRole("button", { name: "Rename Mira" });
  await user.click(rename);
  const input = screen.getByRole("textbox", { name: "New name for Mira" });
  expect(input).toHaveFocus();
  expect(input).toHaveValue("Mira");
  await user.keyboard("{Escape}");
  expect(
    screen.queryByRole("textbox", { name: "New name for Mira" }),
  ).not.toBeInTheDocument();
  // The row is drawn again: its ✎ is a new element.
  const renameAgain = screen.getByRole("button", { name: "Rename Mira" });
  await waitFor(() => expect(renameAgain).toHaveFocus());

  await user.click(renameAgain);
  const again = screen.getByRole("textbox", { name: "New name for Mira" });
  await user.clear(again);
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("Enter a name.")).toBeInTheDocument();
  await user.type(again, "Maria{Enter}");
  expect(
    await screen.findByText("There's already a child called Maria."),
  ).toBeInTheDocument();
  await user.clear(again);
  await user.type(again, "Mirita{Enter}");
  expect(await screen.findByText("Renamed to Mirita")).toBeInTheDocument();
  expect(calls.renamed.at(-1)).toEqual({ id: "c-1", name: "Mirita" });
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Rename Mirita" })).toHaveFocus(),
  );
});

test("removing a child says what moves back, then toasts it", async () => {
  const { calls, user } = show({ enabled: true, children: [mira, maria] });
  await user.click(await screen.findByRole("button", { name: "Remove Mira" }));
  const confirm = within(
    await screen.findByRole("dialog", { name: "Remove Mira?" }),
  );
  expect(
    confirm.getByText(
      "2 holdings and 1 account move back to the household and count in your totals.",
    ),
  ).toBeInTheDocument();
  await user.click(confirm.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(calls.removed).toEqual(["c-1"]));
  expect(
    await screen.findByText(
      "Mira removed · 2 holdings and 1 account back with the household",
    ),
  ).toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByLabelText("Add a child")).toHaveFocus(),
  );

  await user.click(screen.getByRole("button", { name: "Remove Maria" }));
  const second = within(
    await screen.findByRole("dialog", { name: "Remove Maria?" }),
  );
  expect(
    second.getByText("Nothing of Maria's is recorded."),
  ).toBeInTheDocument();
  await user.click(second.getByRole("button", { name: "Remove" }));
  expect(await screen.findByText("Maria removed")).toBeInTheDocument();
  expect(await screen.findByText("No children yet.")).toBeInTheDocument();
});

test("a link to /admin#children brings the card into view once its list is in", async () => {
  const scroll = vi.fn();
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scroll;
  window.history.replaceState(null, "", "/admin#children");
  try {
    show({ enabled: true, children: [mira] });
    await screen.findByText("Mira");
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    expect(scroll.mock.contexts[0]).toBe(card());
    expect(scroll).toHaveBeenCalledWith({ block: "start" });
  } finally {
    Element.prototype.scrollIntoView = original;
    window.history.replaceState(null, "", "/");
  }
});

test("without the hash, the card leaves the page where it is", async () => {
  const scroll = vi.fn();
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scroll;
  try {
    show({ enabled: true, children: [mira] });
    await screen.findByText("Mira");
    expect(scroll).not.toHaveBeenCalled();
  } finally {
    Element.prototype.scrollIntoView = original;
  }
});

test("Enter pressed twice while a rename saves sends it once", async () => {
  const { calls, user } = show({ enabled: true, children: [mira] });
  await user.click(await screen.findByRole("button", { name: "Rename Mira" }));
  const input = screen.getByRole("textbox", { name: "New name for Mira" });
  await user.clear(input);
  await user.type(input, "Mirita{Enter}{Enter}");
  expect(await screen.findByText("Renamed to Mirita")).toBeInTheDocument();
  expect(calls.renamed).toEqual([{ id: "c-1", name: "Mirita" }]);
});
