// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9876) What the functions that a JavaScript file exports take and return, without TypeScript's inference: js2's own
 * type flow finds it, as it does for the program's values (`checker/flow-checker.ts`).
 *
 * The flow over a large module takes seconds, so it is only asked where its answer changes how a function is called:
 * JavaScript calls a function that takes and returns nothing but numbers and Booleans without the value bridge. What any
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
import { otherResults } from "./result-types.js";

type Doubts = Pick<BridgedExport, "mayAnswerOther" | "mayBeAbsent">;

/** The type of a result, and what else it may be. */
interface Answer extends Doubts {
  readonly type: ts.Type;
}

export interface ProgramExportTypes extends ExportTypes {
  readonly doubtsAbout: (target: Pick<BridgedExport, "declaration" | "scalars">) => Doubts;
}

/** The types of the program's exports: a JavaScript file's by the flow and its JSDoc, all others by the checker. */
export function exportTypes({ entryFile, checker, sourceFiles }: MultiTypedAST): ProgramExportTypes {
  const checked = checkedExportTypes(checker, entryFile);
  const mayAnswerOther = otherResults(checker, sourceFiles);
  const typeOf = (parameter: ts.Symbol): ts.Type => {
    const { valueDeclaration: declaration } = parameter;
    const isWritten =
      !isInJavaScriptFile(declaration) || !isFunction(declaration.parent) || ts.getJSDocType(declaration) !== undefined;
    return isWritten ? checked.typeOf(parameter) : checker.getAnyType();
  };

  /** Callers pass a parameter a value of the type that its JSDoc says. The function may store another one in it. */
  const passedType = (node: ts.Node): string | undefined => {
    if (!ts.isIdentifier(node) || !ts.isParameter(node.parent) || node.parent.name !== node) return undefined;
    const parameter = checker.getSymbolAtLocation(node);
    return parameter && numberOrBoolean(typeOf(parameter));
  };

  let flow: { readonly known: KnownTypes | undefined } | undefined;
  const answers = new Map<FunctionNode, Answer>();
  const answerOf = (fn: FunctionNode, signature: ts.Signature): Answer => {
    const functions = returnedExpressions(fn as ts.FunctionLikeDeclaration)?.map((value) => functionOf(value, checker));
    const [handedOut] = functions ?? [];
    // The checker reads this type off the function: the export hands out what cannot cross.
    if (handedOut && functions!.every(Boolean)) return { type: checker.getTypeAtLocation(handedOut) };
    if (!signature.parameters.every((parameter) => numberOrBoolean(typeOf(parameter))))
      return { type: checker.getAnyType() };
    flow ??= { known: flowOver(entryFile, checker, sourceFiles, passedType) };
    // A program that the flow cannot take as a whole: the checker's guess, for a caller without the bridge.
    if (!flow.known) return { type: checked.resultOf(signature), mayAnswerOther: true };
    const answer = scalarAnswer(flow.known.declared(fn), checker);
    return isReplaced(fn, checker) || throwsLiteral(flow.known) ? { ...answer, mayAnswerOther: true } : answer;
  };
  /** The function whose result the flow finds: one of JavaScript, and no JSDoc writes its type. */
  const foundIn = (declaration: ts.Node | undefined): FunctionNode | undefined =>
    isInJavaScriptFile(declaration) && isFunction(declaration) && !ts.getJSDocReturnType(declaration)
      ? declaration
      : undefined;
  return {
    typeOf,
    resultOf(signature) {
      const fn = foundIn(signature.declaration);
      if (!fn) return checked.resultOf(signature);
      const answer = answerOf(fn, signature);
      answers.set(fn, answer);
      return answer.type;
    },
    doubtsAbout(target) {
      const fn = foundIn(target.declaration);
      // `callableExports` has asked for the result of each target.
      return fn ? answers.get(fn)! : { mayAnswerOther: mayAnswerOther(target) };
    },
  };
}

/** Of several types that a result may have, "number" is the one for a caller without the bridge. */
function scalarAnswer({ types, open }: Known, checker: ts.TypeChecker): Answer {
  const all = [...types];
  const values = all.filter((type) => type !== "undefined");
  const mayBeAbsent = values.length < all.length;
  if (values.some(isNumber)) {
    return { type: checker.getNumberType(), mayAnswerOther: !!open || !values.every(isNumber), mayBeAbsent };
  }
  if (!open && values.length === 0) return { type: checker.getVoidType() };
  if (!open && !mayBeAbsent && values.every((type) => type === "boolean")) return { type: checker.getBooleanType() };
  return { type: checker.getAnyType() };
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

const numberOrBoolean = (type: ts.Type): "number" | "boolean" | undefined => {
  const scalar = scalarOf(type);
  return scalar === "number" || scalar === "boolean" ? scalar : undefined;
};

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
  const holder = isFunctionLiteral(fn) ? outermostParenthesized(fn).parent : fn;
  const name = ts.isVariableDeclaration(holder) || ts.isFunctionDeclaration(holder) ? holder.name : undefined;
  return name !== undefined && ts.isIdentifier(name) && preparedBindingRewritten(checker, name);
}
