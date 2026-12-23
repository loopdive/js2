// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The modules one of Node's tests loads, from the compiler's own resolver: the program to compile, the modules js2 does
 * not provide, and what a clean finish of the program would leave unproven.
 */
import { readFileSync, realpathSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { sep } from "node:path";

import type { ProjectModuleResolutions } from "../../src/checker/multi-file-paths.ts";
import { keyedProjectGraph, ModuleResolver, resolveAllImports } from "../../src/resolve.ts";
import { ts } from "../../src/ts-api.ts";
import { commonJsProgram, type RequireTarget } from "../node-lib/commonjs.mts";
import type { NodeLibrary } from "../node-lib/lib-source.mts";
import { missingParts } from "../node-lib/program.mts";
import { isEsModule, unverifiedBy } from "./unverified.mts";

/** Stands for the unknown module of `require(name)`, which counts as not provided. */
const COMPUTED_SPECIFIER = "(computed specifier)";

interface ModuleReference {
  readonly specifier: string;
  /** Inside a function, a branch or a `try`: the program may load without it. */
  readonly conditional: boolean;
  /** Named by a `require` call, not by the ES module loader. */
  readonly required: boolean;
}

export interface SourceFacts {
  /** The modules the source names, in source order. */
  readonly references: readonly ModuleReference[];
  readonly unverified: ReadonlySet<string>;
  readonly esModule: boolean;
}

const SHORT_CIRCUITS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

const isRequire = (node: ts.Node): boolean =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require";

function specifierOf(node: ts.Node): string | undefined {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
    return ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : undefined;
  if (!ts.isCallExpression(node)) return undefined;
  const loads = node.expression.kind === ts.SyntaxKind.ImportKeyword || isRequire(node);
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

export function sourceFacts(fileName: string, text: string): SourceFacts {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const inModule = isEsModule(source);
  const references: ModuleReference[] = [];
  const unverified = new Set<string>();
  const visit = (node: ts.Node, conditional: boolean): void => {
    const specifier = specifierOf(node);
    if (specifier !== undefined) references.push({ specifier, conditional, required: isRequire(node) });
    const reason = unverifiedBy(node, inModule);
    if (reason) unverified.add(reason);
    ts.forEachChild(node, (child) => visit(child, conditional || runsConditionally(node)));
  };
  visit(source, false);
  return { references, unverified, esModule: inModule };
}

/** What the compile of a test takes: its sources by key, and what each import of a source names. */
export interface TestProgram {
  readonly files: Record<string, string>;
  readonly entryKey: string;
  readonly projectResolutions: ProjectModuleResolutions;
}

export interface TestGraph {
  readonly program: TestProgram;
  /** Modules without a source that every load of the program needs, in evaluation order. */
  readonly missingModules: readonly string[];
  /** Modules without a source, needed only by code that may never run. */
  readonly conditionalModules: readonly string[];
  readonly unverified: readonly string[];
  /** The JavaScript files of the graph. */
  readonly sources: readonly string[];
}

/** Whether Node's `require(specifier)` in `file` loads `target`: the compiler's resolver tries more extensions. */
function nodeRequires(specifier: string, file: string, target: string): boolean {
  try {
    return realpathSync(createRequire(file).resolve(specifier)) === target;
  } catch {
    return false;
  }
}

/** A Node module's name without its scheme; a missing file keeps its specifier. */
const moduleName = (specifier: string): string => specifier.replace(/^node:/, "");

/** The files of an ES module graph as the compiler links them itself. */
function linkedProgram(start: string, root: string, resolver: ModuleResolver): TestProgram {
  const { files, fileKeys, projectResolutions } = keyedProjectGraph(resolveAllImports(start, resolver), root, resolver);
  return { files, entryKey: fileKeys.get(resolver.canonicalize(start))!, projectResolutions };
}

/**
 * The graph of the test at `entry`. A module is provided when the resolver finds its source inside `checkout`, or when a
 * CommonJS test requires one of Node's own that loads on js2's bindings (`scripts/node-lib`).
 */
export function loadTestGraph(entry: string, checkout: string, library: NodeLibrary): TestGraph {
  const root = realpathSync(checkout);
  const start = realpathSync(entry);
  // Without `externals` the resolver would take an npm namesake (`assert`) from js2's own node_modules.
  const externals = builtinModules.flatMap((name) => [name, `node:${name}`]);
  const resolver = new ModuleResolver(root, { allowJs: true, target: "standalone", externals });
  const missing = new Set<string>();
  const conditional = new Set<string>();
  const unverified = new Set<string>();
  /** The files of the graph, each with what its specifiers name. */
  const files = new Map<string, Map<string, RequireTarget>>();
  /** Conditional references, followed only once everything the program always loads is known. */
  const deferred: { readonly reference: ModuleReference; readonly file: string }[] = [];
  let esModules = false;
  const isProvided = (name: string): boolean =>
    builtinModules.includes(name) && missingParts(library, name).length === 0;
  const follow = ({ specifier, required }: ModuleReference, file: string, absent: Set<string>): void => {
    const target = specifier === COMPUTED_SPECIFIER ? null : resolver.resolve(specifier, file);
    if (target?.startsWith(root + sep) && (!required || nodeRequires(specifier, file, target))) {
      files.get(file)!.set(specifier, { file: target });
      visit(target, absent);
      return;
    }
    const builtin = moduleName(specifier);
    if (required && isProvided(builtin)) files.get(file)!.set(specifier, { builtin });
    else absent.add(builtin);
  };
  const visit = (file: string, absent: Set<string>): void => {
    if (files.has(file)) return;
    files.set(file, new Map());
    if (file.endsWith(".json")) return;
    const facts = sourceFacts(file, readFileSync(file, "utf8"));
    esModules ||= facts.esModule;
    for (const reason of facts.unverified) unverified.add(reason);
    for (const reference of facts.references) {
      if (reference.conditional) deferred.push({ reference, file });
      else follow(reference, file, absent);
    }
  };
  visit(start, missing);
  for (const { reference, file } of deferred) follow(reference, file, conditional);
  const script = { files: {} as Record<string, string>, entryKey: "./test.js", projectResolutions: {} };
  if (!esModules) script.files[script.entryKey] = commonJsProgram(library, files, start, root);
  return {
    program: esModules ? linkedProgram(start, root, resolver) : script,
    missingModules: [...missing],
    conditionalModules: [...conditional].filter((name) => !missing.has(name)),
    unverified: [...unverified],
    sources: [...files.keys()].filter((file) => !file.endsWith(".json")),
  };
}
