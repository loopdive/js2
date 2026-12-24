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
 * the source make it one, or (#8968) the built-in `Math` answers it. Every question asks for what may be no number, so
 * numbers that only depend on each other (a recursive call's argument) stay numbers.
 *
 * (#8968) An element of a typed array is a number or `undefined`, and arithmetic makes a number of either. A parameter
 * takes one too where every use of it applies ToNumber, or asks its truth: then the NaN the call makes of `undefined`
 * answers the same.
 */
import {
  type IdentifierWrite,
  isNumericCompoundAssignment,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { isLetOrConstDeclarationList } from "../../shared/var-declaration-lists.js";
import { forEachChild, ts } from "../../ts-api.js";
import { everyYieldedValue, yieldsOperandOrSum } from "../analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { isCondition } from "../analysis/i32-slots.js";
import {
  isBitwiseOperator,
  isNumericArithmeticOperator,
  isNumericReaderOperator,
} from "../analysis/operand-admissibility.js";
import { isAsyncFunction } from "../async/generator-selection.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { TYPED_ARRAY_CONSTRUCTORS } from "../../runtime/contracts/realm-buffer-family.js";
import { preparedOtherWrites } from "../modules/module-binding-script-var.js";
import { objectPrototypeConversion } from "../program/builtin-prototype-keys.js";
import { foldsBuiltinMember, pristineBuiltinGlobal } from "../realm/builtin-global-binding.js";
import { IR_MATH_METHOD_TABLE, mathCallee } from "../realm/math-method-table.js";
import { type NamedFunction, callsInSight, passedArguments } from "./calls-in-sight.js";
import { functionBodyAlwaysTerminates } from "./function-body-shape.js";
import { everyReturn } from "./function-returns.js";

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
const SUMS: ReadonlySet<ts.SyntaxKind> = new Set([ts.SyntaxKind.PlusToken, ts.SyntaxKind.PlusEqualsToken]);
const NUMBER_ARRAYS: ReadonlySet<string> = new Set(TYPED_ARRAY_CONSTRUCTORS);

/** The parameters of `sources`, all files of the program, that only ever hold a number. */
export function numberParameters(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
): readonly ts.ParameterDeclaration[] {
  const calls = callsInSight(checker, sources);
  if (calls.size === 0) return [];
  const isBuiltinMath = foldsBuiltinMember(checker, sources);
  const isBuiltinConstructor = pristineBuiltinGlobal(checker, sources);
  const solved = leastFixpointOfQuestions();
  const mayBeOther = solved((node: ts.Expression): boolean => !computesNumber(node));
  const isNumber = (value: ts.Expression): boolean =>
    everyYieldedValue(value, (yielded) => !mayBeOther(skipOuterExpressions(yielded)));
  const mayBeMore = solved((node: ts.Expression): boolean => {
    if (ts.isElementAccessExpression(node)) return !isTypedArrayElement(node);
    const declaration = ts.isIdentifier(node) ? declarationOf(node) : undefined;
    return (
      !(declaration && ts.isVariableDeclaration(declaration) && !variableMayBeMore(declaration)) && !isNumber(node)
    );
  });
  /** A number or `undefined`: ToNumber makes a number of it, and beside a BigInt it throws. */
  const isNumberOrMissing = (value: ts.Expression): boolean =>
    everyYieldedValue(value, (yielded) => !mayBeMore(skipOuterExpressions(yielded)));

  const computesNumber = (node: ts.Expression): boolean => {
    if (ts.isNumericLiteral(node)) return true;
    if (ts.isPrefixUnaryExpression(node))
      return node.operator === ts.SyntaxKind.PlusToken
        ? true
        : node.operator !== ts.SyntaxKind.ExclamationToken && isNumberOrMissing(node.operand);
    if (ts.isPostfixUnaryExpression(node)) return isNumberOrMissing(node.operand);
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
      return isNumberOrMissing(left) || isNumberOrMissing(right);
    if (SUMS.has(kind)) return isNumberOrMissing(left) && isNumberOrMissing(right);
    return yieldsOperandOrSum(node) && isNumber(left) && isNumber(right);
  };
  const declarationOf = (name: ts.Identifier): ts.Declaration | undefined =>
    checker.getSymbolAtLocation(name)?.valueDeclaration;
  const bindingIsNumber = (name: ts.Identifier): boolean => {
    const declaration = declarationOf(name);
    if (declaration === undefined) return false;
    if (ts.isParameter(declaration)) return !parameterMayBeOther(declaration);
    return ts.isVariableDeclaration(declaration) && !variableMayBeOther(declaration);
  };
  /** The numeric key of an integer names an element, any other one nothing: no prototype is asked for either. */
  const isTypedArrayElement = ({ expression, argumentExpression, questionDotToken }: ts.ElementAccessExpression) =>
    !questionDotToken && isTypedArray(skipOuterExpressions(expression)) && isNumber(argumentExpression);
  const isTypedArray = (array: ts.Expression): boolean => {
    const declaration = ts.isIdentifier(array) ? declarationOf(array) : undefined;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return false;
    if ((ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) return false;
    const made = skipOuterExpressions(declaration.initializer);
    const maker = ts.isNewExpression(made) ? made.expression : undefined;
    return (
      maker !== undefined && ts.isIdentifier(maker) && NUMBER_ARRAYS.has(maker.text) && isBuiltinConstructor(maker)
    );
  };
  type Proof = (value: ts.Expression) => boolean;
  const onlyStores = (name: ts.Identifier, isProven: Proof): boolean =>
    preparedOtherWrites(checker, name)?.every((store: IdentifierWrite) => {
      // The elements of a pattern are lowered as dynamic values.
      if (isAssignedByPatternOrForOfHead(store.target)) return false;
      if (store.kind === "value") return isProven(store.expr);
      return store.kind === "numeric" && isNumberOrMissing(store.target);
    }) === true;
  const onlyHolds = ({ name, parent, initializer }: ts.VariableDeclaration, isProven: Proof): boolean =>
    ts.isIdentifier(name) &&
    // A `var` holds `undefined` before its initializer runs.
    ts.isVariableDeclarationList(parent) &&
    isLetOrConstDeclarationList(parent) &&
    initializer !== undefined &&
    isProven(initializer) &&
    onlyStores(name, isProven);
  const variableMayBeOther = solved((variable: ts.VariableDeclaration): boolean => !onlyHolds(variable, isNumber));
  const variableMayBeMore = solved(
    (variable: ts.VariableDeclaration): boolean => !onlyHolds(variable, isNumberOrMissing),
  );
  const isMathCall = ({ expression }: ts.CallExpression): boolean => {
    const math = mathCallee(expression);
    return math !== undefined && IR_MATH_METHOD_TABLE[math.method] !== undefined && isBuiltinMath(math.receiver);
  };
  const callIsNumber = (call: ts.CallExpression): boolean => {
    if (isMathCall(call)) return true;
    const callee = ts.isIdentifier(call.expression) ? declarationOf(call.expression) : undefined;
    return callee !== undefined && calls.has(callee) && !resultMayBeOther(callee as NamedFunction);
  };
  const resultMayBeOther = solved(
    (fn: NamedFunction): boolean =>
      isAsyncFunction(fn) ||
      !functionBodyAlwaysTerminates(fn.body) ||
      !everyReturn(fn.body, (value) => value !== undefined && isNumber(value)),
  );
  /** Some use of the parameter tells `undefined` from NaN: it does more than apply ToNumber to it, or ask its truth. */
  const showsMissing = solved((parameter: ts.ParameterDeclaration): boolean => {
    const shows = (node: ts.Node): boolean =>
      ts.isIdentifier(node) && node !== parameter.name && declarationOf(node) === parameter
        ? !isConverted(node)
        : forEachChild(node, shows) === true;
    return shows((parameter.parent as NamedFunction).body);
  });
  const isConverted = (name: ts.Identifier): boolean => {
    const use = outermostParenthesized(name);
    const user = use.parent;
    if (ts.isPrefixUnaryExpression(user) || ts.isPostfixUnaryExpression(user) || isCondition(use)) return true;
    if (ts.isCallExpression(user)) return isConvertedArgument(user, use);
    if (!ts.isBinaryExpression(user)) return false;
    const { kind } = user.operatorToken;
    if (kind === ts.SyntaxKind.EqualsToken) return user.left === use;
    if (SUMS.has(kind)) return isNumberOrMissing(user.left === use ? user.right : user.left);
    return isNumericReaderOperator(kind) || isNumericCompoundAssignment(kind);
  };
  const isConvertedArgument = (call: ts.CallExpression, argument: ts.Expression): boolean => {
    if (isMathCall(call)) return true;
    const callee = ts.isIdentifier(call.expression) ? declarationOf(call.expression) : undefined;
    const index = call.arguments.indexOf(argument);
    if (!callee || !calls.has(callee) || call.arguments.slice(0, index).some(ts.isSpreadElement)) return false;
    const taker = (callee as NamedFunction).parameters[index];
    return taker !== undefined && !parameterMayBeOther(taker) && !showsMissing(taker);
  };
  const parameterMayBeOther = solved((parameter: ts.ParameterDeclaration): boolean => {
    const { parent: fn, name, type } = parameter;
    if (!ts.isIdentifier(name) || type || readsRealmMember(name.text, (fn as NamedFunction).body)) return true;
    const isPassable = (argument: ts.Expression): boolean =>
      isNumber(argument) || (isNumberOrMissing(argument) && !showsMissing(parameter));
    return passedArguments(parameter, calls)?.every(isPassable) !== true || !onlyStores(name, isNumber);
  });
  return [...calls.keys()].flatMap((fn) =>
    (fn as NamedFunction).parameters.filter((parameter) => !parameterMayBeOther(parameter)),
  );
}
