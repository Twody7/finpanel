import en from "@/shared/i18n/en.json";

type Tree = { [k: string]: string | Tree | string[] };

/** Every string in the tree, as [dotted key, value]; arrays count by index. */
function strings(tree: Tree, prefix = ""): [string, string][] {
  return Object.entries(tree).flatMap(([k, v]) => {
    const key = prefix ? `${prefix}.${k}` : k;
    return typeof v === "string"
      ? [[key, v] as [string, string]]
      : strings(v as Tree, key);
  });
}

// The policy texts are legal texts, published as they are (docs/legal): not swept here.
const LEGAL = "settings.guide.enable_banking.policies.";

test("no copy says server or instance, or names an OAuth client: finpanel's owner isn't technical", () => {
  const jargon = strings(en as unknown as Tree).filter(
    ([key, v]) =>
      !key.startsWith(LEGAL) &&
      /\b(servers?|server's|instances?|OAuth)\b/i.test(v),
  );
  expect(jargon).toEqual([]);
});
