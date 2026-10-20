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

test("no copy says server or instance, or names an OAuth client: finpanel's owner isn't technical", () => {
  const jargon = strings(en as unknown as Tree).filter(([, v]) =>
    // Whole words: "for instance" is caught too, and reads better rephrased anyway.
    /\b(servers?|server's|instances?|OAuth)\b/i.test(v),
  );
  expect(jargon).toEqual([]);
});
