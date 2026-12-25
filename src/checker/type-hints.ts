// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9018) A declared type is a hint: where it is wrong at run time, the program does what its JavaScript does. So a
 * TypeScript file becomes the JavaScript file TypeScript itself would emit, and what the compiler relies on is what it
 * proves from the values.
 */
import { erasedModuleSyntax } from "../shared/module-requests.js";
import { unwrapTypeErasedExpression } from "../shared/transparent-expressions.js";
import { forEachChild, ts } from "../ts-api.js";
import { planFixedWidthTypes } from "./fixed-width-types.js";
import { appendHostEntries, dropReplacedExports, hostFunctions } from "./host-functions.js";
import { checkerOracleOf, type TypeOracle } from "./oracle.js";
import { isParsedAsJs } from "../shared/js-source-file.js";
import { HOLE, keyOf, replaceChild, SourceEdits } from "./source-edits.js";

/** (#9019) What a program that opts in relies on: annotations that are right, and reads converted to their type. */
export type TypeTrust = (
  program: ts.Program,
  sources: readonly ts.SourceFile[],
  oracle: TypeOracle,
  entry: ts.SourceFile,
) => {
  readonly annotations: ReadonlySet<ts.Node>;
  readonly converted: ReadonlyMap<ts.Expression, keyof typeof CONVERSIONS>;
};
const CONVERSIONS = { number: `+(${HOLE})`, boolean: `!!(${HOLE})` } as const;

/**
 * `program` without its hints and with the conversions of its fixed-width types (#8930), and an error at each place that
 * cannot be given such a type. `parse` answers a file of the program as it is before a program binds it.
 */
export function withoutTypeHints(
  program: ts.Program,
  entry: string,
  host: ts.CompilerHost,
  parse: (source: ts.SourceFile) => ts.SourceFile,
  trust: TypeTrust | undefined,
): { readonly program: ts.Program; readonly refusals: readonly ts.Diagnostic[] } {
  const checker = program.getTypeChecker();
  const sources = program.getSourceFiles().filter((source) => !source.isDeclarationFile);
  const { edits: planned, refusals } = planFixedWidthTypes(checker, sources);
  const editsOf = new Map(sources.map((source) => [source, planned.get(source) ?? new SourceEdits()]));
  const edited = new Map<string, ts.SourceFile>();
  const entrySource = program.getSourceFile(entry)!;
  const called = !isParsedAsJs(entrySource) ? hostFunctions(checker, entrySource) : { typed: [], entries: [] };
  const trusted = trust?.(program, sources, checkerOracleOf(checker), entrySource);
  const trustedKeys = new Map(sources.map((source) => [source, new Set<string>()]));
  for (const type of trusted?.annotations ?? []) trustedKeys.get(type.getSourceFile())!.add(keyOf(type));
  for (const [value, type] of trusted?.converted ?? [])
    editsOf.get(value.getSourceFile())!.add(value, { kind: "expression", text: CONVERSIONS[type] });
  for (const [source, edits] of editsOf) {
    if (!isParsedAsJs(source))
      for (const node of erasedModuleSyntax(checker, source)) edits.add(node, { kind: "drop" });
    if (source === entrySource) dropReplacedExports(source, called, edits);
    if (isParsedAsJs(source) && edits.size === 0) continue;
    const fresh = parse(source);
    edits.apply(fresh);
    if (!isParsedAsJs(source)) {
      const typed = new Set(called.typed.filter((fn) => fn.getSourceFile() === source).map(keyOf));
      const trustedHere = trustedKeys.get(source)!;
      eraseTypeHints(fresh, (type) => edits.types.has(type) || trustedHere.has(keyOf(type)), typed);
    }
    if (source === entrySource) appendHostEntries(fresh, called);
    edited.set(source.fileName, fresh);
  }
  if (edited.size === 0) return { program, refusals };
  const getSourceFile = (name: string) => edited.get(name) ?? program.getSourceFile(name);
  return {
    program: ts.createProgram(program.getRootFileNames(), program.getCompilerOptions(), { ...host, getSourceFile }),
    refusals,
  };
}

/** Takes the hints out of `file`, which no program has bound yet, but for the right ones and those of the functions `typed`. */
function eraseTypeHints(file: ts.SourceFile, isRight: (type: ts.Node) => boolean, typed: ReadonlySet<string>): void {
  const isKept = (type: ts.Node, owner: ts.Node): boolean => {
    const fn = ts.isParameter(owner) ? owner.parent : owner;
    return isRight(type) || (ts.isFunctionDeclaration(fn) && typed.has(keyOf(fn)));
  };
  const visit = (node: ts.Node): void => {
    if (isErased(node)) {
      replaceChild(node.parent, node, undefined);
      return;
    }
    if (isTypeOnly(node)) return;
    forEachChild(node, visit);
    // The checker and the compiler then read the declarations as those of a JavaScript file.
    (node as { flags: ts.NodeFlags }).flags |= ts.NodeFlags.JavaScriptFile;
    const erased = erasedOperand(node);
    if (erased) replaceChild(node.parent, node, erased);
    else if (isAnnotated(node)) {
      if (node.type && !isKept(node.type, node)) node.type = undefined;
      // Without a type, the mark of an optional or of a definite name means nothing.
      if (!node.type) node.questionToken = node.exclamationToken = undefined;
    } else (node as { typeArguments?: unknown }).typeArguments = undefined;
  };
  visit(file);
}

type Annotated = ts.Node & {
  type?: ts.TypeNode;
  questionToken?: ts.QuestionToken;
  exclamationToken?: ts.ExclamationToken;
};
const isAnnotated = (node: ts.Node): node is Annotated =>
  ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node) || ts.isParameter(node) || ts.isFunctionLike(node);

/** The expression inside one that adds types only: an assertion, or `f<T>` that is not called. */
function erasedOperand(node: ts.Node): ts.Expression | undefined {
  if (ts.isExpressionWithTypeArguments(node)) return ts.isHeritageClause(node.parent) ? undefined : node.expression;
  return unwrapTypeErasedExpression(node as ts.Expression);
}

const isTypeOnly = (node: ts.Node): boolean =>
  ts.isInterfaceDeclaration(node) ||
  ts.isTypeAliasDeclaration(node) ||
  (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node));

/** JavaScript has nothing in its place. A type a module declares stays, for the functions that keep their types. */
function isErased(node: ts.Node): boolean {
  if (ts.isTypeNode(node)) return false;
  if (isTypeOnly(node)) return !ts.isSourceFile(node.parent);
  if (ts.isHeritageClause(node)) return node.token === ts.SyntaxKind.ImplementsKeyword;
  if (ts.isParameter(node)) return ts.isIdentifier(node.name) && node.name.text === "this";
  // The signature of an overload, an index signature.
  if (ts.isFunctionLike(node) && (node as ts.FunctionLikeDeclaration).body === undefined) return true;
  const { modifiers } = node as { modifiers?: ts.NodeArray<ts.ModifierLike> };
  return (
    modifiers?.some(
      ({ kind }) =>
        kind === ts.SyntaxKind.DeclareKeyword || (kind === ts.SyntaxKind.AbstractKeyword && !ts.isClassLike(node)),
    ) === true
  );
}
