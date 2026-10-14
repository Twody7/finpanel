import i18n from "@/shared/i18n";
import { ApiError } from "./errors";
import { errorMessage } from "./errorMessage";

const t = i18n.t.bind(i18n);

test("the API's detail wins, then its title", () => {
  expect(
    errorMessage(
      new ApiError(422, "unprocessable", "Unprocessable", "Bad file"),
      t,
    ),
  ).toBe("Bad file");
  expect(errorMessage(new ApiError(500, "error", "boom", ""), t)).toBe("boom");
});

test("an error with neither (nginx's own page over HTTP/2) says which status came back", () => {
  expect(errorMessage(new ApiError(413, "error", "", ""), t)).toBe(
    "Something went wrong (HTTP 413). Try again. If it keeps happening, whoever set up finpanel can find the details in its web and api logs.",
  );
});

test("a failure with no HTTP answer stays generic", () => {
  expect(errorMessage(new TypeError("Failed to fetch"), t)).toBe(
    "Something went wrong",
  );
});
