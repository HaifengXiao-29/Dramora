/**
 * Chinese text uses full-width punctuation: "你好，我" — never "你好,我". The
 * 2026-10-29 benchmark run found claude-sonnet-5-5 writing half-width marks
 * between Chinese characters about 22 times an episode (claude-opus-5-5
 * almost never). Fixed deterministically on the model's answer, before it is
 * validated (so every length limit applies to the fixed text): a half-width
 * , ? ! : ; next to a Chinese character or Chinese punctuation becomes its
 * full-width form, without the spaces around it, and a ( ) pair becomes （）
 * when it holds or touches Chinese. Anything else — English text, numbers
 * ("3:30", "1,000"), periods, quotes, a parenthesis without its pair — is left
 * as it is. Only new AI output goes through here, never stored scripts or a
 * user's own edits.
 */

const FULL_WIDTH: Readonly<Record<string, string>> = { ",": "，", "?": "？", "!": "！", ":": "：", ";": "；" };

/** Chinese characters and the Chinese marks that sit next to them (full-width punctuation, CJK quotes and brackets). */
const CHINESE = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef\u201c\u201d\u2018\u2019]/;
const HAS_HAN = /[\u3400-\u9fff\uf900-\ufaff]/;

const isChinese = (char: string | undefined) => char !== undefined && CHINESE.test(char);

/** `text` with the half-width marks of its Chinese passages made full-width. */
export function fullWidthPunctuation(text: string): string {
  if (!HAS_HAN.test(text)) return text;
  const paired = text.replace(/\(([^()]*)\)/g, (match, inner: string, offset: number) => {
    const before = text[offset - 1];
    const after = text[offset + match.length];
    return HAS_HAN.test(inner) || isChinese(before) || isChinese(after) ? `（${inner}）` : match;
  });

  let out = "";
  for (let i = 0; i < paired.length; i += 1) {
    const char = paired[i];
    const full = FULL_WIDTH[char];
    if (!full) {
      out += char;
      continue;
    }
    let next = i + 1;
    while (paired[next] === " ") next += 1;
    // The last character before the mark, spaces skipped ("你好 , OK" counts as after 好).
    const before = out.trimEnd().at(-1);
    if (isChinese(before) || isChinese(paired[next])) {
      out = out.replace(/ +$/, "") + full;
      i = next - 1;
    } else {
      out += char;
    }
  }
  return out;
}

/** A copy of a model's answer with every string passed through fullWidthPunctuation (keys untouched). */
export function withFullWidthPunctuation(value: unknown): unknown {
  if (typeof value === "string") return fullWidthPunctuation(value);
  if (Array.isArray(value)) return value.map(withFullWidthPunctuation);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withFullWidthPunctuation(entry)]));
  }
  return value;
}
