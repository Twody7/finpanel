import { isHttpsUrl } from "./url";

test.each([
  ["https://bank.example/authorize?x=1", true],
  ["https://www.google.com/device", true],
  ["javascript:alert(1)", false],
  ["JAVASCRIPT:alert(1)", false],
  ["http://bank.example/", false],
  ["data:text/html,x", false],
  ["//bank.example/", false],
  ["/relative", false],
  ["", false],
  [undefined, false],
])("isHttpsUrl(%j) is %s", (value, expected) => {
  expect(isHttpsUrl(value)).toBe(expected);
});
