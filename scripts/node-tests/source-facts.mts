// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What one source of a program names and leaves unproven, read from its syntax. */
import { CreatedRequire } from "../../src/cjs-created-require.ts";
import { lexicalVariableDeclarationOf } from "../../src/ir/analysis/ast-scope.ts";
import { isModuleStatement, type ModuleStatement } from "../../src/node-library/module-statements.ts";
import { isImportMeta } from "../../src/shared/new-target-reads.ts";
import { hasUseStrictPrologue } from "../../src/shared/is-strict-function.ts";
import { ts } from "../../src/ts-api.ts";
import { COMPUTED_SPECIFIER } from "../node-lib/lib-source.mts";
import { isEsModule, unverifiedInProgram } from "./unverified.mts";

export interface ModuleReference {
  readonly specifier: string;
  /** Inside a function, a branch or a `try`: the program may load without it. */
  readonly conditional: boolean;
  /** Named by a `require` call, not by the ES module loader. */
  readonly required: boolean;
  /** Static ES requests have a declaration. A dynamic import never has one. */
  readonly declaration?: ModuleStatement;
}

export interface SourceFacts {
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

/** Only the local require made by createRequire gets a binding in an ES module. */
function createdNames(source: ts.SourceFile) {
  const uses = CreatedRequire.of(source);
  if (!uses) return undefined;
  const calls = new Map(uses.requires.map(({ call, specifier }) => [call, specifier]));
  const declarations = new Set(
    [...calls.keys()].flatMap(({ expression }) => {
      if (!ts.isIdentifier(expression)) return [];
      const declaration = lexicalVariableDeclarationOf(expression);
      return declaration ? [declaration] : [];
    }),
  );
  const bound = (node: ts.Node) =>
    ts.isIdentifier(node) &&
    ((ts.isCallExpression(node.parent) && node.parent.expression === node && calls.has(node.parent)) ||
      (ts.isVariableDeclaration(node.parent) && declarations.has(node.parent)));
  // A file can re-export the creator. Calls on its result still need a statically resolved target.
  const escapes = uses.passesRequire || uses.unsupported.some(({ what }) => what !== "createRequire");
  return { calls, bound, escapes };
}

export function sourceFacts(fileName: string, text: string): SourceFacts {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const inModule = isEsModule(source);
  const created = inModule ? createdNames(source) : undefined;
  const references: ModuleReference[] = [];
  const unverified = new Set<string>();
  if (created?.escapes) unverified.add("unresolved use of a created require");
  const withoutLoader = new Set<string>();
  const visit = (node: ts.Node, conditional: boolean): void => {
    const byName = ts.isCallExpression(node) ? created?.calls.get(node) : undefined;
    const specifier = byName ?? specifierOf(node);
    const declaration = isModuleStatement(node) ? node : undefined;
    if (specifier !== undefined)
      references.push({ specifier, conditional, required: byName !== undefined || isRequire(node), declaration });
    const reason = unverifiedInProgram(node, inModule);
    if (reason) {
      const provided =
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
    references,
    unverified,
    esModule: inModule,
    strict: inModule || hasUseStrictPrologue(source.statements),
    withoutLoader,
  };
}
