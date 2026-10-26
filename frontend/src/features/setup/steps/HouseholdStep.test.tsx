import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HouseholdStep } from "./HouseholdStep";
import { TestProviders } from "@/test/providers";
import { server, http, HttpResponse, problem } from "@/test/server";

test("shows the API error and does not advance when saving fails", async () => {
  server.use(
    http.get("/api/v1/household", () =>
      HttpResponse.json({
        id: "h",
        name: "My household",
        base_currency: "EUR",
        locale: "en-GB",
        number_format: "auto",
        setup_completed: false,
      }),
    ),
    http.patch("/api/v1/household", () =>
      problem(422, "validation-error", "base_currency: invalid"),
    ),
  );
  const onDone = vi.fn();
  render(
    <TestProviders>
      <HouseholdStep onDone={onDone} onSkip={vi.fn()} onFinishLater={vi.fn()} />
    </TestProviders>,
  );
  await screen.findByDisplayValue("My household");
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /save & continue/i }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /base_currency: invalid/i,
  );
  expect(onDone).not.toHaveBeenCalled();
});

const household = {
  id: "h",
  name: "My household",
  base_currency: "EUR",
  locale: "en-GB",
  number_format: "auto",
  setup_completed: false,
};

/** A children backend that remembers what it was told, and answers 409 for `taken`. */
function childrenApi(
  opts: { enabled?: boolean; names?: string[]; taken?: string[] } = {},
) {
  const calls: string[] = [];
  let enabled = opts.enabled ?? false;
  const list = (opts.names ?? []).map((n, i) => ({
    id: `c${i}`,
    name: n,
    holdings: 0,
    accounts: 0,
  }));
  server.use(
    http.get("/api/v1/household", () => HttpResponse.json(household)),
    http.patch("/api/v1/household", () => {
      calls.push("PATCH household");
      return HttpResponse.json(household);
    }),
    http.get("/api/v1/household/children", () =>
      HttpResponse.json({ enabled, children: list }),
    ),
    http.put("/api/v1/household/children/enabled", async ({ request }) => {
      const body = (await request.json()) as { enabled: boolean };
      enabled = body.enabled;
      calls.push(`PUT enabled ${enabled}`);
      return HttpResponse.json({ enabled, children: list });
    }),
    http.post("/api/v1/household/children", async ({ request }) => {
      const { name } = (await request.json()) as { name: string };
      calls.push(`POST ${name}`);
      if (opts.taken?.includes(name)) return problem(409, "conflict", "taken");
      const c = { id: `n-${name}`, name, holdings: 0, accounts: 0 };
      list.push(c);
      return HttpResponse.json(c, { status: 201 });
    }),
    http.delete("/api/v1/household/children/:id", ({ params }) => {
      calls.push(`DELETE ${String(params.id)}`);
      const i = list.findIndex((c) => c.id === params.id);
      if (i >= 0) list.splice(i, 1);
      return HttpResponse.json({ moved: { holdings: 0, accounts: 0 } });
    }),
  );
  return calls;
}

function setup(
  props: Partial<React.ComponentProps<typeof HouseholdStep>> = {},
) {
  const onDone = vi.fn();
  const onSkip = vi.fn();
  render(
    <TestProviders>
      <HouseholdStep
        onDone={onDone}
        onSkip={onSkip}
        onFinishLater={vi.fn()}
        {...props}
      />
    </TestProviders>,
  );
  return { onDone, onSkip, user: userEvent.setup() };
}

const childSwitch = () =>
  screen.findByRole("switch", { name: /track children's savings/i });

test("children's savings are off by default and show no name field", async () => {
  childrenApi();
  setup();
  expect(await childSwitch()).toHaveAttribute("aria-checked", "false");
  expect(screen.queryByLabelText(/add a child/i)).not.toBeInTheDocument();
});

test("turning it on shows the name field", async () => {
  childrenApi();
  const { user } = setup();
  await user.click(await childSwitch());
  expect(screen.getByLabelText(/add a child/i)).toBeInTheDocument();
});

test("Continue saves the household, turns children on, then adds each name in order", async () => {
  const calls = childrenApi();
  const { user, onDone } = setup();
  await screen.findByDisplayValue("My household");
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Ana{Enter}");
  await user.type(screen.getByLabelText(/add a child/i), "Teo");
  // The typed name nobody pressed Add for is saved too.
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls).toEqual([
    "PATCH household",
    "PUT enabled true",
    "POST Ana",
    "POST Teo",
  ]);
});

test("a removed name is never sent", async () => {
  const calls = childrenApi();
  const { user, onDone } = setup();
  await screen.findByDisplayValue("My household");
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Ana{Enter}");
  await user.click(screen.getByRole("button", { name: /remove ana/i }));
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls.some((c) => c.startsWith("POST"))).toBe(false);
});

test("a taken name shows under it, the step stays, and a retry sends only what is left", async () => {
  const calls = childrenApi({ taken: ["Ana"] });
  const { user, onDone } = setup();
  await screen.findByDisplayValue("My household");
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Ana{Enter}");
  await user.type(screen.getByLabelText(/add a child/i), "Teo{Enter}");
  await user.click(screen.getByRole("button", { name: /continue/i }));
  expect(
    await screen.findByText("There's already a child called Ana."),
  ).toBeInTheDocument();
  expect(onDone).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: /remove ana/i }));
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls.filter((c) => c === "POST Teo")).toHaveLength(1);
  expect(calls.filter((c) => c === "PUT enabled true")).toHaveLength(1);
});

test("a duplicate typed name is refused in the field", async () => {
  childrenApi();
  const { user } = setup();
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Ana{Enter}");
  await user.type(screen.getByLabelText(/add a child/i), "ana{Enter}");
  expect(
    await screen.findByText("There's already a child called ana."),
  ).toBeInTheDocument();
});

test("turning it back off before Continue saves nothing about children", async () => {
  const calls = childrenApi();
  const { user, onDone } = setup();
  await screen.findByDisplayValue("My household");
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Ana{Enter}");
  await user.click(await childSwitch());
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls).toEqual(["PATCH household"]);
});

test("Skip sends nothing", async () => {
  const calls = childrenApi();
  const { user, onSkip } = setup();
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Ana{Enter}");
  await user.click(screen.getByRole("button", { name: /skip this step/i }));
  expect(onSkip).toHaveBeenCalled();
  expect(calls).toEqual([]);
});

test("coming back from Review fills the names and deletes a removed one", async () => {
  const calls = childrenApi({ enabled: true, names: ["Ana", "Teo"] });
  const { user, onDone } = setup();
  expect(await screen.findByText("Teo")).toBeInTheDocument();
  expect(await childSwitch()).toHaveAttribute("aria-checked", "true");
  await user.click(screen.getByRole("button", { name: /remove ana/i }));
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls).toEqual(["PATCH household", "DELETE c0"]);
});
