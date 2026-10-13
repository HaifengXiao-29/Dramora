import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { AppMessagesProvider } from "@/lib/i18n/app-client";
import { MessagesProvider } from "@/lib/i18n/client";
import type { Locale } from "@/lib/i18n/config";
import { en } from "@/lib/i18n/messages/en";
import { zhCN } from "@/lib/i18n/messages/zh-CN";
import { checkGolden } from "@/tests/support/golden-fingerprint";

/*
 * Golden English renders of the app (review item R-14, phase 2), next to
 * tests/i18n-english-golden.test.ts (phase 1, the public site). Each area's
 * tests/i18n-english-golden-<area>.test.ts renders its pages, components and
 * label outputs in English and compares them with their fingerprints
 * ("en-app/<area>/…" in tests/golden/fingerprints.json,
 * tests/support/golden-fingerprint.ts), captured from the code BEFORE the
 * phase 2 migration and never regenerated during it. The renders aren't
 * committed — scripts/golden-renders.sh regenerates them for a diff. To be
 * deleted with the phase 1 goldens.
 */

/** The day the phase 2 goldens were captured (relative dates and "this year" depend on it). */
export const GOLDEN_NOW = new Date("2026-10-13T12:00:00Z");

/** Removes every element carrying `data-slot="<slot>"`, nested children included. */
export function removeSlot(html: string, slot: string): string {
  const marker = `data-slot="${slot}"`;
  let out = html;
  for (let at = out.indexOf(marker); at !== -1; at = out.indexOf(marker)) {
    const open = out.lastIndexOf("<", at);
    const tag = /^<([a-zA-Z0-9-]+)/.exec(out.slice(open))?.[1];
    if (!tag) throw new Error(`No element around ${marker}`);
    const pattern = new RegExp(`<${tag}[\\s>/]|</${tag}>`, "g");
    pattern.lastIndex = open + 1;
    let depth = 1;
    let end = -1;
    for (let match = pattern.exec(out); match; match = pattern.exec(out)) {
      depth += match[0].startsWith("</") ? -1 : 1;
      if (depth === 0) {
        end = match.index + match[0].length;
        break;
      }
    }
    if (end === -1) throw new Error(`Unclosed <${tag}> around ${marker}`);
    out = out.slice(0, open) + out.slice(end);
  }
  return out;
}

/** The language switcher (phase 1's addition) is not part of the comparison. */
export function normalizeHtml(html: string): string {
  return removeSlot(html, "language-switcher");
}

/**
 * Renders an element the way the app's root layout wraps it: the language's
 * client and app strings around the tree (lib/i18n/client.tsx,
 * lib/i18n/app-client.tsx). Providers render no markup, so the English output
 * equals a bare render.
 */
export function renderHtml(element: ReactElement, locale: Locale = "en"): string {
  const messages = locale === "en" ? en : zhCN;
  const app = createElement(AppMessagesProvider, { locale, messages: messages.app } as Parameters<typeof AppMessagesProvider>[0], element);
  const tree = createElement(MessagesProvider, { locale, messages: messages.client } as Parameters<typeof MessagesProvider>[0], app);
  return normalizeHtml(renderToStaticMarkup(tree));
}

/**
 * What the comparison keeps of an HTML render: every element, text and
 * attribute except `class` and the drawing inside icons (`<svg>` keeps its
 * own attributes). Styling isn't copy, and without it the goldens are a
 * third of the size.
 */
export function slim(html: string): string {
  return html.replace(/ class="[^"]*"/g, "").replace(/(<svg\b[^>]*>)[\s\S]*?<\/svg>/g, "$1</svg>");
}

export const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** Checks one English render of `area` against its fingerprint ("en-app/<area>/<name>"). */
export function golden(area: string, name: string, actual: string): void {
  checkGolden(`en-app/${area}/${name}`, name.endsWith(".html") ? slim(actual) : actual);
}

/** The text a reader sees: no tags, scripts or styles; entities decoded; whitespace collapsed. */
export function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;| /g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The literal parts of every English app string (between placeholders and
 * tags) that differ from the Chinese and read as words: two or more words,
 * or one word of four letters or more.
 */
function englishFragments(): { phrases: string[]; words: string[] } {
  const phrases = new Set<string>();
  const words = new Set<string>();
  const walk = (enNode: unknown, zhNode: unknown) => {
    if (typeof enNode === "string") {
      if (enNode === zhNode) return;
      for (const part of enNode.split(/\{[^}]+\}|<\/?[a-zA-Z][a-zA-Z0-9]*>/)) {
        const fragment = part.replace(/\s+/g, " ").trim().replace(/^[\s,.;:!?·—–-]+|[\s,.;:!?·—–-]+$/g, "");
        if (/[A-Za-z]{2,}[\s'’-]+[A-Za-z]{2,}/.test(fragment) && fragment.length >= 8) phrases.add(fragment);
        else if (/^[A-Z][a-z]{3,}$/.test(fragment)) words.add(fragment);
      }
      return;
    }
    if (enNode && typeof enNode === "object") {
      for (const [key, child] of Object.entries(enNode)) walk(child, (zhNode as Record<string, unknown> | undefined)?.[key]);
    }
  };
  walk(en.app, zhCN.app);
  return { phrases: [...phrases], words: [...words].filter((word) => !KEPT.includes(word)) };
}

let fragments: ReturnType<typeof englishFragments> | null = null;

/** Names that stay as they are in Chinese copy (docs/i18n-glossary.md). */
const KEPT = ["TikTok", "YouTube", "Shorts", "Instagram", "Reels", "Stripe", "Google", "Gemini", "Kling"];

/**
 * English app copy (lib/i18n/messages/en/app) that shows up in a Chinese
 * render's visible text: must be empty. `allowed` lists the fixture's own
 * English data (titles, AI output, names) to ignore. Phrases match anywhere,
 * single words only as whole words.
 */
export function englishLeaks(text: string, allowed: readonly string[] = []): string[] {
  fragments ??= englishFragments();
  let rest = text;
  for (const data of [...allowed].sort((a, b) => b.length - a.length)) if (data) rest = rest.split(data).join(" ");
  const leaks = fragments.phrases.filter((phrase) => rest.includes(phrase));
  for (const word of fragments.words) if (new RegExp(`(?<![A-Za-z])${word}(?![A-Za-z])`).test(rest)) leaks.push(word);
  return leaks.sort();
}
