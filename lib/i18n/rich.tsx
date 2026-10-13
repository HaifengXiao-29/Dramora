import { Fragment, type ReactNode } from "react";

import { t, type Params } from "@/lib/i18n/format";

/**
 * A message with markup around some words — a link, emphasis, a button —
 * written as tags in the dictionary: "Read the <terms>terms</terms>.". Each
 * tag name maps to a function that wraps its text. Tags are found in the
 * template only, and `{name}` placeholders are filled in each piece
 * afterwards, so a value (a title, a name — data) can never become markup.
 * Tags don't nest; an unknown tag is an error (the dictionary tests check
 * every tag has a renderer). Client-safe, no dependency.
 */
export type RichRenderers = Readonly<Record<string, (chunk: string) => ReactNode>>;

const TAG = /<([a-zA-Z][a-zA-Z0-9]*)>([\s\S]*?)<\/\1>/g;

export function rich(template: string, renderers: RichRenderers, params: Params = {}): ReactNode {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of template.matchAll(TAG)) {
    const [whole, name, chunk] = match;
    const render = renderers[name];
    if (!render) throw new Error(`No renderer for <${name}> in a rich message`);
    if (match.index > last) nodes.push(t(template.slice(last, match.index), params));
    nodes.push(<Fragment key={`${name}-${match.index}`}>{render(t(chunk, params))}</Fragment>);
    last = match.index + whole.length;
  }
  if (last < template.length) nodes.push(t(template.slice(last), params));
  return nodes.length === 1 ? nodes[0] : nodes;
}

/** The tag names a rich message uses (for the dictionary parity tests). */
export function richTags(template: string): string[] {
  return [...template.matchAll(TAG)].map((match) => match[1]).sort();
}
