// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) The unannotated parameters that only ever hold a number, because every call of their function is in sight and
 * passes one.
 *
 * On the Prepared path such a parameter is the dynamic value, since a caller may pass anything: `mul32(a, b)` boxes both
 * numbers at each call and takes them apart in each operator. A function of a module that is only ever called by its name
 * has no other callers, so the arguments decide.
 *
 * Asked before the program is prepared, because the checker types every use of the parameter: the answer becomes the
 * parameter's type (`withNumberParameters`). So this proof stands on its own, on the syntax and on which binding a name
 * reads, never on the checker's types: it takes a value for a number only where the operators, literals and stores in
 * the source make it one. Every question asks for what may be no number, so numbers that only depend on each other (a
 * recursive call's argument) stay numbers.
 */
import {
  type IdentifierWrite,
  hasDynamicScope,
  identifierValueSymbol,
  isNonReferenceName,
  isNumericCompoundAssignment,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { aliasedSymbol } from "../../shared/aliased-symbol.js";
import { isLetOrConstDeclarationList } from "../../shared/var-declaration-lists.js";
import { forEachChild, ts } from "../../ts-api.js";
import { everyYieldedValue, yieldsOperandOrSum } from "../analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { isBitwiseOperator, isNumericArithmeticOperator } from "../analysis/operand-admissibility.js";
import { isAsyncFunction } from "../async/generator-selection.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { callReadsBinding, preparedOtherWrites } from "../modules/module-binding-script-var.js";
import { objectPrototypeConversion } from "../program/builtin-prototype-keys.js";
import { functionBodyAlwaysTerminates } from "./function-body-shape.js";
import { everyReturn } from "./function-returns.js";

type NamedFunction = ts.FunctionDeclaration & { readonly name: ts.Identifier; readonly body: ts.Block };

/** The calls of each function of `sources` that is only ever called by its name. */
function callsInSight(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
): ReadonlyMap<ts.Declaration, readonly ts.CallExpression[]> {
  const calls = new Map<ts.Declaration, ts.CallExpression[]>();
  // A direct eval may call any function of its module.
  if (sources.some(hasDynamicScope)) return calls;
  const names = new Set<string>();
  for (const source of sources)
    for (const statement of source.statements)
      if (isClosedFunction(statement) && !callReadsBinding(checker, statement)) {
        calls.set(statement, []);
        names.add(statement.name.text);
      }
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && names.has(node.text)) {
      const symbol = identifierValueSymbol(checker, node);
      const declaration = symbol && aliasedSymbol(checker, symbol)?.valueDeclaration;
      const known = declaration && calls.get(declaration);
      if (known && (declaration as NamedFunction).name !== node) {
        const call = node.parent;
        if (ts.isCallExpression(call) && call.expression === node && !call.questionDotToken) known.push(call);
        else calls.delete(declaration);
      }
    }
    forEachChild(node, visit);
  };
  if (calls.size > 0) sources.forEach((source) => visit(source));
  return calls;
}

/** A module's own function: no script global another script calls, no export, and no entry but its parameters. */
function isClosedFunction(statement: ts.Statement): statement is NamedFunction {
  return (
    ts.isFunctionDeclaration(statement) &&
    statement.name !== undefined &&
    statement.body !== undefined &&
    ts.isExternalModule(statement.getSourceFile()) &&
    !statement.modifiers?.length &&
    statement.asteriskToken === undefined &&
    // The arguments behind a rest parameter are read by the entry's count, which every parameter then shares.
    !statement.parameters.some(({ dotDotDotToken }) => dotDotDotToken) &&
    !readsArguments(statement.body)
  );
}

function readsArguments(node: ts.Node): boolean {
  return (
    (ts.isIdentifier(node) && node.text === "arguments" && !isNonReferenceName(node)) ||
    forEachChild(node, readsArguments) === true
  );
}

/**
 * An element or a conversion method is read off `name`. The realm answers it, and a program holds what that takes only
 * for a receiver of no known type.
 */
function readsRealmMember(name: string, node: ts.Node): boolean {
  if (
    ts.isElementAccessExpression(node) ||
    (ts.isPropertyAccessExpression(node) && objectPrototypeConversion(node.name.text) !== undefined)
  ) {
    const receiver = skipOuterExpressions(node.expression);
    if (ts.isIdentifier(receiver) && receiver.text === name) return true;
  }
  return forEachChild(node, (child) => readsRealmMember(name, child)) === true;
}

const UNSIGNED_SHIFTS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
]);
/** The parameters of `sources`, all files of the program, that only ever hold a number. */
export function numberParameters(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
): readonly ts.ParameterDeclaration[] {
  const calls = callsInSight(checker, sources);
  const solved = leastFixpointOfQuestions();
  const mayBeOther = solved((node: ts.Expression): boolean => !computesNumber(node));
  const isNumber = (value: ts.Expression): boolean =>
    everyYieldedValue(value, (yielded) => !mayBeOther(skipOuterExpressions(yielded)));

  const computesNumber = (node: ts.Expression): boolean => {
    if (ts.isNumericLiteral(node)) return true;
    if (ts.isPrefixUnaryExpression(node))
      return node.operator === ts.SyntaxKind.PlusToken
        ? true
        : node.operator !== ts.SyntaxKind.ExclamationToken && isNumber(node.operand);
    if (ts.isPostfixUnaryExpression(node)) return isNumber(node.operand);
    if (ts.isBinaryExpression(node)) return binaryIsNumber(node);
    if (ts.isIdentifier(node)) return bindingIsNumber(node);
    return ts.isCallExpression(node) && callIsNumber(node);
  };
  const binaryIsNumber = (node: ts.BinaryExpression): boolean => {
    const { left, right } = node;
    const { kind } = node.operatorToken;
    if (UNSIGNED_SHIFTS.has(kind)) return true;
    // A BigInt beside a Number throws, so one operand decides.
    if (isNumericArithmeticOperator(kind) || isBitwiseOperator(kind) || isNumericCompoundAssignment(kind))
      return isNumber(left) || isNumber(right);
    return yieldsOperandOrSum(node) && isNumber(left) && isNumber(right);
  };
  const bindingIsNumber = (name: ts.Identifier): boolean => {
    const declaration = checker.getSymbolAtLocation(name)?.valueDeclaration;
    if (declaration === undefined) return false;
    if (ts.isParameter(declaration)) return !parameterMayBeOther(declaration);
    return ts.isVariableDeclaration(declaration) && !variableMayBeOther(declaration);
  };
  const storesNumber = (store: IdentifierWrite): boolean => {
    // The elements of a pattern are lowered as dynamic values.
    if (isAssignedByPatternOrForOfHead(store.target)) return false;
    if (store.kind === "value") return isNumber(store.expr);
    return store.kind === "numeric" && isNumber(store.target);
  };
  const onlyStoresNumbers = (name: ts.Identifier): boolean =>
    preparedOtherWrites(checker, name)?.every(storesNumber) === true;
  const variableMayBeOther = solved(
    ({ name, parent, initializer }: ts.VariableDeclaration): boolean =>
      !ts.isIdentifier(name) ||
      // A `var` holds `undefined` before its initializer runs.
      !(ts.isVariableDeclarationList(parent) && isLetOrConstDeclarationList(parent)) ||
      initializer === undefined ||
      !isNumber(initializer) ||
      !onlyStoresNumbers(name),
  );
  const callIsNumber = (call: ts.CallExpression): boolean => {
    const callee = ts.isIdentifier(call.expression)
      ? checker.getSymbolAtLocation(call.expression)?.valueDeclaration
      : undefined;
    return callee !== undefined && calls.has(callee) && !resultMayBeOther(callee as NamedFunction);
  };
  const resultMayBeOther = solved(
    (fn: NamedFunction): boolean =>
      isAsyncFunction(fn) ||
      !functionBodyAlwaysTerminates(fn.body) ||
      !everyReturn(fn.body, (value) => value !== undefined && isNumber(value)),
  );
  const parameterMayBeOther = solved((parameter: ts.ParameterDeclaration): boolean => {
    const { parent: fn, name, type, initializer } = parameter;
    if (!ts.isIdentifier(name) || type || initializer || readsRealmMember(name.text, (fn as NamedFunction).body))
      return true;
    const index = fn.parameters.indexOf(parameter);
    const passes = calls.get(fn)?.map((call) => call.arguments);
    return (
      !passes?.length ||
      !passes.every(
        (args) => index < args.length && !args.slice(0, index + 1).some(ts.isSpreadElement) && isNumber(args[index]!),
      ) ||
      !onlyStoresNumbers(name)
    );
  });
  return [...calls.keys()].flatMap((fn) =>
    (fn as NamedFunction).parameters.filter((parameter) => !parameterMayBeOther(parameter)),
  );
}
