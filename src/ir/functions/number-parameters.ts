// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8886) The unannotated parameters that only ever hold a number, because every call of their function is in sight and
 * passes one.
 *
 * On the Prepared path such a parameter is the dynamic value, since a caller may pass anything: `mul32(a, b)` boxes both
 * numbers at each call and takes them apart in each operator. A function whose calls are all in sight
 * (`calls-in-sight.ts`) has no other callers, so the arguments decide.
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
import { type IdentifierWrite, isStoreTarget, skipOuterExpressions, storedValue } from "../../shared/binding-writes.js";
import type { ProvenDeclaration } from "../../shared/proven-types.js";
import { referencesTo } from "../../shared/callee-name-index.js";
import { isLetOrConstDeclarationList } from "../../shared/var-declaration-lists.js";
import { forEachChild, ts } from "../../ts-api.js";
import { everyYieldedValue } from "../analysis/carrier-expression.js";
import { leastFixpointOfQuestions } from "../analysis/least-fixpoint.js";
import { answersNumber } from "../analysis/number-operations.js";
import { holdsIntegers } from "../core/number-buffers.js";
import { missingNumbers } from "../dynamic/missing-numbers.js";
import { TYPED_ARRAYS } from "../dynamic/number-memory-allocations.js";
import type { InitializedLocal } from "../dynamic/proven-numbers.js";
import { enclosingFunctionBody } from "./function-declaration-values.js";
import { copyTarget, isOnlyConstructed, writeStatement } from "../arrays/typed-array-uses.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { preparedOtherWrites } from "../modules/module-binding-script-var.js";
import { TYPED_ARRAY_CONSTRUCTORS, objectPrototypeConversion } from "../program/builtin-prototype-keys.js";
import { foldsBuiltinMember, pristineBuiltinGlobal } from "../realm/builtin-global-binding.js";
import { parameterIsWritten } from "../numeric/lattice-param-facts.js";
import { numberMathCallee } from "../realm/math-method-table.js";
import { prototypesArePristine } from "../realm/pristine-prototypes.js";
import {
  type CallsInSight,
  type NamedFunction,
  calledFunction,
  declarationRead,
  passedArguments,
} from "./calls-in-sight.js";
import { returnedExpressions } from "./function-body-shape.js";
import { missingShown } from "./missing-element-uses.js";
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

/** It takes a proven type and keeps what it got: a value stored into it later would need a conversion of its own. */
export const takesConstantType = (parameter: ts.ParameterDeclaration): boolean =>
  takesProvenType(parameter) && !parameterIsWritten(parameter);

const NUMBER_ARRAYS: ReadonlySet<string> = new Set(TYPED_ARRAY_CONSTRUCTORS);

/**
 * The parameters of `sources`, all files of the program, that only ever hold a number, and (#9270) the functions that
 * only ever answer one. `calls` are theirs.
 */
export function provenNumbers(
  checker: ts.TypeChecker,
  sources: readonly ts.SourceFile[],
  calls: CallsInSight,
  typedArrays: Pick<TypedArrayFlow, "groupOf">,
): readonly ProvenDeclaration["declaration"][] {
  const isBuiltinMath = foldsBuiltinMember(checker, sources);
  const isBuiltin = pristineBuiltinGlobal(checker, sources);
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
  const isNumberOrMissing = (value: ts.Expression): boolean =>
    everyYieldedValue(value, (yielded) => !mayBeMore(skipOuterExpressions(yielded)));

  const computesNumber = (node: ts.Expression): boolean => {
    if (ts.isIdentifier(node)) return bindingIsNumber(node);
    if (ts.isCallExpression(node)) return callIsNumber(node);
    return answersNumber(node, { isNumber, isNumberOrMissing });
  };
  // Also an imported one, as only the module that declares a binding writes it.
  const declarationOf = (name: ts.Identifier): ts.Declaration | undefined => declarationRead(checker, name);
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
    if (questionDotToken) return false;
    if (isNumber(argumentExpression)) return isTypedArray(expression);
    const array = typedArrayOf(expression);
    return array !== undefined && isNumberOrMissing(argumentExpression) && !propertyMayBeMore(array);
  };
  const isTypedArray = (array: ts.Expression): boolean =>
    typedArrayOf(array) !== undefined || typedArrays.groupOf(skipOuterExpressions(array)) !== undefined;
  /** The property "undefined" of the array may hold something else than a number. */
  const propertyMayBeMore = solved(
    (array: ts.VariableDeclaration): boolean =>
      !onlyMadeBy(array, (store) => {
        const stored = storedValue(store);
        return stored !== undefined && isNumberOrMissing(stored);
      }),
  );
  const mayHaveProperty = solved(
    (array: ts.VariableDeclaration): boolean =>
      !onlyMadeBy(array, ({ argumentExpression }) => isNumber(argumentExpression)),
  );
  /** Only stores that pass `isKnown` can make the property: the array has no other name, and does not inherit one. */
  const onlyMadeBy = (
    array: ts.VariableDeclaration,
    isKnown: (store: ts.ElementAccessExpression) => boolean,
  ): boolean => {
    const isKnownUse = (use: ts.Identifier): boolean => {
      const member = use.parent;
      if (ts.isPropertyAccessExpression(member))
        return member.name.text === "length" || writeStatement(member.parent)?.array === use;
      const target = copyTarget(use);
      if (target) return isPlainTypedArray(target);
      if (!ts.isElementAccessExpression(member) || member.expression !== use) return use === array.name;
      return isStoreTarget(member) ? isKnown(member) : isNumberOrMissing(member.argumentExpression);
    };
    return (
      (ts.getCombinedModifierFlags(array) & ts.ModifierFlags.Export) === 0 &&
      isOnlyConstructed(makerOf(array)!.text, sources) &&
      prototypesArePristine("Array", sources, isNumberOrMissing) &&
      referencesTo((array.name as ts.Identifier).text, array.getSourceFile()).every(isKnownUse)
    );
  };
  /** (#9978) Its methods are those of the realm. */
  const isPlainTypedArray = (expression: ts.Expression): boolean => {
    const array = typedArrayOf(expression);
    return array !== undefined && !mayHaveProperty(array);
  };
  /** The declaration of the typed array `expression` names. */
  const typedArrayOf = (expression: ts.Expression): ts.VariableDeclaration | undefined => {
    const array = skipOuterExpressions(expression);
    const declaration = ts.isIdentifier(array) ? declarationOf(array) : undefined;
    return declaration && ts.isVariableDeclaration(declaration) && makerOf(declaration) ? declaration : undefined;
  };
  /** The constructor of the typed array that is all the constant ever holds. */
  const makerOf = (declaration: ts.VariableDeclaration): ts.Identifier | undefined => {
    if ((ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.BlockScoped) !== ts.NodeFlags.Const) return undefined;
    const made = declaration.initializer && skipOuterExpressions(declaration.initializer);
    const maker = made && ts.isNewExpression(made) ? made.expression : undefined;
    const isMaker = maker && ts.isIdentifier(maker) && NUMBER_ARRAYS.has(maker.text) && isBuiltin(maker);
    return isMaker ? maker : undefined;
  };
  type Proof = (value: ts.Expression) => boolean;
  const onlyStores = (name: ts.Identifier, isProven: Proof): boolean =>
    preparedOtherWrites(checker, name)?.every((store: IdentifierWrite) => {
      // The elements of a pattern are lowered as dynamic values.
      if (isAssignedByPatternOrForOfHead(store.target) || ts.isBindingElement(store.target.parent)) return false;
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
  const isNumberConversion = ({ expression }: ts.CallExpression): boolean =>
    ts.isIdentifier(expression) && expression.text === "Number" && isBuiltin(expression);
  const isMathCall = ({ expression }: ts.CallExpression): boolean => {
    const math = numberMathCallee(expression);
    return math !== undefined && isBuiltinMath(math.receiver);
  };
  const callIsNumber = (call: ts.CallExpression): boolean => {
    if (isMathCall(call) || isNumberConversion(call)) return true;
    const callee = calledFunction(call, calls, declarationOf);
    return callee !== undefined && !resultMayBeOther(callee);
  };
  const resultMayBeOther = solved((fn: NamedFunction): boolean => returnedExpressions(fn)?.every(isNumber) !== true);
  const declarationNamed = (node: ts.Node) => (ts.isIdentifier(node) ? declarationOf(node) : undefined);
  const { areComparable } = missingNumbers({
    oracle: {
      valueDeclarationOf: declarationNamed,
      aliasedValueDeclarationOf: declarationNamed,
      variableDeclarationOf: (node) => {
        const declaration = declarationNamed(node);
        return declaration && ts.isVariableDeclaration(declaration) ? declaration : undefined;
      },
    },
    solved,
    isInitializedLocal: (declaration): declaration is InitializedLocal =>
      declaration.initializer !== undefined &&
      ts.isIdentifier(declaration.name) &&
      ts.isVariableDeclarationList(declaration.parent) &&
      isLetOrConstDeclarationList(declaration.parent) &&
      enclosingFunctionBody(declaration) !== undefined,
    otherWrites: (name) => preparedOtherWrites(checker, name),
    calls: () => calls,
    findsElement: () => false,
    mayHoldNonFinite: (array) => !holdsOnlyIntegers(array),
  });
  const holdsOnlyIntegers = (array: ts.Expression): boolean => {
    const type = typedArrays.groupOf(skipOuterExpressions(array))?.type;
    const own = type === undefined ? typedArrayOf(array) : undefined;
    const elements = TYPED_ARRAYS.get(type ?? (own && isPlainTypedArray(array) ? makerOf(own)!.text : ""));
    return elements !== undefined && holdsIntegers({ element: elements[0] });
  };
  const showsMissing = missingShown({
    solved,
    calls,
    declarationOf,
    isMathCall,
    isNumberOrMissing,
    storesNumber: (target) =>
      ts.isElementAccessExpression(target) && isTypedArray(target.expression) && isNumber(target.argumentExpression),
    areComparable,
    lacksUndefinedProperty: isPlainTypedArray,
    isNumberHolder: (holder) => !(ts.isParameter(holder) ? parameterMayBeOther(holder) : variableMayBeOther(holder)),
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
  // A function that only throws answers nothing.
  const answersOnlyNumbers = (fn: NamedFunction): boolean =>
    !fn.type && returnedExpressions(fn)?.length !== 0 && !resultMayBeOther(fn);
  return ([...calls.keys()] as NamedFunction[]).flatMap((fn) => [
    ...fn.parameters.filter((parameter) => !parameterMayBeOther(parameter)),
    ...(answersOnlyNumbers(fn) ? [fn] : []),
  ]);
}
