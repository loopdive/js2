// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9876, #9910) What the exported functions take and return, without TypeScript's inference: js2's own type flow finds it, as it does for the program's values (`checker/flow-checker.ts`).
 *
 * The flow over a large module takes seconds, so it is only asked where its answer changes how a function is called:
 * JavaScript calls a function that takes and returns nothing but scalars without the value bridge. What any
 * other one returns, the bridge finds out from the value; a build without the bridge leaves it out.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { isNumber, type Known } from "../ir/analysis/object-flow/known.js";
import type { KnownTypes } from "../ir/analysis/object-flow/known-types.js";
import { programModules } from "../ir/analysis/object-flow/program-modules.js";
import { type FunctionNode, isFunction } from "../ir/analysis/object-flow/source-index.js";
import { returnedExpressions } from "../ir/functions/function-body-shape.js";
import { declaredFlow } from "../ir/functions/found-types.js";
import { preparedBindingRewritten } from "../ir/modules/module-binding-script-var.js";
import { createModuleExports } from "../ir/modules/module-export-resolution.js";
import { ownSources } from "../ir/realm-library/program-parts.js";
import { outermostParenthesized, skipOuterExpressions } from "../shared/binding-writes.js";
import { isInJavaScriptFile } from "../shared/js-source-file.js";
import { ts } from "../ts-api.js";
import { type BridgedExport, checkedExportTypes, type ExportTypes, scalarOf } from "../value-bridge-exports.js";
import { enumValues } from "./typescript-text/enum-values.js";
import { meanings } from "./typescript-text/meanings.js";

type Doubts = Pick<BridgedExport, "mayAnswerOther" | "mayBeAbsent">;

/** The type of a result, and what else it may be. */
interface Answer extends Doubts {
  readonly type: ts.Type;
}

export interface ProgramExportTypes extends ExportTypes {
  readonly doubtsAbout: (target: Pick<BridgedExport, "declaration">) => Doubts;
}

/**
 * The types of the program's exports. What a parameter is written as, a caller keeps to. A written result is only what
 * the author expects, and the flow is believed.
 */
export function exportTypes({ entryFile, checker, sourceFiles }: MultiTypedAST): ProgramExportTypes {
  const checked = checkedExportTypes(checker, entryFile);
  const bodyOf = (signature: Pick<ts.Signature, "declaration">): FunctionNode | undefined =>
    functionWithBody(signature.declaration, checker);
  const typeOf = (parameter: ts.Symbol): ts.Type =>
    isWrittenParameter(parameter.valueDeclaration) ? checked.typeOf(parameter) : checker.getAnyType();

  /** What the function takes that the program shows, where the variable that holds it has a written type. */
  const signaturesOf = (symbol: ts.Symbol): readonly ts.Signature[] => {
    const signatures = checked.signaturesOf(symbol);
    const literal = signatures.some(bodyOf) ? undefined : exportedLiteral(symbol, checker);
    const shown = literal && checker.getSignatureFromDeclaration(literal);
    return shown ? [shown] : signatures;
  };

  /** What JavaScript passes for the name of an exported function's parameter, which may hold something else later. */
  const passedType = (node: ts.Node): string | undefined => {
    if (!ts.isIdentifier(node) || !ts.isParameter(node.parent) || node.parent.name !== node) return undefined;
    if (!exported().has(node.parent.parent)) return undefined;
    const parameter = checker.getSymbolAtLocation(node);
    return parameter && scalarOf(typeOf(parameter), node.parent.questionToken !== undefined);
  };
  const exported = once((): ReadonlySet<ts.Node | undefined> => {
    const module = checker.getSymbolAtLocation(entryFile);
    const symbols = module ? checker.getExportsOfModule(module) : [];
    return new Set(symbols.flatMap((symbol) => signaturesOf(symbol).map(bodyOf)));
  });
  const meaningOf = meanings(checker);
  const members = enumValues(meaningOf);
  /** The type of an enum's member whose value the source tells. */
  const memberType = (node: ts.Node): string | undefined => {
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
    const member = meaningOf(node)?.valueDeclaration;
    const value = member && ts.isEnumMember(member) ? members.valueOfMember(member) : undefined;
    return value === undefined ? undefined : typeof value;
  };
  const flow = once(() => flowOver(entryFile, checker, sourceFiles, (node) => passedType(node) ?? memberType(node)));

  const answers = new Map<ts.Node | undefined, Answer>();
  const answerOf = (signature: ts.Signature): Answer => {
    const fn = bodyOf(signature);
    // The program does not show the function: its type is a guess.
    if (!fn) return { type: checked.resultOf(signature), mayAnswerOther: true };
    const isWritten = !isInJavaScriptFile(fn) || ts.getJSDocReturnType(fn) !== undefined;
    const functions = returnedExpressions(fn)?.map((value) => functionOf(value, checker));
    const [handedOut] = functions ?? [];
    // The checker reads this type off the function: the export hands out what cannot cross.
    if (handedOut && functions!.every(Boolean)) return { type: checker.getTypeAtLocation(handedOut) };
    const expected = isWritten ? checked.resultOf(signature) : checker.getAnyType();
    if (!signature.parameters.every((parameter) => scalarOf(typeOf(parameter), true))) return { type: expected };
    const known = flow();
    // A program that the flow cannot take as a whole: the checker's guess, for a caller without the bridge.
    if (!known) return { type: checked.resultOf(signature), mayAnswerOther: true };
    const answer = scalarAnswer(known.declared(fn), checker, expected);
    return isReplaced(fn, checker) || throwsLiteral(known) ? { ...answer, mayAnswerOther: true } : answer;
  };
  return {
    typeOf,
    signaturesOf,
    resultOf(signature) {
      const answer = answers.get(signature.declaration) ?? answerOf(signature);
      answers.set(signature.declaration, answer);
      return answer.type;
    },
    // `callableExports` has asked for the result of each target.
    doubtsAbout: ({ declaration }) => answers.get(declaration)!,
  };
}

/** `expected` is for a caller without the bridge where the result is no certain scalar. So is "number" of several types. */
function scalarAnswer({ types, open }: Known, checker: ts.TypeChecker, expected: ts.Type): Answer {
  const all = [...types];
  const values = all.filter((type) => type !== "undefined");
  const mayBeAbsent = values.length < all.length;
  if (!open && values.length === 0) return { type: checker.getVoidType() };
  if (!open && values.every(isNumber)) return { type: checker.getNumberType(), mayBeAbsent };
  if (!open && !mayBeAbsent && values.every((type) => type === "boolean")) return { type: checker.getBooleanType() };
  if (!open && !mayBeAbsent && values.every((type) => type === "string")) return { type: checker.getStringType() };
  const isUntyped = (expected.flags & ts.TypeFlags.Any) !== 0;
  return { type: isUntyped && values.some(isNumber) ? checker.getNumberType() : expected, mayAnswerOther: true };
}

/** The flow over all modules of the program; undefined where they cannot be taken together, or it takes too long. */
function flowOver(
  entry: ts.SourceFile,
  checker: ts.TypeChecker,
  sourceFiles: readonly ts.SourceFile[],
  proven: (node: ts.Node) => string | undefined,
): KnownTypes | undefined {
  const sources = ownSources(sourceFiles);
  const exports = createModuleExports(checker, sourceFiles);
  const modules = programModules({ sources, entry, isScript: false }, checker, exports);
  return modules && declaredFlow(entry, checker, { modules, proven });
}

/** The function that the program shows for a declaration, which may be one of its overloads. */
function functionWithBody(declaration: ts.Node | undefined, checker: ts.TypeChecker): FunctionNode | undefined {
  if (isFunction(declaration)) return declaration;
  const name = declaration && ts.isFunctionLike(declaration) ? declaration.name : undefined;
  return name && checker.getSymbolAtLocation(name)?.declarations?.find(isFunction);
}

/** The function literal that an exported variable starts with. */
function exportedLiteral(exported: ts.Symbol, checker: ts.TypeChecker): FunctionNode | undefined {
  const symbol = exported.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
  const { valueDeclaration } = symbol;
  const value =
    valueDeclaration && ts.isVariableDeclaration(valueDeclaration) ? valueDeclaration.initializer : undefined;
  const node = value && skipOuterExpressions(value);
  return node && isFunctionLiteral(node) ? node : undefined;
}

/** The variable that starts with the function literal. */
function variableOf(fn: ts.Node): ts.VariableDeclaration | undefined {
  const holder = isFunctionLiteral(fn) ? outermostParenthesized(fn).parent : undefined;
  return holder && ts.isVariableDeclaration(holder) ? holder : undefined;
}

/** TypeScript has a type for every parameter, JavaScript where JSDoc gives one to it or to the variable of the function. */
function isWrittenParameter(declaration: ts.Declaration | undefined): boolean {
  if (!declaration || !isInJavaScriptFile(declaration) || !isFunction(declaration.parent)) return true;
  const variable = variableOf(declaration.parent);
  return (ts.getJSDocType(declaration) ?? (variable && ts.getJSDocType(variable))) !== undefined;
}

/** A question that is answered once. */
function once<T>(ask: () => T): () => T {
  let answer: { readonly value: T } | undefined;
  return () => (answer ??= { value: ask() }).value;
}

/** Whether the program throws an object or an array that it spells: only the bridge carries one to JavaScript. */
const throwsLiteral = ({ flow }: KnownTypes): boolean =>
  [...flow.thrown.types].some(
    (type) =>
      typeof type !== "string" &&
      typeof type.origin.at !== "string" &&
      (ts.isObjectLiteralExpression(type.origin.at) || ts.isArrayLiteralExpression(type.origin.at)),
  );

const isFunctionLiteral = (node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node);

/** The function that the expression spells, or names by a variable that starts with it. */
function functionOf(expression: ts.Expression, checker: ts.TypeChecker): ts.Node | undefined {
  const node = skipOuterExpressions(expression);
  if (isFunctionLiteral(node)) return node;
  const declaration = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node)?.valueDeclaration : undefined;
  if (!declaration || ts.isFunctionDeclaration(declaration)) return declaration;
  const value = ts.isVariableDeclaration(declaration) && declaration.initializer;
  return value && isFunctionLiteral(skipOuterExpressions(value)) ? value : undefined;
}

/** Whether the name of the function may hold another one later: `export let f = () => 1; f = () => "one";`. */
function isReplaced(fn: FunctionNode, checker: ts.TypeChecker): boolean {
  const name = ts.isFunctionDeclaration(fn) ? fn.name : variableOf(fn)?.name;
  return name !== undefined && ts.isIdentifier(name) && preparedBindingRewritten(checker, name);
}
