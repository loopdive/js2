// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9018) A declared type is a hint: where it is wrong at run time, the program does what its JavaScript does. So a
 * TypeScript file becomes the JavaScript file TypeScript itself would emit, and what the compiler relies on is what it
 * proves from the values. The types of the functions a host calls stay: they are the interface of the module.
 */
import { forEachChild, ts } from "../ts-api.js";
import { planFixedWidthTypes } from "./fixed-width-types.js";
import { replaceNodes } from "./js-variable-split.js";
import { keyOf, replaceChild } from "./source-edits.js";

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
  const { edits, refusals } = planFixedWidthTypes(checker, sources);
  const called = functionsOfHost(checker, program.getSourceFile(entry)!);
  const edited = new Map<string, ts.SourceFile>();
  for (const source of sources) {
    const planned = edits.get(source);
    const isTypeScript = (source.flags & ts.NodeFlags.JavaScriptFile) === 0;
    if (!planned && !isTypeScript) continue;
    const fresh = parse(source);
    planned?.apply(fresh);
    const interfaces = new Set(called.filter((fn) => fn.getSourceFile() === source).map(keyOf));
    const isInterface = (node: ts.Node): boolean => ts.isFunctionDeclaration(node) && interfaces.has(keyOf(node));
    if (isTypeScript)
      eraseTypeHints(
        fresh,
        (type) => planned?.types.has(type) || isInterface(type.parent) || isInterface(type.parent.parent),
      );
    edited.set(source.fileName, fresh);
  }
  if (edited.size === 0) return { program, refusals };
  const getSourceFile = (name: string) => edited.get(name) ?? program.getSourceFile(name);
  return {
    program: ts.createProgram(program.getRootFileNames(), program.getCompilerOptions(), { ...host, getSourceFile }),
    refusals,
  };
}

/** The functions the module `entry` exports, also those it has from another one. */
function functionsOfHost(checker: ts.TypeChecker, entry: ts.SourceFile): readonly ts.Node[] {
  const module = checker.getSymbolAtLocation(entry);
  if (!module) return [];
  return checker.getExportsOfModule(module).flatMap((exported) => {
    const isAlias = (exported.flags & ts.SymbolFlags.Alias) !== 0;
    return (isAlias ? checker.getAliasedSymbol(exported) : exported).declarations ?? [];
  });
}

/** Takes the hints out of `file`, which no program has bound yet. A type `isKept` answers for is no hint. */
function eraseTypeHints(file: ts.SourceFile, isKept: (type: ts.TypeNode) => boolean | undefined): void {
  const visit = (node: ts.Node): void => {
    if (isErasedStatement(node)) return;
    forEachChild(node, visit);
    // The checker and the compiler then read the declarations as those of a JavaScript file.
    (node as { flags: ts.NodeFlags }).flags |= ts.NodeFlags.JavaScriptFile;
    if (isAssertion(node)) replaceChild(node.parent, node, node.expression);
    else if (ts.isCallExpression(node) || ts.isNewExpression(node))
      (node as { typeArguments?: unknown }).typeArguments = undefined;
    else if (ts.isSourceFile(node) || ts.isModuleBlock(node) || ts.isBlock(node))
      withoutBodiless(node, "statements", node.statements);
    else if (ts.isClassLike(node)) withoutBodiless(node, "members", node.members);
    else if (isAnnotated(node)) {
      const annotated = node as Annotated;
      if (annotated.type && !isKept(annotated.type)) annotated.type = undefined;
      // Without a type, the mark of an optional or of a definite name means nothing.
      if (!annotated.type) annotated.questionToken = annotated.exclamationToken = undefined;
      const { parameters } = annotated;
      if (parameters?.some(isThisParameter))
        replaceNodes(
          node as never,
          "parameters",
          parameters.filter((parameter) => !isThisParameter(parameter)),
        );
    }
  };
  visit(file);
}

interface Annotated {
  type?: ts.TypeNode;
  questionToken?: ts.QuestionToken;
  exclamationToken?: ts.ExclamationToken;
  readonly parameters?: ts.NodeArray<ts.ParameterDeclaration>;
}

/** Takes the signatures of overloads and the abstract members out of `nodes`, the list `key` of `owner`. */
function withoutBodiless(owner: ts.Node, key: string, nodes: ts.NodeArray<ts.Node>): void {
  const isBodiless = (node: ts.Node): boolean =>
    isPlainSignature(node) || (ts.isClassElement(node) && hasModifier(node, ts.SyntaxKind.AbstractKeyword));
  if (nodes.some(isBodiless))
    replaceNodes(
      owner as never,
      key,
      nodes.filter((node) => !isBodiless(node)),
    );
}

const isPlainSignature = (node: ts.Node): boolean =>
  ts.isFunctionLike(node) &&
  !ts.isIndexSignatureDeclaration(node) &&
  !hasBody(node) &&
  !hasModifier(node, ts.SyntaxKind.DeclareKeyword);

/** It holds types only, or declares what is elsewhere. */
const isErasedStatement = (node: ts.Node): boolean =>
  ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || hasModifier(node, ts.SyntaxKind.DeclareKeyword);

const hasModifier = (node: ts.Node, modifier: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(({ kind }) => kind === modifier) === true;

function isAssertion(
  node: ts.Node,
): node is ts.AsExpression | ts.TypeAssertion | ts.NonNullExpression | ts.SatisfiesExpression {
  return (
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  );
}

const isAnnotated = (node: ts.Node): boolean =>
  ts.isVariableDeclaration(node) ||
  ts.isPropertyDeclaration(node) ||
  ts.isParameter(node) ||
  (ts.isFunctionLike(node) && hasBody(node));

const isThisParameter = ({ name }: ts.ParameterDeclaration): boolean => ts.isIdentifier(name) && name.text === "this";
const hasBody = (node: ts.SignatureDeclaration): boolean => (node as ts.FunctionLikeDeclaration).body !== undefined;
