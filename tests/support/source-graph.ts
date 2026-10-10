import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

import ts from "typescript";

/**
 * A static view of the app's own source for the boundary tests
 * (tests/server-only-boundary.test.ts, tests/admin-client-imports.test.ts):
 * each module's directive, the modules it imports at runtime and the
 * environment variables it reads, parsed with the TypeScript compiler so
 * comments, strings and type-only imports can't fool it.
 */

export const ROOT = join(__dirname, "..", "..");

/** The directories whose modules end up in the Next.js app, plus its root files. */
export const APP_SOURCE_DIRS = ["app", "lib", "components"] as const;
export const APP_ROOT_FILES = ["proxy.ts", "instrumentation.ts", "next.config.ts"] as const;

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs"];

export type Directive = "use client" | "use server" | null;

export type ModuleImport = {
  /** The specifier exactly as written. */
  specifier: string;
  /** Repository-relative path of the project file it resolves to; null for packages and non-source files. */
  resolved: string | null;
  /** True for `export … from`, or when an imported binding is exported again (the module passes it on). */
  reexport: boolean;
};

export type EnvRead =
  /**
   * process.env.NAME or process.env["NAME"], also through globalThis.process
   * and the bindings of `import … from "node:process"`.
   */
  | { kind: "name"; name: string }
  /**
   * process.env[expression], destructuring, process.env or the process object
   * passed around, or "node:process" loaded by require()/import(): any name.
   */
  | { kind: "dynamic" };

export type SourceModule = {
  /** Repository-relative path with "/" separators. */
  path: string;
  directive: Directive;
  /** The first statement is `import "server-only";`. */
  startsWithServerOnly: boolean;
  /** Imports the `server-only` package anywhere (the build then refuses it in client code). */
  importsServerOnly: boolean;
  /** Imports that survive compilation (type-only imports and exports are erased). */
  imports: ModuleImport[];
  envReads: EnvRead[];
  /**
   * String literals shaped like an environment variable name (`"A_B"`), e.g.
   * a name handed to a `process.env[name]` helper.
   */
  envNameStrings: string[];
};

function toRepoPath(absolute: string): string {
  return relative(ROOT, absolute).split(sep).join("/");
}

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return listSourceFiles(path);
    return SOURCE_EXTENSIONS.some((extension) => name.endsWith(extension)) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

/** Every module of the app (app/, lib/, components/ and the root files), repository-relative. */
export function appSourceFiles(): string[] {
  return [
    ...APP_SOURCE_DIRS.flatMap((dir) => listSourceFiles(join(ROOT, dir))),
    ...APP_ROOT_FILES.map((file) => join(ROOT, file)).filter((file) => existsSync(file)),
  ]
    .map(toRepoPath)
    .sort();
}

function resolveFile(base: string): string | null {
  const candidates = [
    base,
    ...SOURCE_EXTENSIONS.map((extension) => base + extension),
    ...SOURCE_EXTENSIONS.map((extension) => join(base, `index${extension}`)),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return SOURCE_EXTENSIONS.some((extension) => candidate.endsWith(extension)) ? toRepoPath(candidate) : null;
    }
  }
  return null;
}

/** Resolves a specifier like Next.js does for this project (`@/*` → the repository root). */
export function resolveSpecifier(fromPath: string, specifier: string): string | null {
  if (specifier.startsWith("@/")) return resolveFile(join(ROOT, specifier.slice(2)));
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    return resolveFile(join(ROOT, dirname(fromPath), specifier));
  }
  return null;
}

function directiveOf(file: ts.SourceFile): Directive {
  for (const statement of file.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) break;
    const text = statement.expression.text;
    if (text === "use client" || text === "use server") return text;
  }
  return null;
}

/** An environment variable's name: upper-case words joined by "_". */
const ENV_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;

/** The Node.js `process` module, imported instead of the global. */
const PROCESS_MODULES = new Set(["process", "node:process"]);
/** Globals `process` is reachable through: globalThis.process, global.process, … */
const GLOBAL_OBJECTS = new Set(["globalThis", "global", "self", "window"]);

/**
 * The local names the process object and `process.env` go by: the global
 * `process`, plus the bindings of `import … from "node:process"`.
 */
type ProcessNames = { process: Set<string>; env: Set<string> };

/** `obj.name` or `obj["name"]`: the property's name when it's a literal. */
function accessedName(node: ts.Node): string | null {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
  return null;
}

/** `node` is the object of a property access (`node.x`, `node[x]`). */
function isAccessed(node: ts.Node): boolean {
  const parent = node.parent;
  return (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node;
}

const LOGICAL_OR_ASSIGNMENT = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

/**
 * `node` is handed on as a value (`const { env } = node`, `read(node)`,
 * `{ node }`, `a ?? node`, `return node`) rather than read or named.
 */
function isPassedOn(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    (ts.isVariableDeclaration(parent) && parent.initializer === node) ||
    (ts.isBinaryExpression(parent) &&
      LOGICAL_OR_ASSIGNMENT.has(parent.operatorToken.kind) &&
      (parent.right === node || parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken)) ||
    ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && !!parent.arguments?.includes(node as ts.Expression)) ||
    (ts.isPropertyAssignment(parent) && parent.initializer === node) ||
    ts.isShorthandPropertyAssignment(parent) ||
    ts.isSpreadElement(parent) ||
    ts.isSpreadAssignment(parent) ||
    ts.isArrayLiteralExpression(parent) ||
    ts.isReturnStatement(parent) ||
    (ts.isArrowFunction(parent) && parent.body === node) ||
    (ts.isConditionalExpression(parent) && parent.condition !== node) ||
    ts.isParenthesizedExpression(parent) ||
    ts.isAsExpression(parent) ||
    ts.isSatisfiesExpression(parent) ||
    ts.isNonNullExpression(parent) ||
    (ts.isExportAssignment(parent) && parent.expression === node) ||
    (ts.isExportSpecifier(parent) && (parent.propertyName ?? parent.name) === node)
  );
}

/** The process object: `process`, `globalThis.process` (or `["process"]`), or a binding of it. */
function isProcessObject(node: ts.Node, names: ProcessNames): boolean {
  if (ts.isIdentifier(node)) return names.process.has(node.text);
  if (accessedName(node) !== "process") return false;
  const owner = (node as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression;
  return ts.isIdentifier(owner) && GLOBAL_OBJECTS.has(owner.text);
}

/** `process.env` however the process object is spelled, or a binding of `env` from "node:process". */
function isProcessEnv(node: ts.Node, names: ProcessNames): boolean {
  if (ts.isIdentifier(node)) return names.env.has(node.text) && (isAccessed(node) || isPassedOn(node));
  if (accessedName(node) !== "env") return false;
  return isProcessObject((node as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression, names);
}

/**
 * The process object handed on as a value (`const { env } = process`,
 * `read(process)`), or indexed with a computed key: any variable can be read
 * from it then. Naming it (`process.cwd`, the `process` in `globalThis.process`)
 * isn't.
 */
function passesProcessOn(node: ts.Node, names: ProcessNames): boolean {
  if (!isProcessObject(node, names)) return false;
  const parent = node.parent;
  if (ts.isIdentifier(node) && ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (isAccessed(node)) {
    return ts.isElementAccessExpression(parent) && !ts.isStringLiteralLike(parent.argumentExpression);
  }
  return isPassedOn(node);
}

/** The local names `import … from "node:process"` binds (default, namespace, and `env`). */
function processNames(file: ts.SourceFile): ProcessNames {
  const names: ProcessNames = { process: new Set(["process"]), env: new Set() };
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (!PROCESS_MODULES.has(statement.moduleSpecifier.text) || isTypeOnlyImport(statement)) continue;
    const clause = statement.importClause;
    if (clause?.name) names.process.add(clause.name.text);
    const named = clause?.namedBindings;
    if (named && ts.isNamespaceImport(named)) names.process.add(named.name.text);
    if (named && ts.isNamedImports(named)) {
      for (const element of named.elements) {
        if (!element.isTypeOnly && (element.propertyName ?? element.name).text === "env") names.env.add(element.name.text);
      }
    }
  }
  return names;
}

/** An import declaration that compiles to nothing: `import type`, or only `type` specifiers. */
function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (!clause) return false; // a side-effect import
  if (clause.isTypeOnly) return true;
  if (clause.name) return false;
  const bindings = clause.namedBindings;
  if (!bindings || ts.isNamespaceImport(bindings)) return false;
  return bindings.elements.length > 0 && bindings.elements.every((element) => element.isTypeOnly);
}

function isTypeOnlyExport(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return true;
  const clause = node.exportClause;
  return !!clause && ts.isNamedExports(clause) && clause.elements.length > 0 && clause.elements.every((e) => e.isTypeOnly);
}

/** Parses one module's source; `path` (repository-relative) resolves its relative imports. */
export function parseSource(path: string, source: string): SourceModule {
  const kind = path.endsWith(".tsx") || path.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, kind);

  const imports: ModuleImport[] = [];
  const envReads: EnvRead[] = [];
  const envNameStrings = new Set<string>();
  /** Local names each import binds (by index into `imports`), and the local names the module exports. */
  const bindings = new Map<number, string[]>();
  const exportedLocals = new Set<string>();
  let importsServerOnly = false;
  const processRefs = processNames(file);
  /** `declared`: an import declaration, whose bindings of "node:process" processNames() follows. */
  const add = (specifier: string, reexport = false, declared = false) => {
    if (specifier === "server-only") importsServerOnly = true;
    // require("node:process"), import("node:process"), export … from "node:process": process.env under any name.
    if (!declared && PROCESS_MODULES.has(specifier)) envReads.push({ kind: "dynamic" });
    imports.push({ specifier, resolved: resolveSpecifier(path, specifier), reexport });
  };

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!isTypeOnlyImport(node)) {
        add(node.moduleSpecifier.text, false, true);
        const clause = node.importClause;
        const named = clause?.namedBindings;
        bindings.set(imports.length - 1, [
          ...(clause?.name ? [clause.name.text] : []),
          ...(named && ts.isNamespaceImport(named) ? [named.name.text] : []),
          ...(named && ts.isNamedImports(named) ? named.elements.filter((e) => !e.isTypeOnly).map((e) => e.name.text) : []),
        ]);
      }
    } else if (ts.isExportDeclaration(node) && !node.moduleSpecifier && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const element of node.exportClause.elements) exportedLocals.add((element.propertyName ?? element.name).text);
    } else if (ts.isExportAssignment(node) && ts.isIdentifier(node.expression)) {
      exportedLocals.add(node.expression.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!isTypeOnlyExport(node)) add(node.moduleSpecifier.text, true);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      add(node.moduleReference.expression.text);
    } else if (ts.isCallExpression(node)) {
      const [argument] = node.arguments;
      const dynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const requireCall = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if ((dynamicImport || requireCall) && argument && ts.isStringLiteralLike(argument)) add(argument.text);
    }

    if (ts.isStringLiteralLike(node) && ENV_NAME.test(node.text)) {
      envNameStrings.add(node.text);
    }
    if (passesProcessOn(node, processRefs)) envReads.push({ kind: "dynamic" });
    if (isProcessEnv(node, processRefs)) {
      const parent = node.parent;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        envReads.push({ kind: "name", name: parent.name.text });
      } else if (
        ts.isElementAccessExpression(parent) &&
        parent.expression === node &&
        ts.isStringLiteralLike(parent.argumentExpression)
      ) {
        envReads.push({ kind: "name", name: parent.argumentExpression.text });
      } else {
        envReads.push({ kind: "dynamic" });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);

  for (const [index, names] of bindings) {
    if (names.some((name) => exportedLocals.has(name))) imports[index].reexport = true;
  }

  const [first] = file.statements;
  const startsWithServerOnly =
    !!first &&
    ts.isImportDeclaration(first) &&
    !first.importClause &&
    ts.isStringLiteral(first.moduleSpecifier) &&
    first.moduleSpecifier.text === "server-only";

  return {
    path,
    directive: directiveOf(file),
    startsWithServerOnly,
    importsServerOnly,
    imports,
    envReads,
    envNameStrings: [...envNameStrings].sort(),
  };
}

const cache = new Map<string, SourceModule>();

/** Parses one module of the repository (repository-relative path). */
export function parseModule(path: string): SourceModule {
  let parsed = cache.get(path);
  if (!parsed) {
    parsed = parseSource(path, readFileSync(join(ROOT, path), "utf8"));
    cache.set(path, parsed);
  }
  return parsed;
}

/**
 * The modules a "use client" module pulls into the browser bundle: every
 * project module reachable through runtime imports. A "use server" module is
 * replaced by references to its actions, so the walk doesn't enter it.
 * Returns each reached module with the import chain that reaches it.
 */
export function clientGraph(entry: string, load: (path: string) => SourceModule = parseModule): Map<string, string[]> {
  const reached = new Map<string, string[]>([[entry, [entry]]]);
  const queue = [entry];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    const chain = reached.get(current) as string[];
    for (const { resolved } of load(current).imports) {
      if (!resolved || reached.has(resolved)) continue;
      if (load(resolved).directive === "use server") continue;
      reached.set(resolved, [...chain, resolved]);
      queue.push(resolved);
    }
  }
  return reached;
}
