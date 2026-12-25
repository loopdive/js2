// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a program that finished could still have failed at in Node, unseen by the runner. A rule matches a name wherever
 * it stands, also where it is shadowed: too many of these cost a pass, one too few gives a false one.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";

import { ts } from "../../src/ts-api.ts";
import type { LibraryFile } from "../node-lib/lib-source.mts";
import { LIBRARY_PARAMETERS } from "../../src/node-library/library-text.ts";

const EXIT_LISTENER = "process exit listeners do not run (common.mustCall and the leaked-globals check use one)";
const EXIT_STATUS = "the exit status the program sets is not observable";
const REJECTION = "an unhandled promise rejection is not reported";
const SCHEDULED = "no event loop runs scheduled callbacks";
const DYNAMIC_CODE = "code made from a string is not checked";
const LINKING = "the links of ES modules are not checked (paths, exported names, import attributes)";
const HOST_NAME = "js2 lacks names that Node defines, and a program can go on without them";

const LISTENER_METHODS = new Set(["on", "once", "addListener", "prependListener", "prependOnceListener"]);
const EXIT_EVENTS = new Set(["exit", "beforeExit"]);
const EXIT_MEMBERS = new Set(["exit", "exitCode", "reallyExit", "abort"]);
const PROMISE_METHODS = new Set(["then", "catch", "finally"]);
const GLOBAL_OBJECTS = new Set(["globalThis", "global"]);

/** The names a CommonJS file gets from Node. */
const MODULE_SCOPE = new Set(["require", "module", "exports", "__filename", "__dirname"]);
/** The globals Node adds to those of the language. */
const NODE_GLOBALS = new Set(Object.getOwnPropertyNames(globalThis));
for (const name of runInNewContext("Object.getOwnPropertyNames(globalThis)") as string[]) NODE_GLOBALS.delete(name);

const REASON_OF_NAME = new Map<string, string>([
  ...[...NODE_GLOBALS].map((name) => [name, HOST_NAME] as const),
  ...["setTimeout", "setInterval", "setImmediate", "queueMicrotask", "nextTick"].map(
    (name) => [name, SCHEDULED] as const,
  ),
  ...["Promise", "WebAssembly", "fromAsync", "waitAsync", "AsyncDisposableStack"].map(
    (name) => [name, REJECTION] as const,
  ),
  // `constructor` is `Function` on a function.
  ...["eval", "Function", "constructor"].map((name) => [name, DYNAMIC_CODE] as const),
]);

const isProcess = (node: ts.Expression): boolean =>
  (ts.isIdentifier(node) && node.text === "process") ||
  (ts.isPropertyAccessExpression(node) && node.name.text === "process");

/** Whether `node` is the `b` of `a.b` or a key, which names no variable; a member of the global object does. */
function isMemberName(node: ts.Identifier): boolean {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node)
    return !(ts.isIdentifier(parent.expression) && GLOBAL_OBJECTS.has(parent.expression.text));
  return (ts.isObjectLiteralElement(parent) || ts.isClassElement(parent)) && parent.name === node;
}

/** The uses of the CommonJS names that js2 provides: `require(…)`, `module.exports` and `exports.name`. */
function isProvidedUse({ text, parent }: ts.Identifier): boolean {
  if (text === "require") return ts.isCallExpression(parent);
  if (!ts.isPropertyAccessExpression(parent)) return false;
  return text === "exports" || (text === "module" && parent.name.text === "exports");
}

function unverifiedName(node: ts.Identifier | ts.StringLiteralLike, inModule: boolean): string | undefined {
  const { text } = node;
  if (!ts.isIdentifier(node)) return ts.isElementAccessExpression(node.parent) ? REASON_OF_NAME.get(text) : undefined;
  const reason = REASON_OF_NAME.get(text);
  if (reason !== undefined && reason !== HOST_NAME) return reason;
  if (isMemberName(node)) return undefined;
  return MODULE_SCOPE.has(text) && (inModule || !isProvidedUse(node)) ? HOST_NAME : reason;
}

const isAsyncSyntax = (node: ts.Node): boolean =>
  ts.isAwaitExpression(node) ||
  node.kind === ts.SyntaxKind.AsyncKeyword ||
  // `for await`
  node.kind === ts.SyntaxKind.AwaitKeyword ||
  (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing) ||
  (node.kind === ts.SyntaxKind.ImportKeyword && ts.isCallExpression(node.parent));

/** `this` of a CommonJS file outside every function: `module.exports`. */
const isModuleThis = (node: ts.Node): boolean =>
  node.kind === ts.SyntaxKind.ThisKeyword &&
  ts.isSourceFile(
    ts.getThisContainer(node, /*includeArrowFunctions*/ false, /*includeClassComputedPropertyName*/ false),
  );

/** Whether Node loads `source` as an ES module. */
export function isEsModule(source: ts.SourceFile): boolean {
  if (ts.isExternalModule(source) || source.fileName.endsWith(".mjs")) return true;
  const manifest = source.fileName.endsWith(".js") && findPackageJSON(pathToFileURL(source.fileName));
  // Without a package.json, Node 22 answers undefined and Node 25 the file it was asked about.
  return manifest && basename(manifest) === "package.json"
    ? JSON.parse(readFileSync(manifest, "utf8")).type === "module"
    : false;
}

/** What `node`, in an ES module or not, makes a program do that the runner cannot see the end of, or undefined. */
export function unverifiedBy(node: ts.Node, inModule: boolean): string | undefined {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const { expression: receiver, name } = node.expression;
    const [event] = node.arguments;
    const other = event && ts.isStringLiteralLike(event) && !EXIT_EVENTS.has(event.text);
    if (LISTENER_METHODS.has(name.text) && isProcess(receiver) && !other) return EXIT_LISTENER;
    if (PROMISE_METHODS.has(name.text)) return REJECTION;
  }
  if (ts.isPropertyAccessExpression(node) && isProcess(node.expression) && EXIT_MEMBERS.has(node.name.text))
    return EXIT_STATUS;
  if (isAsyncSyntax(node)) return REJECTION;
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) return LINKING;
  if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) return HOST_NAME;
  if (!inModule && isModuleThis(node)) return HOST_NAME;
  return ts.isIdentifier(node) || ts.isStringLiteralLike(node) ? unverifiedName(node, inModule) : undefined;
}

const LIBRARY_NAMES = new Set(LIBRARY_PARAMETERS.split(", "));

/**
 * The same for a file of Node's `lib/`, which can start a promise for the program. js2 gives it the names of its wrapper,
 * and what those lack throws by name.
 */
export function unverifiedInLibrary({ id, text, primordials }: LibraryFile): ReadonlySet<string> {
  const reasons = new Set<string>();
  if (primordials.some((name) => /Promise|Async/.test(name))) reasons.add(REJECTION);
  const visit = (node: ts.Node): void => {
    const given = ts.isIdentifier(node) && LIBRARY_NAMES.has(node.text);
    const reason = given ? undefined : unverifiedBy(node, /*inModule*/ false);
    if (reason) reasons.add(reason);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(`${id}.js`, text, ts.ScriptTarget.Latest, true));
  return reasons;
}

/** The files of `sources` that Node refuses to load: js2 does not report every early error. */
export function rejectedSources(sources: readonly string[]): string[] {
  return sources.flatMap((file) => {
    const { status, stderr } = spawnSync(process.execPath, ["--check", file], {
      encoding: "utf8",
      env: { ...process.env, NODE_OPTIONS: "" },
    });
    if (status === 0) return [];
    const error = /^\w*Error\b.*$/m.exec(stderr)?.[0] ?? stderr;
    return [`Node rejects the source of ${basename(file)}: ${error}`];
  });
}
