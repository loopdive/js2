// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The modules one of Node's tests loads, from the compiler's own resolver: the graph to compile, the modules js2 does
 * not provide, and what a clean finish of the program would leave unproven.
 */
import { readFileSync, realpathSync } from "node:fs";
import { builtinModules } from "node:module";
import { sep } from "node:path";

import { type KeyedProjectGraph, keyedProjectGraph, ModuleResolver, resolveAllImports } from "../../src/resolve.ts";
import { ts } from "../../src/ts-api.ts";

const EXIT_LISTENER = "process exit listeners do not run (common.mustCall and the leaked-globals check use one)";
const EXIT_STATUS = "the exit status the program sets is not observable";
const REJECTION = "an unhandled promise rejection is not reported";
const SCHEDULED = "no event loop runs scheduled callbacks";

const LISTENER_METHODS = new Set(["on", "once", "addListener", "prependListener", "prependOnceListener"]);
const EXIT_EVENTS = new Set(["exit", "beforeExit"]);
const EXIT_MEMBERS = new Set(["exit", "exitCode", "reallyExit", "abort"]);
const PROMISE_METHODS = new Set(["then", "catch", "finally"]);
const SCHEDULERS = new Set(["setTimeout", "setInterval", "setImmediate", "queueMicrotask", "nextTick"]);

/** Stands for the unknown module of `require(name)`, which counts as not provided. */
const COMPUTED_SPECIFIER = "(computed specifier)";

interface ModuleReference {
  readonly specifier: string;
  /** Inside a function, a branch or a `try`: the program may load without it. */
  readonly conditional: boolean;
}

export interface SourceFacts {
  /** The modules the source names, in source order. */
  readonly references: readonly ModuleReference[];
  readonly unverified: ReadonlySet<string>;
}

const SHORT_CIRCUITS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

const isProcess = (node: ts.Expression): boolean =>
  (ts.isIdentifier(node) && node.text === "process") ||
  (ts.isPropertyAccessExpression(node) && node.name.text === "process");

function specifierOf(node: ts.Node): string | undefined {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
    return ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : undefined;
  if (!ts.isCallExpression(node)) return undefined;
  const loads =
    node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node.expression) && node.expression.text === "require");
  const [argument] = node.arguments;
  if (!loads || !argument) return undefined;
  return ts.isStringLiteralLike(argument) ? argument.text : COMPUTED_SPECIFIER;
}

const runsConditionally = (node: ts.Node): boolean =>
  ts.isFunctionLike(node) ||
  ts.isIfStatement(node) ||
  ts.isConditionalExpression(node) ||
  (ts.isBinaryExpression(node) && SHORT_CIRCUITS.has(node.operatorToken.kind)) ||
  ts.isTryStatement(node) ||
  ts.isSwitchStatement(node) ||
  ts.isIterationStatement(node, false);

/** What `node` makes a program do that the runner cannot see the end of, or undefined. */
function unverifiedBy(node: ts.Node): string | undefined {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const { expression: receiver, name } = node.expression;
    const [event] = node.arguments;
    if (LISTENER_METHODS.has(name.text) && isProcess(receiver)) {
      const other = event && ts.isStringLiteralLike(event) && !EXIT_EVENTS.has(event.text);
      return other ? undefined : EXIT_LISTENER;
    }
    if (PROMISE_METHODS.has(name.text)) return REJECTION;
  }
  if (ts.isPropertyAccessExpression(node) && isProcess(node.expression) && EXIT_MEMBERS.has(node.name.text))
    return EXIT_STATUS;
  if (ts.isAwaitExpression(node) || node.kind === ts.SyntaxKind.AsyncKeyword) return REJECTION;
  if (node.kind === ts.SyntaxKind.ImportKeyword && ts.isCallExpression(node.parent)) return REJECTION;
  if (!ts.isIdentifier(node)) return undefined;
  if (node.text === "Promise") return REJECTION;
  return SCHEDULERS.has(node.text) ? SCHEDULED : undefined;
}

export function sourceFacts(fileName: string, text: string): SourceFacts {
  const references: ModuleReference[] = [];
  const unverified = new Set<string>();
  const visit = (node: ts.Node, conditional: boolean): void => {
    const specifier = specifierOf(node);
    if (specifier !== undefined) references.push({ specifier, conditional });
    const reason = unverifiedBy(node);
    if (reason) unverified.add(reason);
    ts.forEachChild(node, (child) => visit(child, conditional || runsConditionally(node)));
  };
  visit(ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true), false);
  return { references, unverified };
}

export interface TestGraph {
  readonly graph: KeyedProjectGraph;
  readonly entryKey: string;
  /** Modules without a source that every load of the program needs, in evaluation order. */
  readonly missingModules: readonly string[];
  /** Modules without a source, needed only by code that may never run. */
  readonly conditionalModules: readonly string[];
  readonly unverified: readonly string[];
}

/** A Node module's name without its scheme; a missing file keeps its specifier. */
const moduleName = (specifier: string): string => specifier.replace(/^node:/, "");

/** The graph of the test at `entry`; a module is provided when the resolver finds its source inside `checkout`. */
export function loadTestGraph(entry: string, checkout: string): TestGraph {
  const root = realpathSync(checkout);
  // Without `externals` the resolver would take an npm namesake (`assert`) from js2's own node_modules.
  const externals = builtinModules.flatMap((name) => [name, `node:${name}`]);
  const resolver = new ModuleResolver(root, { allowJs: true, target: "standalone", externals });
  const missing = new Set<string>();
  const conditional = new Set<string>();
  const unverified = new Set<string>();
  const visited = new Set<string>();
  /** Conditional references, followed only once everything the program always loads is known. */
  const deferred: { readonly specifier: string; readonly file: string }[] = [];
  const follow = (specifier: string, file: string, absent: Set<string>): void => {
    const target = specifier === COMPUTED_SPECIFIER ? null : resolver.resolve(specifier, file);
    if (target?.startsWith(root + sep)) visit(target, absent);
    else absent.add(moduleName(specifier));
  };
  const visit = (file: string, absent: Set<string>): void => {
    if (visited.has(file) || file.endsWith(".json")) return;
    visited.add(file);
    const facts = sourceFacts(file, readFileSync(file, "utf8"));
    for (const reason of facts.unverified) unverified.add(reason);
    for (const { specifier, conditional: mayNotRun } of facts.references) {
      if (mayNotRun) deferred.push({ specifier, file });
      else follow(specifier, file, absent);
    }
  };
  const start = realpathSync(entry);
  visit(start, missing);
  for (const { specifier, file } of deferred) follow(specifier, file, conditional);
  const graph = keyedProjectGraph(resolveAllImports(start, resolver), root, resolver);
  return {
    graph,
    entryKey: graph.fileKeys.get(resolver.canonicalize(start))!,
    missingModules: [...missing],
    conditionalModules: [...conditional].filter((name) => !missing.has(name)),
    unverified: [...unverified],
  };
}
