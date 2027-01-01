// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) The array literals the Prepared lane lays out as a vector of unboxed numbers instead of a realm array.
 *
 * A realm array is a hash table, because any code may define a getter on an index, freeze it or read it as an object.
 * A literal whose every use is visible in its function, never leaves it and only stores numbers can observe none of
 * that. (#8537) Neither can the array a method makes of such a vector (`arrays/vector-methods.ts`).
 * `EmptyArrayElementInference` closes the aliases and the escapes; this module adds what the native dynamic lane needs
 * before a source node may be typed by it:
 *
 * - every stored value is a number, for the checker (from-ast types by it) and here: it does not carry the dynamic
 *   value;
 * - every index is a number, and every stored one names an element, close enough that filling the gap before it costs
 *   little: another key (`a[-1]`, `a["length"]`) names a property, which a vector does not have;
 * - every element read finds an element (`number-vector-elements.ts`), or is consumed as a number. A missing element is
 *   `undefined`, which the vector reads as NaN: the same value once ToNumber is applied to it, a different one to
 *   `=== undefined`, `typeof` or a copy;
 * - a missing element inherits nothing (`prototypesArePristine`).
 *
 * An array may take its numbers from another one (`a.push(b[0] * 2)`), a local or a function result between them, and
 * the other way round. So each question here asks for what is no number, and is answered in one fixpoint with what
 * carries the dynamic value: such a cycle holds numbers unless something else enters it.
 *
 * Fail-closed: a use this module does not model keeps the realm array.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import {
  isDeleteOperand,
  isStoreTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { suspends } from "../analysis/loop-counter.js";
import { isEqualityOperator, isNumberCompoundAssignOperator, isUpdate } from "../analysis/operand-admissibility.js";
import {
  type EmptyArrayElementInference,
  inferArrayElementTypes,
  type ProvenVectorUses,
} from "../arrays/array-element-inference.js";
import { isSizedArray, type SizedArray } from "../../shared/sized-arrays.js";
import { vectorMethodCall } from "../arrays/vector-methods.js";
import { typedArrayType } from "../core/number-buffers.js";
import { irVal, irVec, type IrType } from "../core/types.js";
import { isAssignmentOperatorKind } from "../bindings/assignment-statement-shape.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import type { CallsInSight } from "../functions/calls-in-sight.js";
import { mayReplaceArrayIterator } from "../functions/counted-arguments.js";
import { enclosingFunction, enclosingFunctionBody } from "../functions/function-declaration-values.js";
import type { FunctionPlace } from "../functions/function-places.js";
import { typedArrayFlow } from "../functions/typed-array-flow.js";
import { inPlaceCall } from "../functions/in-place-callback.js";
import { prototypesArePristine } from "../realm/pristine-prototypes.js";
import { missingNumbers } from "./missing-numbers.js";
import { normalCompletion } from "./normal-completion.js";
import { type NumberConsumption, numberConsumers } from "./number-consumers.js";
import { vectorElements } from "./number-vector-elements.js";
import type { VectorGroup } from "./vector-uses.js";
import { type InitializedLocal, isMemberRead, type NumberSources, provenNumbers } from "./proven-numbers.js";
import { projectedScans } from "./projected-scans.js";
import { projectedTables, type ColumnOf } from "./projected-tables.js";
import { moduleNumberBuffers, type ModuleVariables } from "./module-number-buffers.js";
import {
  NO_NUMBER_BUFFERS,
  type NumberBufferProgram,
  type SourceNumberBuffers,
  sourceNumberBuffers,
} from "./source-number-buffers.js";
import { parameterOwner, vectorMethodCalls } from "./vector-method-calls.js";
import { elementNameOf, iteratedAs } from "./vector-iteration.js";
import { sharedVectors, vectorPlaces } from "./vector-places.js";

export interface SourceNumberVectors
  extends Pick<NumberConsumption, "convertsArguments">, ReturnType<typeof projectedScans> {
  /** `expression` is a number vector: what allocates it, or a name every value of which is one. */
  readonly isVector: (expression: ts.Expression) => boolean;
  /** (#9302) The parameter or the result is a number vector. */
  readonly holdsVectors: (place: FunctionPlace) => boolean;
  /** The array is one, or (#8886) a number buffer. */
  readonly holdsNumbers: (array: ts.Expression) => boolean;
  /**
   * Whether `expression` is a dynamic value, where it is known here: an array of numbers, (#9091) a typed array that is
   * a value, and the numbers and booleans read from either are none; an element that may answer `undefined` is one.
   */
  readonly isDynamic: (expression: ts.Expression) => boolean | undefined;
  /** (#8886) The arrays that are memory of numbers. */
  readonly buffers: SourceNumberBuffers;
  readonly columnOf: ColumnOf;
  /**
   * (#8993) Both operands are numbers that may stand for missing elements: then they are equal if both are NaN. They
   * are numbers only because {@link areComparable} said that neither is NaN for another reason.
   */
  readonly equatesMissing: (operation: ts.BinaryExpression) => boolean;
  /**
   * `node` reads a number out of such an array: an element, its `length`, what a method answers, (#8537) a parameter
   * of a callback put in place, or (#9562) the name a `for-of` head gives each element.
   */
  readonly readsNumber: (node: ts.Expression) => boolean;
  /** The same out of an array that is a number vector if it is proven to be one. */
  readonly mayReadNumber: (node: ts.Expression) => boolean;
  /** The value is a number, perhaps one computed from numbers out of a number vector. */
  readonly isNumber: (value: ts.Expression) => boolean;
  /** Every value the local ever holds is such a number. */
  readonly onlyHoldsNumbers: (local: ts.VariableDeclaration) => boolean;
  /** (#8382) `access` reads or stores an element the number vector surely has by then. */
  readonly hasElement: (access: ts.ElementAccessExpression) => boolean;
  /** (#8666) For how many elements the number vector `literal` allocates should have room, if it is one. */
  readonly roomOf: (literal: ts.ArrayLiteralExpression) => number | undefined;
  /** (#8537) `fn` is a callback of a number vector's method, or a proven array's, and takes the place of its calls. */
  readonly isInPlace: (fn: ts.Node | undefined) => boolean;
  /** An element that an array or an arguments object lacks may be one of a prototype. */
  readonly mayInheritElements: () => boolean;
}

export interface NumberVectorProgram
  extends
    Pick<NumberSources, "carries" | "otherWrites">,
    Omit<ModuleVariables, "ranges">,
    Pick<NumberConsumption, "convertsArguments">,
    Pick<NumberBufferProgram, "structMemory" | "isDeadCode"> {
  /** (#10780) The call is that of a method of a proven array (`classes/proven-array-callbacks.ts`). */
  readonly visitsProvenArray: (call: ts.CallExpression) => boolean;
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly oracle: TypeOracle;
  /** The functions all of whose calls the source spells. */
  readonly calls: () => CallsInSight;
  /** The fixpoint `carries` is answered by. */
  readonly solved: FixpointQuestions;
  /** The checker's type or dead code says that the key names no member that leads to a prototype. */
  readonly isHarmlessKey: (key: ts.Expression) => boolean;
  /** A `var` that may be read before its declaration stores into it. */
  readonly isHoisted: (declaration: ts.VariableDeclaration) => boolean;
}

type VectorFunction = Parameters<typeof inferArrayElementTypes>[0];

const NO_NUMBER_VECTORS: SourceNumberVectors = {
  isVector: () => false,
  holdsVectors: () => false,
  holdsNumbers: () => false,
  isDynamic: () => undefined,
  buffers: NO_NUMBER_BUFFERS,
  columnOf: () => undefined,
  scanOf: () => undefined,
  scanWrite: () => undefined,
  equatesMissing: () => false,
  readsNumber: () => false,
  mayReadNumber: () => false,
  isNumber: () => false,
  onlyHoldsNumbers: () => false,
  hasElement: () => false,
  roomOf: () => undefined,
  isInPlace: () => false,
  convertsArguments: () => false,
  mayInheritElements: () => true,
};

/** A function's own variable that no read sees before its initializer is stored. */
const initializedLocals =
  (isHoisted: NumberVectorProgram["isHoisted"]) =>
  (declaration: ts.VariableDeclaration): declaration is InitializedLocal =>
    declaration.initializer !== undefined &&
    ts.isIdentifier(declaration.name) &&
    enclosingFunctionBody(declaration) !== undefined &&
    !isHoisted(declaration);

/** Without a `program` (a lane without the dynamic carrier) there is none. */
export function sourceNumberVectors(program: NumberVectorProgram | undefined): SourceNumberVectors {
  if (program === undefined) return NO_NUMBER_VECTORS;
  const { sourceFiles, oracle, solved, carries, otherWrites, isHoisted, isPristineGlobal, calls, convertsArguments } =
    program;
  const inferences = new Map<VectorFunction, EmptyArrayElementInference>();
  const owners = new Map<VectorGroup, VectorFunction>();
  const places = vectorPlaces(oracle, calls);
  const isAllocation = (node: ts.Node): node is SizedArray => isSizedArray(node) && isPristineGlobal(node.expression);
  const provenUses: ProvenVectorUses = {
    methodOf: vectorMethodCall,
    isInPlace: (fn) => inPlaceCall(fn) !== undefined,
    isAllocation,
    isIterated: (value) => elementNameOf(value) !== undefined && !sourceFiles.some(mayReplaceArrayIterator),
    comesFromFunction: (origin) => places.mayHoldArrays(ts.isParameter(origin) ? origin : places.calleeOf(origin)),
    goesToFunction: (value) => places.mayHoldArrays(places.placeOf(value)),
  };
  const inferenceOf = (fn: VectorFunction): EmptyArrayElementInference => {
    let inference = inferences.get(fn);
    if (!inference) inferences.set(fn, (inference = inferArrayElementTypes(fn, oracle, provenUses)));
    return inference;
  };
  /**
   * (#8537) The function whose names `node` uses: a callback that could be put in place is read with the function around
   * it. If it is not put in place after all, `holdsOther` finds that its code uses the group from outside.
   */
  const homeOf = (node: ts.Node): VectorFunction | undefined => {
    const fn = enclosingFunction(node) as VectorFunction | undefined;
    const place = fn && inPlaceCall(fn);
    const group = place && groupOf(place.receiver);
    return group ? owners.get(group) : fn;
  };
  const groupOf = (expression: ts.Expression): VectorGroup | undefined => {
    const node = skipOuterExpressions(expression);
    if (
      !ts.isIdentifier(node) &&
      !ts.isArrayLiteralExpression(node) &&
      !ts.isCallExpression(node) &&
      !isAllocation(node)
    )
      return undefined;
    const fn = homeOf(node);
    // The inference reads a function. A frame that keeps its locals over a `yield` or an `await` has no vector slot.
    if (!fn?.body || ts.isClassStaticBlockDeclaration(fn) || suspends(fn)) return undefined;
    const group = inferenceOf(fn).resultForExpression(node);
    if (group?.kind !== "resolved" || group.elementKind !== "number") return undefined;
    owners.set(group, fn);
    return group;
  };
  const bodyOf = (group: VectorGroup): ts.Node => owners.get(group)!.body!;
  const isInitializedLocal = initializedLocals(isHoisted);
  /** The question of `proven-types.ts` with what is known by now of hoisting and of the order modules run in. */
  const keepsInitializer = (variable: ts.VariableDeclaration): boolean =>
    (isInitializedLocal(variable) || program.isInitializedAtTop(variable)) &&
    otherWrites(variable.name as ts.Identifier)?.length === 0;
  const ranges = { oracle, keepsInitializer };
  const { mayBeMissing, mayBeNaN } = missingNumbers({
    oracle,
    ranges,
    solved,
    isInitializedLocal,
    otherWrites,
    calls,
    findsElement: (read) => (groupOf(read.expression) === undefined ? buffers.hasElement(read) : findsElement(read)),
    mayReadNonFinite: ({ expression }) => buffers.mayHoldNonFinite(expression),
  });
  const { parametersOf, sharedWith } = sharedVectors(places, groupOf, (group) => owners.get(group)!);
  const elements = vectorElements({
    oracle,
    ranges,
    groupOf,
    bodyOf,
    sharedWith,
    solved,
    mayBeMissing,
    isVector: (expression) => isVector(expression),
    isNumber: (value) => isNumber(value),
    otherWrites,
    isPristineGlobal,
    calls,
  });
  const { isWorthItsMemory, namesElement, findsElement, hasElement, isGapless, roomOf } = elements;

  const isVector = (expression: ts.Expression): boolean => {
    const group = groupOf(expression);
    return group !== undefined && !holdsOther(group);
  };
  /** (#9302) Everything that reaches the parameter or the result, and everyone who reads it, has a vector there. */
  const holdsVectors = (place: FunctionPlace): boolean =>
    places.arraysInto(place)?.every(isVector) === true && places.arraysOutOf(place).every(isVector);
  const isInPlace = (fn: ts.Node | undefined): boolean => {
    const place = fn && inPlaceCall(fn);
    return place !== undefined && (isVector(place.receiver) || program.visitsProvenArray(place.call));
  };
  const sources = { oracle, carries, otherWrites, isInitializedLocal, solved };
  const { isNumber, onlyHoldsNumbers } = provenNumbers({
    ...sources,
    readsNumber: (read) => readsNumber(read),
  });
  const { isNumber: isNumberOrMissing } = provenNumbers({ ...sources, readsNumber: (read) => readsArrayNumber(read) });
  const inheritsElements = solved(
    (files: readonly ts.SourceFile[]) =>
      !prototypesArePristine("Array", files, (key) => program.isHarmlessKey(key) || isNumberOrMissing(key)),
  );
  const mayInheritElements = (): boolean => inheritsElements(sourceFiles);
  const variables = { ...program, ranges };
  const bufferIn = moduleNumberBuffers(variables);
  const columnOf = projectedTables(variables);
  const buffers = sourceNumberBuffers({
    sourceFiles,
    oracle,
    ranges,
    solved,
    bufferIn,
    typedArrays: typedArrayFlow({
      sources: sourceFiles,
      calls,
      declarationOf: oracle.aliasedValueDeclarationOf.bind(oracle),
      isBuiltinConstructor: isPristineGlobal,
      // The memory of a module's variable has a fixed length, which its type alone (`proven-types.ts`) does not ask for.
      keepsInitializer: (variable) =>
        keepsInitializer(variable) && (isInitializedLocal(variable) || bufferIn(variable) !== undefined),
    }),
    isNumber,
    isNumberOrMissing,
    isReadAsNumber: (element) => isConsumedAsNumber(element),
    isDeadCode: program.isDeadCode,
    structMemory: program.structMemory,
    otherWrites,
    mayBeMissing,
    mayBeNaN,
    prototypesArePristine: () => !mayInheritElements(),
  });
  const holdsNumbers = (array: ts.Expression): boolean => isVector(array) || buffers.memoryOf(array) !== undefined;
  const isConsumedAsNumber = numberConsumers({
    oracle,
    solved,
    isNumber,
    isInitializedLocal,
    onlyHoldsNumbers,
    holdsNumbers,
    isBuffer: (array) => buffers.memoryOf(array) !== undefined,
    mayBeMissing,
    mayBeNaN,
    tellsMissingApart: buffers.tellsMissingApart,
    convertsArguments,
    mayNameProperty: buffers.mayNameProperty,
    calls,
    answeredTo: (value) => answeredTo(value),
    argumentOf: (value) => argumentOf(value),
    isDiscarded: (value) => isDiscarded(value),
  });
  const holdsOther = solved((group: VectorGroup): boolean => {
    const owner = owners.get(group)!;
    // The inference takes every callback that could be put in place for code of the function around it. The use in one
    // that is not is a capture.
    const isOwnCode = (node: ts.Node): boolean => {
      const fn = enclosingFunction(node);
      return groupOf(node as ts.Expression) === group && (fn === owner || isInPlace(fn));
    };
    const failsIn = (node: ts.Node): boolean =>
      (ts.isExpression(node) &&
        inferenceOf(owner).resultForExpression(node) === group &&
        !(isOwnCode(node) && (isDeclaredName(node) ? isInitializedLocal(node.parent) : isProvenUse(node)))) ||
      forEachChild(node, failsIn) === true;
    return mayInheritElements() || !parametersOf(group).every(holdsVectors) || failsIn(bodyOf(group));
  });

  const { isProvenCall, argumentOf, isNumberCall, isNumberParameter, answeredTo, isDiscarded } = vectorMethodCalls({
    oracle,
    groupOf,
    isShared: (group) => sharedWith(group).length > 0,
    passesArray: (call) => call.arguments.some((argument) => provenUses.goesToFunction(argument)),
    holdsNumbers: isVector,
    isGapless,
    isNumber,
    isConsumedAsNumber: (call) => isConsumedAsNumber(call),
  });

  /** What `use`, a name of the vector or what allocates it, does with it. */
  const isProvenUse = (use: ts.Expression): boolean => {
    if (ts.isArrayLiteralExpression(use)) return use.elements.every(isNumber) && goesOn(use);
    const made = vectorMethodCall(use);
    if (isAllocation(use)) {
      if (!isNumber(use.arguments![0]!) || !isWorthItsMemory(use)) return false;
    } else if (made) {
      if (!isVector(made.receiver)) return false;
    } else if (ts.isCallExpression(use) && !holdsVectors(places.calleeOf(use)!)) return false;
    const member = use.parent;
    // `a?.[0]`, and `a.push?.(1)`: from-ast lowers a chain over dynamic values.
    if (ts.isOptionalChain(member) || ts.isOptionalChain(member.parent)) return false;
    if (ts.isElementAccessExpression(member) && member.expression === use) return isProvenElement(member);
    const element = elementNameOf(use);
    if (element) return isGapless(use) && otherWrites(element)?.length === 0;
    if (!ts.isPropertyAccessExpression(member) || member.expression !== use)
      return goesOn(use) || (ts.isCallExpression(use) && isDiscarded(use));
    if (member.name.text === "length") return !isStoreTarget(member) && !isDeleteOperand(member);
    return isProvenCall(member.parent, use);
  };
  /** The value goes to one name, which only ever holds this value (a slot has no vector type before emission). */
  const initializesName = (value: ts.Expression): boolean => {
    const user = outermostParenthesized(value).parent;
    return ts.isVariableDeclaration(user) && isInitializedLocal(user) && otherWrites(user.name)?.length === 0;
  };
  const goesOn = (value: ts.Expression): boolean => {
    const place = places.placeOf(value);
    return place ? holdsVectors(place) : initializesName(value);
  };
  const isProvenElement = (element: ts.ElementAccessExpression): boolean => {
    // `[a[0] = 5] = v`: the `=` gives the target a default, and the pattern stores what it reads.
    if (isAssignedByPatternOrForOfHead(element) || !isNumber(element.argumentExpression)) return false;
    const user = element.parent;
    if (ts.isBinaryExpression(user) && user.left === element && isAssignmentOperatorKind(user.operatorToken.kind))
      return (
        namesElement(element) &&
        (user.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
          isNumberCompoundAssignOperator(user.operatorToken.kind)) &&
        isNumber(user.right)
      );
    if (isUpdate(user)) return namesElement(element);
    return isConsumedAsNumber(element) || (isCopied(element) && findsElement(element));
  };

  /** The value goes on as it is, to a place that holds any number. */
  const isCopied = (value: ts.Expression): boolean => {
    const user = outermostParenthesized(value).parent;
    // As the key of a store `undefined` would name a property, NaN another one: the element has to be there.
    if (ts.isElementAccessExpression(user)) return isVector(user.expression);
    if (ts.isConditionalExpression(user)) return isNumber(user) && isCopied(user);
    if (ts.isVariableDeclaration(user)) return isInitializedLocal(user) && onlyHoldsNumbers(user);
    return ts.isReturnStatement(user) || answeredTo(value) === "number" || argumentOf(value) !== undefined;
  };
  const isVectorCall = (node: ts.Node): boolean => {
    const called = vectorMethodCall(node);
    return called !== undefined && isVector(called.receiver);
  };
  const completesNormally = normalCompletion({ oracle, isVector, isNumber, solved });
  /** `node` reads a number out of an array `isArray` accepts: `answers` says it of the call of a method. */
  const reads =
    (isArray: (receiver: ts.Expression) => boolean, answers: (call: ts.CallExpression) => boolean) =>
    (expression: ts.Expression): boolean => {
      const node = skipOuterExpressions(expression);
      if (ts.isCallExpression(node)) {
        const called = vectorMethodCall(node);
        return called !== undefined && isArray(called.receiver) && answers(node);
      }
      if (ts.isIdentifier(node)) {
        const iterated = iteratedAs(node, oracle);
        // A typed array has no group: its loop is the realm's, whose values are dynamic.
        if (iterated) return groupOf(iterated) !== undefined && isArray(iterated);
        const owner = parameterOwner(oracle, node);
        const place = owner && inPlaceCall(owner);
        return place !== undefined && isArray(place.receiver);
      }
      return isMemberRead(node) && (columnOf(node) !== undefined || isArray(node.expression));
    };
  const readsArrayNumber = reads(holdsNumbers, (call) => isNumberCall(call));
  const readsNumber = (expression: ts.Expression): boolean => {
    const node = skipOuterExpressions(expression);
    if (columnOf(node)) return true;
    if (!readsArrayNumber(expression)) return false;
    return !ts.isElementAccessExpression(node) || isVector(node.expression) || !buffers.answersUndefined(node);
  };
  const mayAnswerNumber = (call: ts.CallExpression): boolean =>
    ["number", "element"].includes(vectorMethodCall(call)!.method.result);
  const readsBoolean = (node: ts.Expression): boolean =>
    isVectorCall(node) && vectorMethodCall(node)!.method.result === "boolean";
  const isTypedArray = (expression: ts.Expression): boolean => {
    const memory = buffers.memoryOf(expression);
    return memory !== undefined && !memory.buffer && !memory.struct;
  };
  return {
    isVector,
    holdsVectors,
    holdsNumbers,
    isDynamic: (expression) => {
      if (isVector(expression) || readsNumber(expression) || readsBoolean(expression) || isTypedArray(expression))
        return false;
      return ts.isElementAccessExpression(expression) && buffers.memoryOf(expression.expression) ? true : undefined;
    },
    buffers,
    columnOf,
    ...projectedScans(variables, isNumber, () => !mayInheritElements()),
    equatesMissing: (operation) =>
      isEqualityOperator(operation.operatorToken.kind) &&
      [operation.left, operation.right].every((side) => isNumber(side) && mayBeMissing(side)) &&
      !buffers.tellsMissingApart(operation),
    readsNumber,
    mayReadNumber: reads(
      (receiver) => groupOf(receiver) !== undefined || buffers.mayBeMemory(receiver),
      mayAnswerNumber,
    ),
    isInPlace,
    convertsArguments,
    mayInheritElements,
    isNumber,
    onlyHoldsNumbers: (local) => isInitializedLocal(local) && onlyHoldsNumbers(local),
    hasElement: (access) => (isVector(access.expression) ? hasElement(access) : buffers.hasElement(access)),
    roomOf: (literal) => (isVector(literal) ? roomOf(literal, completesNormally) : undefined),
  };
}

/** The name a declaration binds: it does not use the value. */
function isDeclaredName(node: ts.Expression): node is ts.Expression & { readonly parent: ts.VariableDeclaration } {
  return ts.isVariableDeclaration(node.parent) && node.parent.name === node;
}

/** The type of a parameter or result that holds a typed array or (#9302) a number vector. */
export const arrayTypes =
  ({ buffers, holdsVectors }: SourceNumberVectors) =>
  (place: FunctionPlace): IrType | undefined => {
    if (holdsVectors(place)) return irVec(irVal({ kind: "f64" }), true);
    const memory = buffers.memoryOf(place);
    return memory && typedArrayType(memory);
  };
