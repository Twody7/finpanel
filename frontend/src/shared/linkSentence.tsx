import type { ReactNode } from "react";

/** A sentence with one <link>label</link> in it (Trans drops a link component given no children). */
export function linkSentence(text: string, link: (label: string) => ReactNode) {
  const m = /^([\s\S]*)<link>([\s\S]*)<\/link>([\s\S]*)$/.exec(text);
  if (!m) return text;
  return (
    <>
      {m[1]}
      {link(m[2] ?? "")}
      {m[3]}
    </>
  );
}
