// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a program that finished could still have failed at in Node, unseen by the runner. Treat names conservatively unless
 * the binding or the operation proves that the capability is unnecessary.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { findPackageJSON } from "node:module";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";

import { lexicalVariableDeclarationOf, resolvesToSourceBinding } from "../../../src/ir/analysis/ast-scope.ts";
import { dataModule } from "../../../src/node/resolve/data-url.ts";
import { ts } from "../../../src/ts-api.ts";
import { isMemberName, NODE_GLOBALS } from "../lib/globals.mts";
import type { LibraryFile } from "../lib/lib-source.mts";
import { LIBRARY_PARAMETERS } from "../../../src/node/library/library-text.ts";

const EXIT_LISTENER = "process exit listeners do not run (common.mustCall and the leaked-globals check use one)";
const EXIT_STATUS = "the exit status the program sets is not observable";
const REJECTION = "an unhandled promise rejection is not reported";
const SCHEDULED = "no event loop runs scheduled callbacks";
const DYNAMIC_CODE = "code made from a string is not checked";
const LINKING = "the links of ES modules are not checked (paths, exported names, import attributes)";
/** A program can go on without a name, which Node defines. */
export const lacksName = (name: string): string => `js2 lacks the name ${name}, which Node defines`;

/** What a script with Node's modules hears of (`runtime/entry.js`), so that its last line tells it. */
export const SEEN_AT_END: ReadonlySet<string> = new Set([EXIT_LISTENER, EXIT_STATUS, REJECTION, SCHEDULED]);

const LISTENER_METHODS = new Set(["on", "once", "addListener", "prependListener", "prependOnceListener"]);
const EXIT_EVENTS = new Set(["exit", "beforeExit"]);
const EXIT_MEMBERS = new Set(["exit", "exitCode", "reallyExit", "abort"]);
const PROMISE_METHODS = new Set(["then", "catch", "finally"]);

/** The names a CommonJS file gets from Node, and those of their members that js2's loader has (`runtime/commonjs.js`). */
const MODULE_SCOPE: ReadonlyMap<string, ReadonlySet<string> | undefined> = new Map([
  ["require", new Set(["main", "cache"])],
  ["module", new Set(["id", "path", "exports", "filename", "loaded", "children", "parent"])],
  ["exports", undefined],
  ["__filename", undefined],
  ["__dirname", undefined],
]);

const REASON_OF_NAME = new Map<string, string>([
  ...[...NODE_GLOBALS].map((name) => [name, lacksName(name)] as const),
  ...["setTimeout", "setInterval", "setImmediate", "queueMicrotask", "nextTick"].map(
    (name) => [name, SCHEDULED] as const,
  ),
  ...["Promise", "WebAssembly", "fromAsync", "waitAsync", "AsyncDisposableStack"].map(
    (name) => [name, REJECTION] as const,
  ),
  ...["eval", "Function"].map((name) => [name, DYNAMIC_CODE] as const),
]);

const isProcess = (node: ts.Expression): boolean =>
  (ts.isIdentifier(node) && node.text === "process") ||
  (ts.isPropertyAccessExpression(node) && node.name.text === "process");

/** Whether js2 gives the CommonJS name `node` to a script, and the member read of it. */
function isProvidedUse({ text, parent }: ts.Identifier): boolean {
  const members = MODULE_SCOPE.get(text);
  return !members || !ts.isPropertyAccessExpression(parent) || members.has(parent.name.text);
}

function unverifiedName(node: ts.Identifier | ts.StringLiteralLike, inModule: boolean): string | undefined {
  const { text } = node;
  if (!ts.isIdentifier(node)) return ts.isElementAccessExpression(node.parent) ? REASON_OF_NAME.get(text) : undefined;
  const reason = REASON_OF_NAME.get(text);
  if (reason !== undefined && !NODE_GLOBALS.has(text)) return reason;
  if (isMemberName(node)) return undefined;
  if (!MODULE_SCOPE.has(text)) return reason;
  // A block binding is independent of the CommonJS wrapper.
  // Keep globalThis.exports distinct and leave require to createdNames.
  const property = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;
  if (!property && text !== "require" && lexicalVariableDeclarationOf(node)) return;
  if (!inModule) return isProvidedUse(node) ? reason : lacksName(text);
  return lacksName(text);
}

const isAsyncSyntax = (node: ts.Node): boolean =>
  ts.isAwaitExpression(node) ||
  node.kind === ts.SyntaxKind.AsyncKeyword ||
  // `for await`
  node.kind === ts.SyntaxKind.AwaitKeyword ||
  (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing) ||
  (node.kind === ts.SyntaxKind.ImportKeyword && ts.isCallExpression(node.parent));

/** The package that explicitly puts this .js file in ES module scope. */
function modulePackage(file: string): string | undefined {
  const manifest = file.endsWith(".js") && findPackageJSON(pathToFileURL(file));
  // Without a package.json, Node 22 answers undefined and Node 25 the file it was asked about.
  if (manifest && basename(manifest) === "package.json" && JSON.parse(readFileSync(manifest, "utf8")).type === "module")
    return manifest;
}

export function isEsModule(source: ts.SourceFile): boolean {
  return ts.isExternalModule(source) || source.fileName.endsWith(".mjs") || !!modulePackage(source.fileName);
}

/** With require(esm) disabled, .mjs and files explicitly marked by their
 * package are rejected before evaluation. The error text depends on syntax. */
export function deniedModule(file: string) {
  if (file.endsWith(".mjs")) return { syntax: true };
  const manifest = modulePackage(file);
  if (!manifest) return;
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  return { manifest, syntax: ts.isExternalModule(source) };
}

/** What `node`, in an ES module or not, makes a program do that the runner cannot see the end of, or undefined. */
function unverifiedBy(node: ts.Node, inModule: boolean): string | undefined {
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
  if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) return lacksName("import.meta");
  return ts.isIdentifier(node) || ts.isStringLiteralLike(node) ? unverifiedName(node, inModule) : undefined;
}

/** Whether `node` reads a `constructor`, which is `Function` on a function, for more than a member of it. */
function mayReadFunction(node: ts.Node): boolean {
  if (ts.isBindingElement(node)) return (node.propertyName ?? node.name).getText() === "constructor";
  const { parent } = node;
  const isRead =
    (ts.isPropertyAccessExpression(node) && node.name.text === "constructor") ||
    (ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      node.argumentExpression.text === "constructor");
  if (!isRead) return false;
  // Strict equality consumes the reference without calling or exposing it.
  if (ts.isBinaryExpression(parent)) {
    const op = parent.operatorToken.kind;
    return op !== ts.SyntaxKind.EqualsEqualsEqualsToken && op !== ts.SyntaxKind.ExclamationEqualsEqualsToken;
  }
  return !(ts.isPropertyAccessExpression(parent) && parent.expression === node);
}

/** A direct member read, without optional chaining or a computed name. */
function member(node: ts.Node, name: string): node is ts.PropertyAccessExpression {
  return ts.isPropertyAccessExpression(node) && !node.questionDotToken && node.name.text === name;
}

/** In Function.call.bind(Object.prototype.method), call receives the method, never Function. */
function uncurriesMethod(node: ts.Identifier): boolean {
  const call = node.parent;
  if (!member(call, "call") || call.expression !== node) return false;
  const bind = call.parent;
  if (!member(bind, "bind")) return false;
  const use = bind.parent;
  if (!ts.isCallExpression(use) || use.expression !== bind || use.questionDotToken || use.arguments.length !== 1)
    return false;
  const [method] = use.arguments;
  if (!ts.isPropertyAccessExpression(method) || method.questionDotToken || method.name.text === "constructor")
    return false;
  const proto = method.expression;
  if (!member(proto, "prototype")) return false;
  const root = proto.expression;
  if (!ts.isIdentifier(root) || resolvesToSourceBinding(root) || resolvesToSourceBinding(node)) return false;
  const prototype = PROTOTYPES.get(root.text);
  return !!prototype && typeof Object.getOwnPropertyDescriptor(prototype, method.name.text)?.value === "function";
}

const PROTOTYPES = new Map<string, object>([
  ["Object", Object.prototype],
  ["Array", Array.prototype],
  ["String", String.prototype],
]);

/** {@link unverifiedBy} for a program's own file. Node's files make no code from strings by a `constructor`. */
export function unverifiedInProgram(node: ts.Node, inModule: boolean): string | undefined {
  if (mayReadFunction(node)) return DYNAMIC_CODE;
  if (ts.isIdentifier(node) && node.text === "Function" && uncurriesMethod(node)) return undefined;
  return unverifiedBy(node, inModule);
}

const LIBRARY_NAMES = new Set(LIBRARY_PARAMETERS.split(", "));

/** The names that something in `source` binds. */
function boundNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    const { name } = node as ts.NamedDeclaration;
    if (name && ts.isIdentifier(name) && !ts.isPropertyAccessExpression(node) && !ts.isObjectLiteralElement(node))
      names.add(name.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/**
 * The same for a file of Node's `lib/`, which can start a promise for the program. js2 gives it the names of its wrapper,
 * and what those lack throws by name. A name that the file binds is taken for its own, and a member for none of the
 * global object.
 */
function readReasons({ id, text, primordials }: LibraryFile): ReadonlySet<string> {
  const reasons = new Set<string>();
  if (primordials.some((name) => /Promise|Async/.test(name))) reasons.add(REJECTION);
  const source = ts.createSourceFile(`${id}.js`, text, ts.ScriptTarget.Latest, true);
  const bound = boundNames(source);
  const visit = (node: ts.Node): void => {
    const given = ts.isIdentifier(node) && (isMemberName(node) || LIBRARY_NAMES.has(node.text) || bound.has(node.text));
    const reason = given ? undefined : unverifiedBy(node, /*inModule*/ false);
    if (reason) reasons.add(reason);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return reasons;
}

const reasonsByText = new Map<string, ReadonlySet<string>>();

/** As {@link readReasons}, for many programs that have the same files. */
export function unverifiedInLibrary(file: LibraryFile): ReadonlySet<string> {
  let reasons = reasonsByText.get(file.text);
  if (!reasons) reasonsByText.set(file.text, (reasons = readReasons(file)));
  return reasons;
}

/** Parse only. Embedded modules have no physical file to pass to Node. */
export function sourceError(file: string, input?: string): string | undefined {
  const args = input === undefined ? ["--check", file] : ["--input-type=module", "--check"];
  const { status, stderr, error } = spawnSync(process.execPath, args, {
    input,
    encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: "" },
  });
  if (error) throw error;
  if (status !== 0) return /^\w*Error\b.*$/m.exec(stderr)?.[0] ?? (stderr || "Node syntax check failed");
}

/** The files of `sources` that Node refuses to load: js2 does not report every early error. */
export function rejectedSources(sources: readonly string[]): string[] {
  return sources.flatMap((file) => {
    const data = file.startsWith("data:") ? dataModule(new URL(file)) : undefined;
    if (file.startsWith("data:") && data?.format !== "javascript") return ["Unknown data module"];
    const error = sourceError(file, data?.text);
    if (error === undefined) return [];
    return [`Node rejects the source of ${basename(file)}: ${error}`];
  });
}
