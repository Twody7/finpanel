import { goRestarting, validateRestartingSearch } from "./search";

test("keeps the known values and drops the rest", () => {
  expect(
    validateRestartingSearch({
      state: "required",
      boot: "b1",
      via: "setup",
      source: "file",
      since: "1700000000000",
      extra: "x",
    }),
  ).toEqual({
    state: "required",
    boot: "b1",
    via: "setup",
    source: "file",
    since: 1700000000000,
  });
});

test("a missing or unknown state reads as check, a missing boot as empty", () => {
  expect(validateRestartingSearch({})).toEqual({
    state: "check",
    boot: "",
    via: "admin",
  });
  expect(
    validateRestartingSearch({
      state: "bogus",
      boot: 7,
      via: "elsewhere",
      source: "generated",
      since: "soon",
    }),
  ).toEqual({ state: "check", boot: "", via: "admin" });
});

test("goRestarting replaces the page, so Back never returns to a spinner", () => {
  const navigate = vi.fn();
  goRestarting(navigate, { state: "restarting", boot: "b1", via: "admin" });
  expect(navigate).toHaveBeenCalledWith({
    to: "/restarting",
    search: { state: "restarting", boot: "b1", via: "admin" },
    replace: true,
  });
});

test("a check entered by waiting on a running restore says so", () => {
  expect(
    validateRestartingSearch({ state: "check", boot: "b1", from: "running" }),
  ).toEqual({ state: "check", boot: "b1", via: "admin", from: "running" });
  expect(validateRestartingSearch({ from: "elsewhere" })).not.toHaveProperty(
    "from",
  );
});
