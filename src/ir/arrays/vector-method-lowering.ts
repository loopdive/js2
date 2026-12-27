// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8537) The IR of the array methods of a number vector (`vector-methods.ts`). The searches by value keep the lowering
 * every vector has (`array-methods/vec-search-join.ts`).
 *
 * The proof of the vector (`dynamic/source-number-vectors.ts`) says what these rely on: every element was stored, and
 * no callback changes the array.
 */
import { ts } from "../../ts-api.js";
import { emitRelativeIndex } from "../array-methods/relative-index.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import type { SourceNumberVectors } from "../dynamic/source-number-vectors.js";
import { inPlaceCall } from "../functions/in-place-callback.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import {
  type InPlaceContext,
  type InPlaceHost,
  lowerInPlaceCallback,
  lowerProvenNumber,
} from "../lowering/in-place-callback-lowering.js";
import { IN_BOUNDS, type IrLabelId, irDynamic, irVal, irVec, type IrType, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { REALM_TYPE_ERROR } from "../program/dynamic-realm-calls.js";
import { emitThrowTypeErrorIf } from "../realm/throw-type-error.js";
import { IR_NUMBER_TO_STRING_FN } from "../string-runtime.js";
import { type IrVectorOperation, irVecElemSetSymbol, irVecOperationSymbol } from "../vector-runtime.js";
import { canonicalCountedPushPlanForCall, emitPushInRoom } from "./array-element-lowering.js";
import { declarePlace, I32, i32, placeLoop, when } from "./place-loops.js";
import { emitMergeSort } from "./vector-merge-sort.js";
import type { VectorMethodName } from "./vector-methods.js";

/** The resolver's number vectors, on the lane that has them. */
export interface VectorMethodResolver {
  readonly numberVectors?: Pick<SourceNumberVectors, "isVector" | "readsNumber" | "isInPlace" | "roomOf">;
}

interface VectorMethodContext<C> extends InPlaceContext<C> {
  readonly checker?: ts.TypeChecker;
  readonly resolver?: VectorMethodResolver;
}

/** One call while it is lowered. */
interface VectorCall {
  readonly b: IrFunctionBuilder;
  readonly vector: IrValueId;
  readonly args: readonly ts.Expression[];
  /** The f64 of an argument. */
  readonly number: (argument: ts.Expression) => IrValueId;
  /** What the method makes of the answer of its callback to `values`. */
  readonly answer: (...values: readonly IrValueId[]) => IrValueId;
  /** The user of what the call answers takes a number: NaN stands for a missing element there. */
  readonly answersNumber: boolean;
  /** (#8666) The call is the push of a loop its literal has room for (`canonicalCountedPushPlanForLiteral`). */
  readonly fitsRoom: () => boolean;
}

type Lowering = (call: VectorCall) => IrValueId;

const F64: IrType = irVal({ kind: "f64" });
const NUMBERS: IrType = irVec(F64, true);

/** `call` of a method of the number vector `vector`, or `undefined` for one a sibling lowers. */
export function lowerVectorMethod<C extends VectorMethodContext<C>>(
  call: ts.CallExpression,
  vector: IrValueId,
  cx: C,
  host: InPlaceHost<C>,
): IrValueId | undefined {
  const { builder, checker, resolver } = cx;
  const { expression: callee, arguments: args } = call;
  if (!ts.isPropertyAccessExpression(callee) || !resolver?.numberVectors?.isVector(callee.expression)) return undefined;
  return LOWERINGS.get(callee.name.text)?.({
    b: builder,
    vector,
    args,
    number: (argument) => lowerProvenNumber(argument, cx, host),
    answer: (...values) => lowerInPlaceCallback(inPlaceCall(args[0]!)!, values, cx, host)!,
    answersNumber: resolver.numberVectors.readsNumber(call),
    fitsRoom: () => canonicalCountedPushPlanForCall(call, checker) !== null,
  });
}

/** (#8666) A store while there is room, and only else the helper that grows the vector. */
const lowerPush: Lowering = ({ b, vector, args, number, fitsRoom }) => {
  const value = number(args[0]!);
  if (fitsRoom()) {
    emitPushInRoom(b, vector, b.emitVecLenI32(vector), value);
  } else {
    const isFull = b.emitUnary("i32.eqz", callVectorHelper("append", [vector, value], I32, b)!, I32);
    when(b, isFull, () =>
      b.emitCall(irIntrinsicFuncRef(irVecElemSetSymbol(F64)), [vector, b.emitVecLenI32(vector), value], null),
    );
  }
  return b.emitVecLen(vector);
};

const lowerPop: Lowering = (call) => {
  const { b, vector } = call;
  const length = b.emitVecLenI32(vector);
  return elementUnless(b.emitUnary("i32.eqz", length, I32), call, () => {
    const last = b.emitBinary("i32.sub", length, i32(b, 1), I32);
    const element = b.emitVecGet(vector, last, F64, IN_BOUNDS);
    b.emitVecSetLength(vector, last);
    return element;
  });
};

const lowerSlice: Lowering = (call) => slice(call, ...bounds(call, call.args));

const lowerFill: Lowering = (call) => {
  const value = call.number(call.args[0]!);
  callVectorHelper("fill", [call.vector, value, ...bounds(call, call.args.slice(1))], null, call.b);
  return call.vector;
};

const lowerReverse: Lowering = ({ b, vector }) => {
  callVectorHelper("reverse", [vector], null, b);
  return vector;
};

const lowerForEach: Lowering = (call) => {
  visit(call, (element, index) => call.answer(element, index));
  return call.b.emitDynUndefined(JS_TAG_IDS.Undefined);
};

/** A copy of the vector, each element of which the callback's answer replaces. */
const lowerMap: Lowering = (call) => {
  const { b } = call;
  const mapped = copy(call);
  visit(call, (element, index, place) => b.emitVecSet(mapped, place, call.answer(element, index), IN_BOUNDS));
  return mapped;
};

/** A copy of the vector, in which the elements the callback chooses move to the front. */
const lowerFilter: Lowering = (call) => {
  const { b } = call;
  const chosen = copy(call);
  const count = declarePlace(b, "__chosen", i32(b, 0));
  visit(call, (element, index) =>
    when(b, call.answer(element, index), () => {
      const place = b.emitSlotRead(count);
      b.emitVecSet(chosen, place, element, IN_BOUNDS);
      b.emitSlotWrite(count, b.emitBinary("i32.add", place, i32(b, 1), I32));
    }),
  );
  b.emitVecSetLength(chosen, b.emitSlotRead(count));
  return chosen;
};

const lowerFind: Lowering = (call) => {
  const { place, atEnd } = search(call, (truth) => truth);
  return elementUnless(atEnd, call, () => call.b.emitVecGet(call.vector, place, F64, IN_BOUNDS));
};

const lowerSome: Lowering = (call) => call.b.emitUnary("i32.eqz", search(call, (truth) => truth).atEnd, irBool());

const lowerEvery: Lowering = (call) => search(call, (truth) => call.b.emitUnary("i32.eqz", truth, I32)).atEnd;

const lowerReduce: Lowering = (call) => {
  const { b, vector, args } = call;
  const result = b.declareSlot("__reduced", { kind: "f64" });
  const first = args[1] && call.number(args[1]);
  if (first === undefined) {
    throwIfNothingToReduce(b, b.emitUnary("i32.eqz", b.emitVecLenI32(vector), I32));
  }
  b.emitSlotWrite(result, first ?? b.emitVecGet(vector, i32(b, 0), F64, IN_BOUNDS));
  visit(
    call,
    (element, index) => b.emitSlotWrite(result, call.answer(b.emitSlotRead(result), element, index)),
    first === undefined ? 1 : 0,
  );
  return b.emitSlotRead(result);
};

/** For a `reduce` that has no value to start with. */
export const throwIfNothingToReduce = (b: IrFunctionBuilder, isEmpty: IrValueId): void =>
  emitThrowTypeErrorIf(b, isEmpty, "Reduce of empty array with no initial value", REALM_TYPE_ERROR);

/** A sort without a comparison function orders the elements as text. */
const lowerSort: Lowering = (call) => {
  const { b, vector, args } = call;
  const text = (element: IrValueId): IrValueId =>
    b.emitCall(irIntrinsicFuncRef(IR_NUMBER_TO_STRING_FN), [element], { kind: "string" })!;
  emitMergeSort(
    b,
    vector,
    () => copy(call),
    (left, right) => {
      if (args.length > 0)
        return b.emitBinary("f64.gt", call.answer(left, right), b.emitConst({ kind: "f64", value: 0 }, F64), I32);
      const order = b.emitIntrinsic("js.value.string_compare", [text(left), text(right)])!;
      return b.emitBinary("i32.gt_s", order, i32(b, 0), I32);
    },
  );
  return vector;
};

/** The methods a sibling lowers on every vector. */
type SharedMethod = "indexOf" | "lastIndexOf" | "includes";

const LOWERINGS: ReadonlyMap<string, Lowering> = new Map(
  Object.entries({
    push: lowerPush,
    pop: lowerPop,
    slice: lowerSlice,
    fill: lowerFill,
    reverse: lowerReverse,
    forEach: lowerForEach,
    map: lowerMap,
    filter: lowerFilter,
    find: lowerFind,
    some: lowerSome,
    every: lowerEvery,
    reduce: lowerReduce,
    sort: lowerSort,
  } satisfies Record<Exclude<VectorMethodName, SharedMethod>, Lowering>),
);

/**
 * Runs `body` on each element from `start` on, with its index as a number and as its place. The loop's label and the
 * slot of its place are for a `body` that leaves it.
 */
function visit(
  { b, vector }: VectorCall,
  body: (element: IrValueId, index: IrValueId, place: IrValueId, loop: IrLabelId) => void,
  start = 0,
): { readonly slot: number; readonly length: IrValueId } {
  const length = b.emitVecLenI32(vector);
  const slot = placeLoop(b, i32(b, start), length, (place, loop) =>
    body(b.emitVecGet(vector, place, F64, IN_BOUNDS), b.emitUnary("f64.convert_i32_s", place, F64), place, loop),
  );
  return { slot, length };
}

/** The place of the first element whose answer `stops` the search, or the end of the vector. */
function search(
  call: VectorCall,
  stops: (truth: IrValueId) => IrValueId,
): { readonly place: IrValueId; readonly atEnd: IrValueId } {
  const { b } = call;
  const { slot, length } = visit(call, (element, index, _place, loop) =>
    when(b, stops(call.answer(element, index)), () => b.emitBrLabel(loop, "break")),
  );
  const place = b.emitSlotRead(slot);
  return { place, atEnd: b.emitBinary("i32.eq", place, length, irBool()) };
}

/** The element `present` gives unless it is `missing`: a number, or a dynamic value where `undefined` differs from NaN. */
function elementUnless(missing: IrValueId, { b, answersNumber }: VectorCall, present: () => IrValueId): IrValueId {
  if (answersNumber)
    return b.emitIfElseValue(missing, () => b.emitConst({ kind: "f64", value: NaN }, F64), present, F64);
  const undefinedValue = (): IrValueId => b.emitDynUndefined(JS_TAG_IDS.Undefined);
  return b.emitIfElseValue(missing, undefinedValue, () => b.emitBox(present(), irDynamic()), irDynamic());
}

/** The places in `[0, length]` that a method's `start` and `end` name. */
function bounds(
  { b, vector, number }: VectorCall,
  args: readonly ts.Expression[],
): readonly [start: IrValueId, end: IrValueId] {
  // The arguments are evaluated before the method reads the length: one may change the array.
  const [start, end] = args.map(number);
  const length = b.emitVecLenI32(vector);
  const placeOf = (index: IrValueId): IrValueId => {
    const place = emitRelativeIndex(b, index, length);
    return b.emitSelect(b.emitBinary("i32.lt_s", place, length, I32), place, length, I32);
  };
  return [start === undefined ? i32(b, 0) : placeOf(start), end === undefined ? length : placeOf(end)];
}

function slice({ b, vector }: VectorCall, start: IrValueId, end: IrValueId): IrValueId {
  return callVectorHelper("slice", [vector, start, end], NUMBERS, b)!;
}

function copy(call: VectorCall): IrValueId {
  return slice(call, i32(call.b, 0), call.b.emitVecLenI32(call.vector));
}

/** Calls the helper for `operation` on vectors of f64. */
export function callVectorHelper(
  operation: IrVectorOperation,
  operands: readonly IrValueId[],
  result: IrType | null,
  b: IrFunctionBuilder,
): IrValueId | null {
  return b.emitCall(irIntrinsicFuncRef(irVecOperationSymbol(operation, F64)), [...operands], result);
}
