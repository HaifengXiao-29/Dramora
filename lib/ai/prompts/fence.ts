/**
 * Fencing user-supplied text as data inside a prompt: the text goes between
 * <tag> … </tag>, and anything inside it that could close or open one of the
 * prompt's tags is neutralized ("<" → "‹", ">" → "›"), including variants with
 * whitespace, attributes or a missing ">".
 */

/** Linear time: the "/" group avoids two adjacent \s* around an optional "/" (quadratic backtracking). */
function tagPattern(tags: readonly string[]): RegExp {
  return new RegExp(`<\\s*(?:\\/\\s*)?(?:${tags.join("|")})\\b[^>]*>?`, "gi");
}

export function neutralizeTags(text: string, tags: readonly string[]): string {
  // Every bracket in the match: a nested start ("<direction </direction>") must not survive.
  return text.replace(tagPattern(tags), (tag) => tag.replaceAll("<", "‹").replaceAll(">", "›"));
}

/** Text on one line, so it can't add lines of instructions around a fence. */
export function singleLine(text: string, tags: readonly string[]): string {
  return neutralizeTags(text, tags).replace(/\s+/g, " ").trim();
}
