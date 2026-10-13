import { readFileSync } from "node:fs";

import ts from "typescript";

/**
 * Finds user-visible text written into a source file instead of coming from
 * the dictionaries (lib/i18n/messages; review item R-14):
 * - JSX text with letters (Latin or Chinese);
 * - string literals in JSX text attributes (aria-label, title, placeholder,
 *   alt, label);
 * - string literals passed to toast(...) / toast.success(...) etc.;
 * - with `sentences: true` (copy modules such as lib/content/tools.ts): any
 *   string or template literal with two or more words, i.e. a phrase someone
 *   reads, outside imports, type positions and object keys.
 *
 * Not flagged: punctuation and symbols only (·, —, :, …), class names and
 * other attributes, keys, ids, URLs and paths.
 */

export type Finding = { file: string; line: number; text: string; kind: string };

const TEXT_ATTRIBUTES = new Set(["aria-label", "title", "placeholder", "alt", "label", "aria-description"]);
/** Latin letters or CJK ideographs. */
const HAS_WORDS = /[A-Za-z㐀-鿿]/;
/** Two words: letters, then whitespace, then letters (a phrase). */
const PHRASE = /[A-Za-z]{2,}[^\S\n]+[A-Za-z]{2,}|[㐀-鿿]{2,}/;

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function isToastCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (ts.isIdentifier(callee)) return callee.text === "toast";
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "toast";
}

/** A literal that is a key, import, type or other non-copy position. */
function isStructural(node: ts.Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)) return true;
  if (ts.isLiteralTypeNode(parent)) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) return true;
  if (ts.isCallExpression(parent) && ts.isIdentifier(parent.expression)) {
    // Logger events, test ids and the like are identifiers, not copy.
    if (["require", "logger", "Symbol"].includes(parent.expression.text)) return true;
  }
  if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression)) {
    const object = parent.expression.expression;
    if (ts.isIdentifier(object) && object.text === "logger") return true;
  }
  if (ts.isJsxAttribute(parent)) return true; // attributes are judged by their name (below)
  // Developer-facing errors (build guards, misconfiguration) are not UI copy.
  if (ts.isNewExpression(parent) && /Error$/.test(parent.expression.getText())) return true;
  return false;
}

function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(" ");
  return null;
}

export function scanSource(file: string, code: string, options: { sentences?: boolean } = {}): Finding[] {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const findings: Finding[] = [];
  const add = (node: ts.Node, text: string, kind: string) =>
    findings.push({ file, line: lineOf(source, node), text: text.trim().slice(0, 80), kind });

  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      const text = node.getText(source);
      if (HAS_WORDS.test(text)) add(node, text, "jsx-text");
    } else if (ts.isJsxAttribute(node) && node.initializer) {
      const name = node.name.getText(source);
      const value = ts.isStringLiteral(node.initializer)
        ? node.initializer.text
        : ts.isJsxExpression(node.initializer) && node.initializer.expression
          ? literalText(node.initializer.expression)
          : null;
      if (value !== null && TEXT_ATTRIBUTES.has(name) && HAS_WORDS.test(value)) add(node, value, `attribute ${name}`);
    } else if (ts.isCallExpression(node) && isToastCall(node)) {
      const first = node.arguments[0];
      const text = first ? literalText(first) : null;
      if (text !== null && HAS_WORDS.test(text)) add(node, text, "toast");
    } else if (options.sentences) {
      const text = literalText(node);
      if (text !== null && !isStructural(node) && PHRASE.test(text)) add(node, text, "phrase");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

export function scanFile(file: string, options: { sentences?: boolean } = {}): Finding[] {
  return scanSource(file, readFileSync(file, "utf8"), options);
}
