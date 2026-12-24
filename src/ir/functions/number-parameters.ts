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
 * parameter's type (`checker/declared-types.ts`). So this proof stands on its own, on the syntax and on which binding a name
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
  identifierValueSymbol,
  isNonReferenceName,
  isNumericCompoundAssignment,
  isStoreTarget,
  skipOuterExpressions,
  storedValue,
} from "../../shared/binding-writes.js";
import { identifierIndex } from "../../shared/callee-name-index.js";
import { isLetOrConstDeclarationList } from "../../shared/var-declaration-lists.js";
import { forEachChild, ts } from "../../ts-api.js";
import { everyYieldedValue, yieldsOperandOrSum } from "../analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { isBitwiseOperator, isNumericArithmeticOperator } from "../analysis/operand-admissibility.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { preparedOtherWrites } from "../modules/module-binding-script-var.js";
import { TYPED_ARRAY_CONSTRUCTORS, objectPrototypeConversion } from "../program/builtin-prototype-keys.js";
import { foldsBuiltinMember, pristineBuiltinGlobal } from "../realm/builtin-global-binding.js";
import { numberMathCallee } from "../realm/math-method-table.js";
import { prototypesArePristine } from "../realm/pristine-prototypes.js";
import { type CallsInSight, type NamedFunction, passedArguments } from "./calls-in-sight.js";
import { returnedExpressions } from "./function-body-shape.js";
import { SUMS, missingShown } from "./missing-element-uses.js";
import type { TypedArrayFlow } from "./typed-array-flow.js";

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

/** (#9065) `x: number`: the host and every call hand it a number, whatever the caller held. */
export const isDeclaredNumber = ({ type, questionToken }: ts.ParameterDeclaration): boolean =>
  type?.kind === ts.SyntaxKind.NumberKeyword && !questionToken;

/** The parameter has no type yet, and one of its own takes no member of the realm away from it. */
export const takesProvenType = ({ parent, name, type }: ts.ParameterDeclaration): boolean =>
  ts.isIdentifier(name) && !type && !readsRealmMember(name.text, parent);

const UNSIGNED_SHIFTS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
]);
const NUMBER_ARRAYS: ReadonlySet<string> = new Set(TYPED_ARRAY_CONSTRUCTORS);

/** The parameters of `sources`, all files of the program, that only ever hold a number. `calls` are theirs. */
export function numberParameters(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  calls: CallsInSight,
  typedArrays: Pick<TypedArrayFlow, "groupOf">,
): readonly ts.ParameterDeclaration[] {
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
    identifierValueSymbol(checker, name)?.valueDeclaration;
  const bindingIsNumber = (name: ts.Identifier): boolean => {
    const declaration = declarationOf(name);
    if (declaration === undefined) return false;
    if (ts.isParameter(declaration)) return isDeclaredNumber(declaration) || !parameterMayBeOther(declaration);
    return ts.isVariableDeclaration(declaration) && !variableMayBeOther(declaration);
  };
  /**
   * The numeric key of an integer names an element, any other one nothing: no prototype is asked for either. (#8993) A
   * missing key names the property a store under a missing key made.
   */
  const isTypedArrayElement = ({ expression, argumentExpression, questionDotToken }: ts.ElementAccessExpression) => {
    const array = skipOuterExpressions(expression);
    if (questionDotToken) return false;
    const variable = typedArrayVariable(array);
    return isNumber(argumentExpression)
      ? isTypedArray(array)
      : variable !== undefined && isNumberOrMissing(argumentExpression) && !propertyMayBeMore(variable);
  };
  const isTypedArray = (array: ts.Expression): boolean =>
    typedArrayVariable(array) !== undefined || typedArrays.groupOf(array) !== undefined;
  /** The property "undefined" of the typed array may hold something else than a number, or be inherited. */
  const propertyMayBeMore = solved((declaration: ts.VariableDeclaration): boolean => {
    const { name } = declaration;
    const holdsNumber = (use: ts.Identifier): boolean => {
      const member = use.parent;
      if (ts.isPropertyAccessExpression(member)) return ["length", "fill"].includes(member.name.text);
      if (!ts.isElementAccessExpression(member) || member.expression !== use) return use === name;
      const stored = storedValue(member);
      return stored ? isNumberOrMissing(stored) : !isStoreTarget(member);
    };
    const { text } = name as ts.Identifier;
    return (
      (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Export) !== 0 ||
      !prototypesArePristine("Array", sources, isNumberOrMissing) ||
      !(identifierIndex(name.getSourceFile()).get(text) ?? []).every(
        (use) => isNonReferenceName(use) || holdsNumber(use),
      )
    );
  });
  /** The constant with the typed array it allocates. */
  const typedArrayVariable = (array: ts.Expression): ts.VariableDeclaration | undefined => {
    const declaration = ts.isIdentifier(array) ? declarationOf(array) : undefined;
    if (!declaration || !ts.isVariableDeclaration(declaration) || !declaration.initializer) return undefined;
    if ((ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) return undefined;
    const made = skipOuterExpressions(declaration.initializer);
    const maker = ts.isNewExpression(made) ? made.expression : undefined;
    const isMade =
      maker !== undefined && ts.isIdentifier(maker) && NUMBER_ARRAYS.has(maker.text) && isBuiltinConstructor(maker);
    return isMade ? declaration : undefined;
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
    const math = numberMathCallee(expression);
    return math !== undefined && isBuiltinMath(math.receiver);
  };
  const callIsNumber = (call: ts.CallExpression): boolean => {
    if (isMathCall(call)) return true;
    const callee = ts.isIdentifier(call.expression) ? declarationOf(call.expression) : undefined;
    return callee !== undefined && calls.has(callee) && !resultMayBeOther(callee as NamedFunction);
  };
  const resultMayBeOther = solved((fn: NamedFunction): boolean => returnedExpressions(fn)?.every(isNumber) !== true);
  const showsMissing = missingShown({
    solved,
    calls,
    declarationOf,
    isMathCall,
    isNumberOrMissing,
    storesNumber: (target) =>
      ts.isElementAccessExpression(target) && isTypedArray(target.expression) && isNumber(target.argumentExpression),
    isNumberParameter: (parameter) => !parameterMayBeOther(parameter),
  });
  const parameterMayBeOther = solved((parameter: ts.ParameterDeclaration): boolean => {
    if (!takesProvenType(parameter)) return true;
    const isPassable = (argument: ts.Expression): boolean =>
      isNumber(argument) || (isNumberOrMissing(argument) && !showsMissing(parameter));
    return (
      passedArguments(parameter, calls)?.every(isPassable) !== true ||
      !onlyStores(parameter.name as ts.Identifier, isNumber)
    );
  });
  return [...calls.keys()].flatMap((fn) =>
    (fn as NamedFunction).parameters.filter((parameter) => !parameterMayBeOther(parameter)),
  );
}
