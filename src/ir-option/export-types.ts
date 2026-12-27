// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9876, #9910) What the exported functions take and return, without TypeScript's inference: js2's own type flow finds
 * it, as it does for the program's values (`checker/flow-checker.ts`).
 *
 * The flow over a large module takes seconds, so it is only asked where its answer changes how a function is called:
 * JavaScript calls a function that takes and returns nothing but scalars without the value bridge. What any other one
 * returns, the bridge finds out from the value; a build without the bridge leaves it out.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { isNumber, join, type Known } from "../ir/analysis/object-flow/known.js";
import type { KnownTypes } from "../ir/analysis/object-flow/known-types.js";
import { programModules } from "../ir/analysis/object-flow/program-modules.js";
import { type FunctionNode, isFunction } from "../ir/analysis/object-flow/source-index.js";
import { returnedExpressions } from "../ir/functions/function-body-shape.js";
import { declaredFlow } from "../ir/functions/found-types.js";
import { preparedBindingRewritten } from "../ir/modules/module-binding-script-var.js";
import { createModuleExports } from "../ir/modules/module-export-resolution.js";
import { ownSources } from "../ir/realm-library/program-parts.js";
import { aliasedSymbol } from "../shared/aliased-symbol.js";
import { outermostParenthesized, skipOuterExpressions } from "../shared/binding-writes.js";
import { isInJavaScriptFile } from "../shared/js-source-file.js";
import { ts } from "../ts-api.js";
import {
  type BridgedExport,
  checkedExportTypes,
  type ExportedFunction,
  type ExportTypes,
  scalarOf,
} from "../value-bridge-exports.js";
import { enumValues } from "./typescript-text/enum-values.js";
import { meanings } from "./typescript-text/meanings.js";

type Doubts = Pick<BridgedExport, "mayAnswerOther" | "mayBeAbsent">;

/** The type of a result, and what else it may be. */
interface Answer extends Doubts {
  readonly type: ts.Type;
}

export interface ProgramExportTypes {
  readonly typesOf: ExportTypes;
  /** For an export that `typesOf` has described. */
  readonly doubtsAbout: (target: Pick<BridgedExport, "exportName">) => Doubts;
}

/**
 * The types of the program's exports. What a parameter is written as, a caller keeps to. A written result is only what
 * the author expects, and the flow is believed.
 */
export function exportTypes({ entryFile, checker, sourceFiles }: MultiTypedAST): ProgramExportTypes {
  const checked = checkedExportTypes(checker, entryFile);
  const flow = once(() => flowOver(entryFile, checker, sourceFiles, provenTypes(entryFile, checker, describe)));
  const doubts = new Map<string, Doubts>();

  /** What the function takes that the program shows, where the variable that holds it has a written type. */
  const describe: ExportTypes = (exported) => {
    const { signatures, typeOf, resultOf } = checked(exported);
    const isShown = signatures.some(({ declaration }) => functionWithBody(declaration, checker) !== undefined);
    const literal = isShown ? undefined : exportedLiteral(exported, checker);
    const shown = literal && checker.getSignatureFromDeclaration(literal);
    return {
      signatures: shown ? [shown] : signatures,
      typeOf: (parameter) =>
        isWrittenParameter(parameter.valueDeclaration) ? typeOf(parameter) : checker.getAnyType(),
      resultOf,
    };
  };

  const answerOf = (exported: ts.Symbol, { typeOf, resultOf }: ExportedFunction, signature: ts.Signature): Answer => {
    const fn = functionWithBody(signature.declaration, checker);
    // The program does not show the function: its type is a guess.
    if (!fn) return { type: resultOf(signature), mayAnswerOther: true };
    const isWritten = !isInJavaScriptFile(fn) || ts.getJSDocReturnType(fn) !== undefined;
    const handedOut = returnedFunction(fn, checker);
    // The checker reads this type off the function: the export hands out what cannot cross.
    if (handedOut) return { type: checker.getTypeAtLocation(handedOut) };
    const expected = isWritten ? resultOf(signature) : checker.getAnyType();
    if (!signature.parameters.every((parameter) => scalarOf(typeOf(parameter), true))) return { type: expected };
    const known = flow();
    const held = known && functionsHeld(exported, fn, known, checker);
    // The checker's guess is for a caller without the bridge.
    if (!known || !held) return { type: resultOf(signature), mayAnswerOther: true };
    const answer = scalarAnswer(join(...held.map((each) => known.declared(each))), checker, expected);
    return throwsLiteral(known) ? { ...answer, mayAnswerOther: true } : answer;
  };
  return {
    typesOf(exported) {
      const described = describe(exported);
      const answers = new Map<ts.Signature, Answer>();
      return {
        ...described,
        resultOf(signature) {
          const answer = answers.get(signature) ?? answerOf(exported, described, signature);
          answers.set(signature, answer);
          doubts.set(exported.name, answer);
          return answer.type;
        },
      };
    },
    doubtsAbout: ({ exportName }) => doubts.get(exportName)!,
  };
}

/** What the source tells the flow: which types JavaScript passes to the exported functions, and what an enum holds. */
function provenTypes(
  entry: ts.SourceFile,
  checker: ts.TypeChecker,
  describe: ExportTypes,
): (node: ts.Node) => string | undefined {
  const module = checker.getSymbolAtLocation(entry);
  const passed = new Map<ts.Node | undefined, string | undefined>();
  for (const exported of module ? checker.getExportsOfModule(module) : []) {
    const { signatures, typeOf } = describe(exported);
    for (const parameter of signatures.flatMap((signature) => functionParameters(signature, checker))) {
      const symbol = checker.getSymbolAtLocation(parameter.name);
      if (symbol) passed.set(parameter.name, scalarOf(typeOf(symbol), parameter.questionToken !== undefined));
    }
  }
  const meaningOf = meanings(checker);
  const members = enumValues(meaningOf);
  return (node) => {
    if (passed.has(node)) return passed.get(node);
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
    const member = meaningOf(node)?.valueDeclaration;
    const value = member && ts.isEnumMember(member) ? members.valueOfMember(member) : undefined;
    return value === undefined ? undefined : typeof value;
  };
}

const functionParameters = ({ declaration }: ts.Signature, checker: ts.TypeChecker) =>
  functionWithBody(declaration, checker)?.parameters ?? [];

/** The functions that the export can be, where `shown` is what TypeScript takes it for; undefined where others can be. */
function functionsHeld(
  exported: ts.Symbol,
  shown: FunctionNode,
  known: KnownTypes,
  checker: ts.TypeChecker,
): readonly FunctionNode[] | undefined {
  const declaration = aliasedSymbol(checker, exported)?.declarations?.[0];
  const isVariable = declaration && (ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration));
  if (!isVariable && !(declaration && ts.isExportAssignment(declaration)))
    return ts.isFunctionDeclaration(shown) && shown.name && preparedBindingRewritten(checker, shown.name)
      ? undefined
      : [shown];
  const { types, open } = isVariable ? known.declared(declaration) : known.expression(declaration.expression);
  const held = [...types].map((type) => (typeof type === "string" ? undefined : type.origin.at));
  const isShown = (at: ts.Node | string | undefined): at is FunctionNode => typeof at === "object" && isFunction(at);
  return !open && held.length > 0 && held.every(isShown) ? held : undefined;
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
  const valueDeclaration = aliasedSymbol(checker, exported)?.valueDeclaration;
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

/** The function that `fn` hands out, where all that it returns are functions by their text. */
function returnedFunction(fn: FunctionNode, checker: ts.TypeChecker): ts.Node | undefined {
  const functions = returnedExpressions(fn)?.map((value) => functionOf(value, checker));
  return functions?.every(Boolean) ? functions[0] : undefined;
}

/** The function that the expression spells, or names by a variable that starts with it. */
function functionOf(expression: ts.Expression, checker: ts.TypeChecker): ts.Node | undefined {
  const node = skipOuterExpressions(expression);
  if (isFunctionLiteral(node)) return node;
  const declaration = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node)?.valueDeclaration : undefined;
  if (!declaration || ts.isFunctionDeclaration(declaration)) return declaration;
  const value = ts.isVariableDeclaration(declaration) && declaration.initializer;
  return value && isFunctionLiteral(skipOuterExpressions(value)) ? value : undefined;
}
