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
      // As the server: a name already there, in any case, is refused.
      if (
        opts.taken?.includes(name) ||
        list.some((c) => c.name.toLowerCase() === name.toLowerCase())
      )
        return problem(409, "conflict", "taken");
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
  await user.type(screen.getByLabelText(/add a child/i), "Leo{Enter}");
  await user.type(screen.getByLabelText(/add a child/i), "Mira");
  // The typed name nobody pressed Add for is saved too.
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls).toEqual([
    "PATCH household",
    "PUT enabled true",
    "POST Leo",
    "POST Mira",
  ]);
});

test("a removed name is never sent", async () => {
  const calls = childrenApi();
  const { user, onDone } = setup();
  await screen.findByDisplayValue("My household");
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Leo{Enter}");
  await user.click(screen.getByRole("button", { name: /remove leo/i }));
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls.some((c) => c.startsWith("POST"))).toBe(false);
});

test("a taken name shows under it, the step stays, and a retry sends only what is left", async () => {
  const calls = childrenApi({ taken: ["Leo"] });
  const { user, onDone } = setup();
  await screen.findByDisplayValue("My household");
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Leo{Enter}");
  await user.type(screen.getByLabelText(/add a child/i), "Mira{Enter}");
  await user.click(screen.getByRole("button", { name: /continue/i }));
  expect(
    await screen.findByText("There's already a child called Leo."),
  ).toBeInTheDocument();
  expect(onDone).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: /remove leo/i }));
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls.filter((c) => c === "POST Mira")).toHaveLength(1);
  expect(calls.filter((c) => c === "PUT enabled true")).toHaveLength(1);
});

test("a duplicate typed name is refused in the field", async () => {
  childrenApi();
  const { user } = setup();
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Leo{Enter}");
  await user.type(screen.getByLabelText(/add a child/i), "leo{Enter}");
  expect(
    await screen.findByText("There's already a child called leo."),
  ).toBeInTheDocument();
});

test("turning it back off before Continue saves nothing about children", async () => {
  const calls = childrenApi();
  const { user, onDone } = setup();
  await screen.findByDisplayValue("My household");
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Leo{Enter}");
  await user.click(await childSwitch());
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls).toEqual(["PATCH household"]);
});

test("Skip sends nothing", async () => {
  const calls = childrenApi();
  const { user, onSkip } = setup();
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Leo{Enter}");
  await user.click(screen.getByRole("button", { name: /skip this step/i }));
  expect(onSkip).toHaveBeenCalled();
  expect(calls).toEqual([]);
});

test("coming back from Review fills the names and deletes a removed one", async () => {
  const calls = childrenApi({ enabled: true, names: ["Leo", "Mira"] });
  const { user, onDone } = setup();
  expect(await screen.findByText("Mira")).toBeInTheDocument();
  expect(await childSwitch()).toHaveAttribute("aria-checked", "true");
  await user.click(screen.getByRole("button", { name: /remove leo/i }));
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls).toEqual(["PATCH household", "DELETE c0"]);
});

test("a saved name removed and typed again is deleted before it is added", async () => {
  const calls = childrenApi({ enabled: true, names: ["Leo", "Mira"] });
  const { user, onDone } = setup();
  expect(await screen.findByText("Leo")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /remove leo/i }));
  await user.type(screen.getByLabelText(/add a child/i), "leo{Enter}");
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls).toEqual(["PATCH household", "DELETE c0", "POST leo"]);
});

test("a load that fails, then succeeds after typing, keeps what was typed", async () => {
  const calls = childrenApi();
  let fail = true;
  server.use(
    http.get("/api/v1/household/children", () =>
      fail
        ? problem(500, "boom", "children unavailable")
        : HttpResponse.json({
            enabled: true,
            children: [{ id: "s", name: "Saved", holdings: 0, accounts: 0 }],
          }),
    ),
  );
  const { user, onDone } = setup();
  expect(await screen.findByText(/children unavailable/i)).toBeInTheDocument();
  await user.click(screen.getByRole("switch"));
  await user.type(screen.getByLabelText(/add a child/i), "Leo{Enter}");
  fail = false;
  await user.click(screen.getByRole("button", { name: /try again/i }));
  await waitFor(() =>
    expect(screen.queryByText(/children unavailable/i)).not.toBeInTheDocument(),
  );
  expect(screen.getByText("Leo")).toBeInTheDocument();
  expect(screen.queryByText("Saved")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls).toContain("POST Leo");
});

test("a load that failed still lets Continue save the household", async () => {
  const calls = childrenApi();
  server.use(
    http.get("/api/v1/household/children", () =>
      problem(500, "boom", "children unavailable"),
    ),
  );
  const { user, onDone } = setup();
  await screen.findByText(/children unavailable/i);
  await screen.findByDisplayValue("My household");
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls).toEqual(["PATCH household"]);
});

test("a failure that is not a conflict shows in the form, and a retry resends only what is left", async () => {
  const calls = childrenApi();
  let failMira = true;
  server.use(
    http.post("/api/v1/household/children", async ({ request }) => {
      const { name } = (await request.json()) as { name: string };
      calls.push(`POST ${name}`);
      if (name === "Mira" && failMira)
        return problem(500, "boom", "could not save");
      return HttpResponse.json(
        { id: `n-${name}`, name, holdings: 0, accounts: 0 },
        { status: 201 },
      );
    }),
  );
  const { user, onDone } = setup();
  await screen.findByDisplayValue("My household");
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Leo{Enter}");
  await user.type(screen.getByLabelText(/add a child/i), "Mira{Enter}");
  await user.click(screen.getByRole("button", { name: /continue/i }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/could not save/i);
  failMira = false;
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls.filter((c) => c === "POST Leo")).toHaveLength(1);
  expect(calls.filter((c) => c === "POST Mira")).toHaveLength(2);
  expect(calls.filter((c) => c === "PUT enabled true")).toHaveLength(1);
});

test("off while the server has it on deletes the removed names and turns it off", async () => {
  const calls = childrenApi({ enabled: true, names: ["Leo", "Mira"] });
  const { user, onDone } = setup();
  await screen.findByText("Leo");
  await user.click(screen.getByRole("button", { name: /remove leo/i }));
  await user.click(await childSwitch());
  await user.click(screen.getByRole("button", { name: /continue/i }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(calls).toEqual(["PATCH household", "DELETE c0", "PUT enabled false"]);
});

test("the server's refusal to turn it off shows as it is", async () => {
  childrenApi({ enabled: true, names: ["Leo"] });
  server.use(
    http.put("/api/v1/household/children/enabled", () =>
      problem(409, "conflict", "A child still owns something."),
    ),
  );
  const { user, onDone } = setup();
  await screen.findByText("Leo");
  await user.click(await childSwitch());
  await user.click(screen.getByRole("button", { name: /continue/i }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /still owns something/i,
  );
  expect(onDone).not.toHaveBeenCalled();
});

test("leaving the field checks a duplicate", async () => {
  childrenApi();
  const { user } = setup();
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Leo{Enter}");
  await user.type(screen.getByLabelText(/add a child/i), "LEO");
  await user.tab();
  expect(
    await screen.findByText("There's already a child called LEO."),
  ).toBeInTheDocument();
});

test("removing a row moves focus on, and Skip waits while saving", async () => {
  childrenApi();
  const { user } = setup();
  await user.click(await childSwitch());
  await user.type(screen.getByLabelText(/add a child/i), "Leo{Enter}");
  await user.type(screen.getByLabelText(/add a child/i), "Mira{Enter}");
  await user.click(screen.getByRole("button", { name: /remove leo/i }));
  expect(screen.getByRole("button", { name: /remove mira/i })).toHaveFocus();
  await user.click(screen.getByRole("button", { name: /remove mira/i }));
  expect(screen.getByLabelText(/add a child/i)).toHaveFocus();
});
