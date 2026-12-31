// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What one source of a program names and leaves unproven, read from its syntax. */
import { join } from "node:path";

import { CreatedRequire } from "../../src/cjs-created-require.ts";
import { isWrapperName, memberName, requireCall } from "../../src/cjs-wrapper-names.ts";
import { lexicalVariableDeclarationOf } from "../../src/ir/analysis/ast-scope.ts";
import { isModuleStatement, type ModuleStatement } from "../../src/node-library/module-statements.ts";
import { isImportMeta } from "../../src/shared/new-target-reads.ts";
import { hasUseStrictPrologue } from "../../src/shared/is-strict-function.ts";
import { ts } from "../../src/ts-api.ts";
import { COMPUTED_SPECIFIER } from "../node-lib/lib-source.mts";
import { isEsModule, unverifiedInProgram } from "./unverified.mts";

export interface ModuleReference {
  readonly specifier: string;
  /** Only a literal CommonJS vm load needs analysis of the containing Script. */
  readonly vmSource?: ts.SourceFile;
  /** Inside a function, a branch or a `try`: the program may load without it. */
  readonly conditional: boolean;
  /** Named by a `require` call, not by the ES module loader. */
  readonly required: boolean;
  /** Static ES requests have a declaration. A dynamic import never has one. */
  readonly declaration?: ModuleStatement;
}

export interface SourceFacts {
  /** Literal require.resolve requests, which query names without executing files. */
  readonly lookups: ReadonlySet<string>;
  /** The modules the source names, in source order. */
  readonly references: readonly ModuleReference[];
  readonly unverified: ReadonlySet<string>;
  readonly esModule: boolean;
  readonly strict: boolean;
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
function fixtureOf(node: ts.Node, fixtures: string | undefined): string | undefined {
  if (fixtures === undefined || !ts.isCallExpression(node) || node.expression.getText() !== "fixtures.path") return;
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
  return ts.isStringLiteralLike(argument) ? argument.text : (fixtureOf(argument, fixtures) ?? COMPUTED_SPECIFIER);
}

const runsConditionally = (node: ts.Node): boolean =>
  ts.isFunctionLike(node) ||
  ts.isIfStatement(node) ||
  ts.isConditionalExpression(node) ||
  (ts.isBinaryExpression(node) && SHORT_CIRCUITS.has(node.operatorToken.kind)) ||
  ts.isTryStatement(node) ||
  ts.isSwitchStatement(node) ||
  ts.isIterationStatement(node, false);

function lookupOf(receiver: ts.Node): string | undefined {
  const access = receiver.parent;
  if (
    !(ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) ||
    access.expression !== receiver ||
    memberName(access) !== "resolve"
  )
    return;
  const request = requireCall(access);
  return request?.call.arguments.length === 1 ? request.specifier : undefined;
}

/** Only the local require made by createRequire gets a binding in an ES module. */
function createdNames(source: ts.SourceFile) {
  const uses = CreatedRequire.of(source);
  if (!uses) return undefined;
  const calls = new Map(uses.requires.map(({ call, specifier }) => [call, specifier]));
  const names = new Set<ts.Node>([...calls.keys()].map(({ expression }) => expression));
  // A file can re-export the creator. Calls on its result still need a statically resolved target.
  let escapes = uses.passesRequire;
  for (const { what, node } of uses.unsupported) {
    if (what === "createRequire") continue;
    if (
      what === "require.resolve" &&
      (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
      lookupOf(node.expression) !== undefined
    )
      names.add(node.expression);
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

/** `fixtures` is the folder of the files that Node's tests share. */
export function sourceFacts(fileName: string, text: string, fixtures?: string): SourceFacts {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const inModule = isEsModule(source);
  const created = inModule ? createdNames(source) : undefined;
  const references: ModuleReference[] = [];
  const lookups = new Set<string>();
  const unverified = new Set<string>();
  if (created?.escapes) unverified.add("unresolved use of a created require");
  const withoutLoader = new Set<string>();
  const visit = (node: ts.Node, conditional: boolean): void => {
    const lookup =
      ts.isIdentifier(node) && (inModule ? created?.bound(node) : isWrapperName(node, "require", source))
        ? lookupOf(node)
        : undefined;
    if (lookup !== undefined) lookups.add(lookup);
    const byName = ts.isCallExpression(node) ? created?.calls.get(node) : undefined;
    const specifier = byName ?? specifierOf(node, fixtures);
    const declaration = isModuleStatement(node) ? node : undefined;
    if (specifier !== undefined) {
      const required = byName !== undefined || isRequire(node);
      const reference: ModuleReference = { specifier, conditional, required, declaration };
      const vm = !inModule && required && (specifier === "vm" || specifier === "node:vm");
      references.push(vm ? { ...reference, vmSource: source } : reference);
    }
    const reason = unverifiedInProgram(node, inModule);
    if (reason) {
      const provided =
        lookup !== undefined ||
        declaration ||
        created?.bound(node) ||
        (isImportMeta(node) &&
          ts.isPropertyAccessExpression(node.parent) &&
          ["url", "filename", "dirname", "main"].includes(node.parent.name.text));
      (provided ? withoutLoader : unverified).add(reason);
    }
    ts.forEachChild(node, (child) => visit(child, conditional || runsConditionally(node)));
  };
  visit(source, false);
  return {
    lookups,
    references,
    unverified,
    esModule: inModule,
    strict: inModule || hasUseStrictPrologue(source.statements),
    withoutLoader,
  };
}
