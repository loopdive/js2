// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9018) A declared type is a hint: where it is wrong at run time, the program does what its JavaScript does. So a
 * TypeScript file becomes the JavaScript file TypeScript itself would emit, and what the compiler relies on is what it
 * proves from the values.
 */
import { erasedModuleSyntax } from "../shared/module-requests.js";
import { unwrapTypeErasedExpression } from "../shared/transparent-expressions.js";
import { createProgram } from "../type-checker.js";
import { forEachChild, ts } from "../ts-api.js";
import { planFixedWidthTypes } from "./fixed-width-types.js";
import { appendHostEntries, dropReplacedExports, hostEntries } from "./host-functions.js";
import { replaceChild, SourceEdits } from "./source-edits.js";

/**
 * `program` without its hints and with the conversions of its fixed-width types (#8930), and an error at each place that
 * cannot be given such a type. `parse` answers a file of the program as it is before a program binds it.
 */
export function withoutTypeHints(
  program: ts.Program,
  entry: string,
  host: ts.CompilerHost,
  parse: (source: ts.SourceFile) => ts.SourceFile,
): { readonly program: ts.Program; readonly refusals: readonly ts.Diagnostic[] } {
  const checker = program.getTypeChecker();
  const sources = program.getSourceFiles().filter((source) => !source.isDeclarationFile);
  const { edits: planned, refusals } = planFixedWidthTypes(checker, sources);
  const edited = new Map<string, ts.SourceFile>();
  const entrySource = program.getSourceFile(entry)!;
  const called = isTypeScript(entrySource) ? hostEntries(checker, entrySource) : [];
  for (const source of sources) {
    const edits = planned.get(source) ?? new SourceEdits();
    if (isTypeScript(source)) for (const node of erasedModuleSyntax(checker, source)) edits.add(node, { kind: "drop" });
    if (source === entrySource) dropReplacedExports(called, edits);
    if (!isTypeScript(source) && edits.size === 0) continue;
    const fresh = parse(source);
    edits.apply(fresh);
    if (isTypeScript(source)) eraseTypeHints(fresh, edits.types);
    if (source === entrySource) appendHostEntries(fresh, called);
    edited.set(source.fileName, fresh);
  }
  if (edited.size === 0) return { program, refusals };
  const getSourceFile = (name: string) => edited.get(name) ?? program.getSourceFile(name);
  return {
    program: createProgram(program.getRootFileNames(), program.getCompilerOptions(), { ...host, getSourceFile }),
    refusals,
  };
}

const isTypeScript = (source: ts.SourceFile): boolean => (source.flags & ts.NodeFlags.JavaScriptFile) === 0;

/** Takes the hints out of `file`, which no program has bound yet, but for `kept`. */
function eraseTypeHints(file: ts.SourceFile, kept: ReadonlySet<ts.Node>): void {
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
      if (node.type && !kept.has(node.type)) node.type = undefined;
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

/** JavaScript has nothing in its place. */
function isErased(node: ts.Node): boolean {
  if (ts.isTypeNode(node)) return false;
  if (isTypeOnly(node)) return true;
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
