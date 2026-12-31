// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9876, #9910) What the exported functions take and return, without TypeScript's inference: js2's own type flow finds
 * it, as it does for the program's values (`checker/value-types.ts`).
 *
 * The flow over a large module takes seconds, so it is only asked where its answer changes how a function is called:
 * JavaScript calls a function that takes and returns nothing but scalars without the value bridge. What any other one
 * returns, the bridge finds out from the value; a build without the bridge leaves it out.
 */
import type { MultiTypedAST } from "../checker/index.js";
import { ANY, FOUND_TYPES, promiseOf, VOID } from "../checker/own-types.js";
import { isNumber, join, type Known, objectsOf, type Type } from "../ir/analysis/object-flow/known.js";
import { PROMISE } from "../ir/analysis/object-flow/built-ins/calls.js";
import type { KnownTypes } from "../ir/analysis/object-flow/known-types.js";
import { programModules } from "../ir/analysis/object-flow/program-modules.js";
import { type FunctionNode, isBinding, isFunction } from "../ir/analysis/object-flow/source-index.js";
import { irFunctionBodyReturnsValue, returnedExpressions } from "../ir/functions/function-body-shape.js";
import { isAsyncFunction, isGeneratorFunction } from "../ir/async/generator-selection.js";
import { declaredFlow } from "../ir/functions/found-types.js";
import { preparedBindingRewritten } from "../ir/modules/module-binding-script-var.js";
import { createModuleExports } from "../ir/modules/module-export-resolution.js";
import { ownSources } from "../ir/realm-library/program-parts.js";
import { aliasedSymbol } from "../shared/aliased-symbol.js";
import { outermostParenthesized, skipOuterExpressions } from "../shared/binding-writes.js";
import { isInJavaScriptFile } from "../shared/js-source-file.js";
import { lazily } from "../shared/lazily.js";
import { ts } from "../ts-api.js";
import {
  checkedExportTypes,
  type ExportedFunction,
  type ExportTypes,
  type ResultDoubts,
  scalarOf,
} from "../value-bridge-exports.js";
import { foundSignatures, onlyFunctions } from "./exported-values.js";
import { changedEnums } from "./typescript-text/changed-enums.js";
import { enumValues } from "./typescript-text/enum-values.js";
import { meanings } from "./typescript-text/meanings.js";

/** The type of a result, and what else it may be. */
interface Answer extends ResultDoubts {
  readonly type: ts.Type;
}

/**
 * The types of the program's exports. What a parameter is written as, a caller keeps to. A written result is only what
 * the author expects, and the flow is believed.
 */
export function exportTypes({ entryFile, checker, sourceFiles }: MultiTypedAST): ExportTypes {
  const describe = declaredTypes(checkedExportTypes(checker, entryFile), checker);
  const sources = ownSources(sourceFiles);
  const flowWith = (types: ExportTypes) =>
    flowOver(entryFile, checker, sourceFiles, provenTypes(entryFile, sources, checker, types));
  /** The flow that says which exports are functions, though their declarations do not show it. */
  const firstFlow = lazily(() => flowWith(describe));
  /** What JavaScript passes to those functions is only known then. */
  const flow = lazily(() => (exportsOf(entryFile, checker).some(isFoundTyped) ? flowWith(describeFound) : firstFlow()));

  /** `describe`, and what the flow finds of an export that is a function by none of its declarations. */
  const describeFound: ExportTypes = (exported) => {
    const described = describe(exported);
    if (described.signatures.length > 0) return described;
    return { ...described, signatures: foundSignatures(exported, checker, firstFlow) };
  };
  const isFoundTyped = (exported: ts.Symbol): boolean => {
    if (describe(exported).signatures.length > 0) return false;
    const { signatures, typeOf } = describeFound(exported);
    return signatures.some(({ parameters }) => parameters.some((parameter) => scalarOf(typeOf(parameter), true)));
  };

  const answerOf = (exported: ts.Symbol, { typeOf, resultOf }: ExportedFunction, signature: ts.Signature): Answer => {
    const fn = functionWithBody(signature.declaration, checker);
    // The program does not show the function: its type is a guess.
    if (!fn) return { type: resultOf(signature), mayAnswerOther: true };
    const isWritten = !isInJavaScriptFile(fn) || ts.getJSDocReturnType(fn) !== undefined;
    if (returnsFunction(fn, checker)) return { type: FOUND_TYPES.function };
    const expected = isWritten ? resultOf(signature) : checker.getAnyType();
    if (!signature.parameters.every((parameter) => scalarOf(typeOf(parameter), true))) return { type: expected };
    const known = flow();
    const held = known && functionsHeld(exported, fn, known, checker);
    // The checker's guess is for a caller without the bridge.
    if (!known) return { type: withoutFlow(fn, resultOf(signature)), mayAnswerOther: true };
    if (!held) return { type: resultOf(signature), mayAnswerOther: true };
    const answer = scalarAnswer(join(...held.map((each) => known.declared(each))), checker, expected);
    return throwsLiteral(known) ? { ...answer, mayAnswerOther: true } : answer;
  };
  return (exported) => {
    const described = describeFound(exported);
    const answers = new Map<ts.Signature, Answer>();
    const answerTo = (signature: ts.Signature): Answer => {
      const answer = answers.get(signature) ?? answerOf(exported, described, signature);
      answers.set(signature, answer);
      return answer;
    };
    return { ...described, resultOf: (signature) => answerTo(signature).type, doubtsOf: answerTo };
  };
}

/** What the function takes that the program shows, where the variable that holds it has a written type. */
const declaredTypes =
  (checked: ExportTypes, checker: ts.TypeChecker): ExportTypes =>
  (exported) => {
    const { signatures, typeOf, resultOf } = checked(exported);
    const isShown = signatures.some(({ declaration }) => functionWithBody(declaration, checker) !== undefined);
    const literal = isShown ? undefined : startingLiteral(aliasedSymbol(checker, exported)?.valueDeclaration);
    const shown = literal && checker.getSignatureFromDeclaration(literal);
    // The type of the variable says what a parameter without one of its own takes.
    const written = shown ? signatures[0]?.parameters : undefined;
    return {
      signatures: shown ? [shown] : signatures,
      typeOf(parameter) {
        const isTyped = (parameter.valueDeclaration as ts.ParameterDeclaration | undefined)?.type !== undefined;
        const told = isTyped ? undefined : written?.[shown!.parameters.indexOf(parameter)];
        return isWrittenParameter(parameter.valueDeclaration) ? typeOf(told ?? parameter) : checker.getAnyType();
      },
      resultOf,
    };
  };

/** What the source tells the flow: which types JavaScript passes to the exported functions, and what an enum holds. */
function provenTypes(
  entry: ts.SourceFile,
  sources: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  describe: ExportTypes,
): (node: ts.Node) => string | undefined {
  const passed = new Map<ts.Node | undefined, string | undefined>();
  for (const exported of exportsOf(entry, checker)) {
    const { signatures, typeOf } = describe(exported);
    for (const parameter of signatures.flatMap((signature) => functionParameters(signature, checker))) {
      const symbol = checker.getSymbolAtLocation(parameter.name);
      if (symbol) passed.set(parameter.name, scalarOf(typeOf(symbol), parameter.questionToken !== undefined));
    }
  }
  const meaningOf = meanings(checker);
  const members = enumValues(meaningOf);
  const changed = lazily(() => changedEnums(sources, checker, meaningOf));
  return (node) => {
    if (passed.has(node)) return passed.get(node);
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
    const member = meaningOf(node)?.valueDeclaration;
    if (!member || !ts.isEnumMember(member) || changed()(member.parent)) return undefined;
    const value = members.valueOfMember(member);
    return value === undefined ? undefined : typeof value;
  };
}

function exportsOf(entry: ts.SourceFile, checker: ts.TypeChecker): readonly ts.Symbol[] {
  const module = checker.getSymbolAtLocation(entry);
  return module ? checker.getExportsOfModule(module) : [];
}

/** What the text of a function says of its result, for a program that is too large for the flow. */
function withoutFlow(fn: FunctionNode, told: ts.Type): ts.Type {
  if ((told.flags & ts.TypeFlags.Any) === 0 || isGeneratorFunction(fn)) return told;
  const answer = ts.isBlock(fn.body!) && !irFunctionBodyReturnsValue(fn.body) ? VOID : ANY;
  return isAsyncFunction(fn) ? promiseOf(answer) : answer;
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
  if (declaration && isBinding(declaration)) return onlyFunctions(known.declared(declaration));
  if (declaration && ts.isExportAssignment(declaration)) return onlyFunctions(known.expression(declaration.expression));
  const isReplaced = ts.isFunctionDeclaration(shown) && shown.name && preparedBindingRewritten(checker, shown.name);
  return isReplaced ? undefined : [shown];
}

/** `expected` is for a caller without the bridge where the result is no certain scalar. So is "number" of several types. */
function scalarAnswer({ types, open }: Known, checker: ts.TypeChecker, expected: ts.Type): Answer {
  const all = [...types];
  if (!open && all.length > 0 && all.every(isPromise)) {
    const { type } = scalarAnswer(join(...objectsOf({ types }).map(({ elements }) => elements)), checker, ANY);
    return { type: promiseOf(type), mayAnswerOther: true };
  }
  const values = all.filter((type) => type !== "undefined");
  const mayBeAbsent = values.length < all.length;
  if (!open && values.length === 0) return { type: checker.getVoidType() };
  if (!open && values.every(isNumber)) return { type: checker.getNumberType(), mayBeAbsent };
  if (!open && !mayBeAbsent && values.every((type) => type === "boolean")) return { type: checker.getBooleanType() };
  if (!open && !mayBeAbsent && values.every((type) => type === "string")) return { type: checker.getStringType() };
  const isUntyped = (expected.flags & ts.TypeFlags.Any) !== 0;
  return { type: isUntyped && values.some(isNumber) ? checker.getNumberType() : expected, mayAnswerOther: true };
}

const isPromise = (type: Type): boolean => typeof type === "object" && type.name === PROMISE;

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
  const hasLibrary = sourceFiles.length > sources.length;
  return modules && declaredFlow(entry, checker, { modules, proven, hasLibrary });
}

/** The function that the program shows for a declaration, which may be one of its overloads. */
function functionWithBody(declaration: ts.Node | undefined, checker: ts.TypeChecker): FunctionNode | undefined {
  if (isFunction(declaration)) return declaration;
  const name = declaration && ts.isFunctionLike(declaration) ? declaration.name : undefined;
  return name && checker.getSymbolAtLocation(name)?.declarations?.find(isFunction);
}

/** The function literal that a variable starts with. */
function startingLiteral(declaration: ts.Declaration | undefined): FunctionLiteral | undefined {
  const value = declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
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

/** Whether the program throws an object or an array that it spells: only the bridge carries one to JavaScript. */
const throwsLiteral = ({ flow }: KnownTypes): boolean =>
  [...flow.thrown.types].some(
    (type) =>
      typeof type !== "string" &&
      typeof type.origin.at !== "string" &&
      (ts.isObjectLiteralExpression(type.origin.at) || ts.isArrayLiteralExpression(type.origin.at)),
  );

type FunctionLiteral = ts.ArrowFunction | ts.FunctionExpression;
const isFunctionLiteral = (node: ts.Node): node is FunctionLiteral =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node);

/** Whether all that `fn` returns are functions by their text: no function crosses to JavaScript. */
function returnsFunction(fn: FunctionNode, checker: ts.TypeChecker): boolean {
  const returned = returnedExpressions(fn) ?? [];
  return returned.length > 0 && returned.every((value) => spellsFunction(value, checker));
}

/** Whether the expression spells a function, or names one by a variable that starts with it. */
function spellsFunction(expression: ts.Expression, checker: ts.TypeChecker): boolean {
  const node = skipOuterExpressions(expression);
  if (isFunctionLiteral(node)) return true;
  const declaration = ts.isIdentifier(node) ? checker.getSymbolAtLocation(node)?.valueDeclaration : undefined;
  return (declaration && ts.isFunctionDeclaration(declaration)) || startingLiteral(declaration) !== undefined;
}
