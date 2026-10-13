import { Fragment, type ReactNode } from "react";

import { t, type Params } from "@/lib/i18n/format";

/**
 * A message with markup around some words — a link, emphasis, a button —
 * written as tags in the dictionary: "Read the <terms>terms</terms>.". Each
 * tag name maps to a function that wraps its text; `{name}` placeholders are
 * filled first. Tags don't nest; an unknown tag is an error (the dictionary
 * tests check every tag has a renderer). Client-safe, no dependency.
 */
export type RichRenderers = Readonly<Record<string, (chunk: string) => ReactNode>>;

const TAG = /<([a-zA-Z][a-zA-Z0-9]*)>([\s\S]*?)<\/\1>/g;

export function rich(template: string, renderers: RichRenderers, params: Params = {}): ReactNode {
  const text = t(template, params);
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(TAG)) {
    const [whole, name, chunk] = match;
    const render = renderers[name];
    if (!render) throw new Error(`No renderer for <${name}> in a rich message`);
    if (match.index > last) nodes.push(text.slice(last, match.index));
    nodes.push(<Fragment key={`${name}-${match.index}`}>{render(chunk)}</Fragment>);
    last = match.index + whole.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes.length === 1 ? nodes[0] : nodes;
}

/** The tag names a rich message uses (for the dictionary parity tests). */
export function richTags(template: string): string[] {
  return [...template.matchAll(TAG)].map((match) => match[1]).sort();
}
