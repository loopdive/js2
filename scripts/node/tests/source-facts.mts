// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What one source of a program names and leaves unproven, read from its syntax. */
import { join } from "node:path";

import * as url from "node:url";
import { loaderQuery } from "./loader-lookup.mts";
import { searchCall, type SearchCall } from "../../../src/node/commonjs/cjs-search.ts";
import {
  importedId,
  lookupCall,
  requestValues,
  type RequestContext,
} from "../../../src/node/commonjs/cjs-request-values.ts";
import { CreatedRequire } from "../../../src/node/commonjs/cjs-created-require.ts";
import { isWrapperName, memberName, requireCall, wrapperNames } from "../../../src/node/commonjs/cjs-wrapper-names.ts";
import { lexicalVariableDeclarationOf } from "../../../src/ir/analysis/ast-scope.ts";
import { isModuleStatement, type ModuleStatement } from "../../../src/node/library/module-statements.ts";
import { isImportMeta } from "../../../src/shared/new-target-reads.ts";
import { hasUseStrictPrologue } from "../../../src/shared/is-strict-function.ts";
import { ts } from "../../../src/ts-api.ts";
import { COMPUTED_SPECIFIER } from "../lib/lib-source.mts";
import { isEsModule, lacksName, unverifiedInProgram } from "./unverified.mts";

export interface ModuleReference {
  readonly specifier: string;
  /** Only a literal CommonJS vm load needs analysis of the containing Script. */
  readonly vmSource?: ts.SourceFile;
  /** Inside a function, a branch or a `try`: the program may load without it. */
  readonly conditional: boolean;
  /** Named by a `require` call, not by the ES module loader. */
  readonly required: boolean;
  /** A direct call through the unchanged CommonJS wrapper with no static name. */
  readonly computed?: boolean;
  /** Static ES requests have a declaration. A dynamic import never has one. */
  readonly declaration?: ModuleStatement;
  readonly dynamic?: ts.CallExpression;
}

export interface SourceFacts {
  /** Files read through computed paths, distinct from modules the program loads. */
  readonly reads: ReadonlySet<string>;
  readonly writes: ReadonlySet<string>;
  readonly computedLookup: boolean;
  /** Statically resolved require.resolve requests, which query names without executing files. */
  readonly runtimeLookup: boolean;
  readonly searches: readonly SearchCall[];
  /** Possible working directories. The guest still decides whether chdir runs. */
  readonly changes: readonly string[];
  readonly lookups: ReadonlySet<string>;
  /** The modules the source names, in source order. */
  readonly references: readonly ModuleReference[];
  readonly unverified: ReadonlySet<string>;
  readonly source: ts.SourceFile;
  readonly esModule: boolean;
  readonly strict: boolean;
  readonly metaResolve: boolean;
  readonly registerHooks: boolean;
  /** Doubts about the static links and names for which the Node module loader takes responsibility. */
  readonly withoutLoader: ReadonlySet<string>;
}

/** The options that a test says Node has to start with. */
export const flagsOf = (text: string): string | undefined => /\/\/ Flags:\s+(--.*)/.exec(text)?.[1]?.trim();

const SHORT_CIRCUITS = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
]);

const isRequire = (node: ts.Node): boolean =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require";

/** The file that a call of `fixtures.path` with literals names, where `fixtures` is the folder it looks in. */
function fixtureOf(node: ts.Node, fixtures: string): string | undefined {
  if (!ts.isCallExpression(node) || node.expression.getText() !== "fixtures.path") return;
  const parts = node.arguments.filter(ts.isStringLiteralLike).map(({ text }) => text);
  return parts.length === node.arguments.length ? join(fixtures, ...parts) : undefined;
}

function specifierOf(node: ts.Node, fixtures?: string): string | undefined {
  if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier)
    return ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : undefined;
  if (!ts.isCallExpression(node)) return undefined;
  const loads = node.expression.kind === ts.SyntaxKind.ImportKeyword || isRequire(node);
  const [argument] = node.arguments;
  if (!loads || !argument) return undefined;
  if (ts.isStringLiteralLike(argument)) return argument.text;
  const fixture = fixtures && fixtureOf(argument, fixtures);
  if (fixture) return fixture;
  if (isRequire(node) && isWrapperName(node.expression, "require", node.getSourceFile()))
    return requireCall(node.expression)?.specifier ?? COMPUTED_SPECIFIER;
  return COMPUTED_SPECIFIER;
}

const runsConditionally = (node: ts.Node): boolean =>
  ts.isFunctionLike(node) ||
  ts.isIfStatement(node) ||
  ts.isConditionalExpression(node) ||
  (ts.isBinaryExpression(node) && SHORT_CIRCUITS.has(node.operatorToken.kind)) ||
  ts.isTryStatement(node) ||
  ts.isSwitchStatement(node) ||
  ts.isIterationStatement(node, false);

function lookupOf(receiver: ts.Node, requests?: RequestContext): readonly string[] | undefined {
  const access = receiver.parent;
  if (
    !(ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) ||
    access.expression !== receiver ||
    memberName(access) !== "resolve"
  )
    return;
  const call = lookupCall(access);
  if (!call) return;
  const request = requireCall(access);
  if (request) return [request.specifier];
  return requests && requestValues(call.arguments[0]!, requests);
}

/** Only the local require made by createRequire gets a binding in an ES module. */
function createdNames(source: ts.SourceFile, requests?: RequestContext) {
  const uses = CreatedRequire.of(source);
  if (!uses) return undefined;
  const calls = new Map(uses.requires.map(({ call, specifier }) => [call, specifier]));
  for (const call of uses.computed) calls.set(call, COMPUTED_SPECIFIER);
  const names = new Set<ts.Node>([...calls.keys()].map(({ expression }) => expression));
  // A file can re-export the creator. Calls on its result still need a statically resolved target.
  let escapes = uses.escapes;
  for (const { what, node } of uses.unsupported) {
    if (what === "createRequire" || what === "__dirname" || what === "__filename") continue;
    const access = ts.isIdentifier(node) ? node.parent : node;
    if (
      what === "require.resolve" &&
      (ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) &&
      (lookupOf(access.expression, requests) || (requests && searchCall(access, requests)))
    )
      names.add(access.expression);
    else if (what === "require.cache" && ts.isIdentifier(node)) names.add(node);
    else escapes = true;
  }
  const declarations = new Set([...names].filter(ts.isIdentifier).map(lexicalVariableDeclarationOf));
  const bound = (node: ts.Node) =>
    ts.isIdentifier(node) &&
    (names.has(node) ||
      (ts.isVariableDeclaration(node.parent) && node.parent.name === node && declarations.has(node.parent)));
  return { calls, bound, escapes };
}

/** Allow a fixture root alone for callers inspecting only literal requests. */
export function sourceFacts(
  fileName: string,
  text: string,
  context?: RequestContext | string,
  fixtureRoot?: string,
): SourceFacts {
  const fixtures = typeof context === "string" ? context : fixtureRoot;
  const requests = typeof context === "string" ? undefined : context;
  const embedded = fileName.startsWith("data:");
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    embedded ? ts.ScriptKind.JS : undefined,
  );
  const inModule = embedded || isEsModule(source);
  const created = inModule ? createdNames(source, requests) : undefined;
  const references: ModuleReference[] = [];
  const lookups = new Set<string>();
  let runtimeLookup = false;
  let computedLookup = false;
  const reads = new Set<string>();
  const writes = new Set<string>();
  const searches: SearchCall[] = [],
    changes: string[] = [];
  const unverified = new Set<string>();
  if (created?.escapes) unverified.add("unresolved use of a created require");
  let metaResolve = false;
  let registerHooks = false;
  const withoutLoader = new Set<string>();
  const visit = (node: ts.Node, conditional: boolean): void => {
    if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && node.text === "registerHooks") registerHooks = true;
    if (requests && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.arguments[0]) {
      const { expression: receiver, name } = node.expression;
      const values = () => requestValues(node.arguments[0]!, requests) ?? [];
      if (name.text === "chdir") changes.push(...values());
      if (/^(existsSync|readFileSync|statSync|accessSync|writeFileSync)$/.test(name.text)) {
        const id = importedId(receiver);
        if (id === "fs" || id === "node:fs") {
          if (name.text === "writeFileSync") {
            const data = node.arguments[1];
            if (data && ts.isStringLiteralLike(data) && writes.size < 64 && data.text.length <= 65536)
              writes.add(data.text);
          } else for (const value of values()) reads.add(value);
        }
      }
    }
    const loader =
      ts.isIdentifier(node) &&
      (inModule
        ? created?.bound(node)
        : isWrapperName(node, "require", source) && !wrapperNames(source).replaced.has("require"));
    const search = loader && requests && searchCall(node.parent, requests);
    if (search) searches.push(search);
    const lookup = loader ? lookupOf(node, requests) : undefined;
    const query = loader && requests && !search && !lookup ? loaderQuery(node.parent, requests) : undefined;
    if (query) {
      runtimeLookup = true;
    }
    for (const name of lookup ?? query?.names ?? []) lookups.add(name);
    const byName = ts.isCallExpression(node) ? created?.calls.get(node) : undefined;
    const specifier = byName ?? specifierOf(node, fixtures);
    const declaration = isModuleStatement(node) ? node : undefined;
    const argument =
      specifier === COMPUTED_SPECIFIER &&
      requests &&
      ts.isCallExpression(node) &&
      (inModule ? byName !== undefined : wrapperNames(source).computed.includes(node)) &&
      node.arguments[0];
    const names = argument && requests && requestValues(argument, requests);
    if (byName === COMPUTED_SPECIFIER && !names) unverified.add("unresolved use of a created require");
    const dynamic =
      requests &&
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      (node.arguments.length === 1 || node.arguments.length === 2)
        ? node
        : undefined;
    const urls = dynamic && requests && requestValues(dynamic.arguments[0]!, { ...requests, url: () => url });
    if (urls?.length) {
      for (const specifier of urls) references.push({ specifier, conditional, required: false, dynamic });
    } else if (names) {
      for (const name of names) references.push({ specifier: name, conditional, required: true });
    } else if (argument && !inModule && !wrapperNames(source).replaced.has("require"))
      references.push({ specifier: COMPUTED_SPECIFIER, conditional, required: true, computed: true });
    else if (specifier !== undefined) {
      const required = byName !== undefined || isRequire(node);
      const reference: ModuleReference = { specifier, conditional, required, declaration };
      const vm = !inModule && required && (specifier === "vm" || specifier === "node:vm");
      references.push(vm ? { ...reference, vmSource: source } : reference);
    }
    const guestLookup = loader && !inModule && requests && !query && !lookup && !search && lookupCall(node.parent);
    if (guestLookup) computedLookup = true;
    const reason = unverifiedInProgram(node, inModule);
    if (reason) {
      const meta = isImportMeta(node) && ts.isPropertyAccessExpression(node.parent) && node.parent.name.text;
      metaResolve ||= meta === "resolve";
      const provided =
        guestLookup ||
        query ||
        search ||
        lookup !== undefined ||
        declaration ||
        created?.bound(node) ||
        (meta && ["url", "filename", "dirname", "main", "resolve"].includes(meta));
      (provided ? withoutLoader : unverified).add(reason);
    }
    ts.forEachChild(node, (child) => visit(child, conditional || runsConditionally(node)));
  };
  visit(source, false);
  if (computedLookup && !writes.size) unverified.add(lacksName("require"));
  return {
    computedLookup,
    lookups,
    runtimeLookup,
    reads,
    writes,
    searches,
    changes,
    references,
    unverified,
    source,
    esModule: inModule,
    strict: inModule || hasUseStrictPrologue(source.statements),
    metaResolve,
    registerHooks,
    withoutLoader,
  };
}
