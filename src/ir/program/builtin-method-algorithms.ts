// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 P1, #7352, #7557) The algorithms of the built-in methods a call answers by the callee's identity
 * (`dynamic-prototype-methods.ts` names them as rungs), each over a {@link BuiltinCall}: Object.prototype's
 * `hasOwnProperty`, `propertyIsEnumerable`, `isPrototypeOf` and (#8142) `toLocaleString`, `Array.isArray`, (#8402) the
 * Math members the realm calls natively (String.prototype's are `string-method-algorithms.ts`). Their
 * steps (ToPropertyKey, ToString) can call the program's code, which only the program can run (`stringOf`).
 */
import { REALM_BRAND, anyBrand, type RealmBrand } from "../../shared/contracts/realm-brands.js";
import { NUMERIC_MATH_METHODS, mathParameters, type NumericMathMethod } from "../../shared/contracts/math-methods.js";
import {
  isNumberStringFunctionName,
  type NumberStringFunctionName,
  type RealmStringFunctionName,
} from "../../shared/contracts/realm-string-functions.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { foldMathExtrema, mathExtremaPlan, type MathExtrema } from "../../shared/contracts/math-extrema.js";
import { builtinMethodChain, conversionMethodTests, receiverKinds } from "./dynamic-builtin-methods.js";
import { arrayLikeObject } from "./dynamic-array-like.js";
import { constantArgumentOf } from "./dynamic-member-access.js";
import { forEachArgument, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { forEachIterated } from "./dynamic-iterated-values.js";
import {
  TO_OBJECT,
  argumentCount,
  callbackCall,
  namedKey,
  hasBrand,
  operand,
  realmCall,
  typeErrorAnswer,
} from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, boxedBoolean, carried, i32Const, type Arm } from "./dynamic-value-chains.js";
import { int32 } from "./dynamic-number-steps.js";
import { numberConst } from "./dynamic-value-types.js";
import { IS_OBJECT, isOrdinaryObject, isUncoercible, type CarrierKind } from "./dynamic-value-kinds.js";
import { objectOperation } from "./dynamic-object-operations.js";
import { toPropertyKey, type ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { ordinaryHasInstance } from "./dynamic-function-operations.js";
import type { RadixArgument } from "./number-to-string-radix.js";
import { ownPropertyOfKind, type OwnPropertyQuery } from "./own-property-guards.js";
import { inheritsFrom } from "./prototype-chain.js";
import { withProxies } from "./proxy-dispatch.js";
import { proxyOwnsProperty } from "./proxy-key-lists.js";
import { REALM_STRING_FUNCTIONS } from "./realm-string-function-contracts.js";
import { argumentNumber, argumentString } from "./string-operands.js";

export type Call = Extract<IrInstr, { kind: "call" }>;

/**
 * A call that may be of a built-in: its callee, its `this` and its arguments (`args[i]`, absent where the call passes
 * none; `radix`: the first as Number.prototype.toString reads it). A method call's receiver is never `undefined` or
 * `null` (the [[Get]] that read the callee threw); a `detached` one, of a call through a value, may be any value.
 */
export interface BuiltinCall {
  readonly instr: Call;
  readonly callee: IrValueId;
  readonly receiver: IrValueId;
  readonly args: readonly IrValueId[];
  readonly radix?: RadixArgument;
  readonly argumentVector?: IrValueId;
  readonly detached: boolean;
}
/** A built-in's steps over a call of it, into the call's result. */
export type Algorithm = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];

/** (#8119) A built-in's call without a callee: a protocol step's (`dynamic-iterator-protocol.ts`), a shared body's. */
export type InPlaceCall = Pick<BuiltinCall, "receiver" | "args" | "detached"> & { readonly instr: IrInstr };

/** Convert only the parameters in order, after all argument effects; a missing one is `undefined`, whose ToNumber is NaN. */
export function mathFixed(
  b: ObjectStaticBuilders,
  { instr, args }: BuiltinCall,
  name: NumericMathMethod,
  result: IrValueId,
): IrInstr[] {
  const plan = NUMERIC_MATH_METHODS[name];
  const numbers = mathParameters<IrValueId | undefined>(plan, args, () => undefined).map((value) => {
    const id = b.fresh();
    const body: IrInstr[] = value === undefined ? [numberConst(NaN, id)] : b.toNumber(instr, value, id);
    return { id, body };
  });
  const answer = b.fresh();
  return [
    ...numbers.flatMap(({ body }) => body),
    b.intrinsic(
      instr,
      plan.intrinsic,
      numbers.map(({ id }) => id),
      answer,
    ),
    b.intrinsic(instr, "js.number.box", [answer], result),
  ];
}

/** (#8402) `Math.random`: the realm's generator, after all argument effects; no parameter converts. */
export function mathRandom(b: ObjectStaticBuilders, { instr }: BuiltinCall, result: IrValueId): IrInstr[] {
  const answer = b.fresh();
  return [realmCall("js.object.math-random", [], answer), b.intrinsic(instr, "js.number.box", [answer], result)];
}

/** All arguments have been evaluated. Convert each in order, even after the result becomes NaN. */
export function mathExtrema(
  b: ObjectStaticBuilders,
  { instr, args, argumentVector }: BuiltinCall,
  name: MathExtrema,
  result: IrValueId,
): IrInstr[] {
  const { empty, intrinsic } = mathExtremaPlan(name);
  const box = (value: IrValueId) => b.intrinsic(instr, "js.number.box", [value], result);
  if (argumentVector === undefined) {
    const body: IrInstr[] = [];
    const emitted = (instrs: (id: IrValueId) => IrInstr[]) => {
      const id = b.fresh();
      body.push(...instrs(id));
      return id;
    };
    const answer = foldMathExtrema(
      args.map((value) => emitted((numeric) => b.toNumber(instr, value, numeric))),
      (left, right) => emitted((next) => [b.intrinsic(instr, intrinsic, [left, right], next)]),
      () => emitted((initial) => [numberConst(empty, initial)]),
    );
    return [...body, box(answer)];
  }
  const [initial, count, zero, answer] = Array.from({ length: 4 }, b.fresh);
  const accumulator = b.slot("mathExtremaResult", { kind: "f64" });
  return [
    argumentCount(argumentVector, count),
    numberConst(empty, initial),
    numberConst(0, zero),
    writeSlot(accumulator, initial),
    ...forEachArgument(b, "mathExtremaIndex", argumentVector, zero, count, (argument) => {
      const [value, previous, next] = Array.from({ length: 3 }, b.fresh);
      return [
        ...b.toNumber(instr, argument, value),
        readSlot(accumulator, previous),
        b.intrinsic(instr, intrinsic, [previous, value], next),
        writeSlot(accumulator, next),
      ];
    }),
    readSlot(accumulator, answer),
    box(answer),
  ];
}

/**
 * (#8359) §21.3.2.34 Math.sumPrecise: each value `items` yields must be a Number (no conversion: a TypeError, after
 * `forEachIterated` closes the iterator), and is added to the call's exact sum (`sum-precise-bodies.ts`), which
 * answers once the iteration ends. A missing `items` is `undefined`, which has no iterator.
 */
export function mathSumPrecise(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const items = operand(b, instr, args[0]);
  const [state, sum] = [b.fresh(), b.fresh()];
  const add = (value: IrValueId): IrInstr[] => {
    const number = b.holds(instr, value, ["number"]);
    const unboxed = b.fresh();
    const added: Arm = (r) => [
      b.intrinsic(instr, "js.number.unbox", [value], unboxed),
      realmCall("js.object.sum-precise-add", [state, unboxed]),
      carried(value, r),
    ];
    const invalid: Arm = (r) => typeErrorAnswer(b, instr, "Math.sumPrecise takes only Numbers", r);
    return [...number.instrs, b.branch(number.cond, added, invalid, b.fresh(), CARRIER)];
  };
  return [
    ...items.instrs,
    realmCall("js.object.sum-precise-new", [], state),
    ...forEachIterated(b, instr, items.value, "Math.sumPrecise", add),
    realmCall("js.object.sum-precise-result", [state], sum),
    b.intrinsic(instr, "js.number.box", [sum], result),
  ];
}

/** (#8572) A call of the global function `name` through its value: ToString of the first argument, then its contract. */
export const heldStringFunction =
  (name: RealmStringFunctionName) =>
  (b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] => {
    const string = b.fresh();
    const text = argumentString(b, instr, args[0], string);
    const answer = isNumberStringFunctionName(name)
      ? parsedNumber(b, instr, name, string, args[1], result)
      : [realmCall(REALM_STRING_FUNCTIONS[name], [string], result)];
    return [...text, ...answer];
  };

/** (#8928) `parseFloat` or `parseInt` of `string`, boxed; `parseInt` takes ToInt32 of `radix`, 0 without one. */
function parsedNumber(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  name: NumberStringFunctionName,
  string: IrValueId,
  radix: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const number = b.fresh();
  const boxed = b.intrinsic(instr, "js.number.box", [number], result);
  if (name === "parseFloat") return [realmCall(REALM_STRING_FUNCTIONS[name], [string], number), boxed];
  const [radixNumber, radixInt] = [b.fresh(), b.fresh()];
  const toRadix =
    radix === undefined
      ? [numberConst(0, radixInt)]
      : [...b.toNumber(instr, radix, radixNumber), ...int32(b, radixNumber, radixInt)];
  return [...toRadix, realmCall(REALM_STRING_FUNCTIONS[name], [string, radixInt], number), boxed];
}

/** An arm that answers `undefined`. */
export const undefinedAnswer =
  (b: ObjectStaticBuilders, instr: IrInstr): Arm =>
  (result) => [b.intrinsic(instr, "js.value.undefined", [], result)];

export const constant =
  (answer: boolean) =>
  (result: IrValueId): IrInstr[] => [booleanConst(answer, result)];

/**
 * HasOwnProperty of ToObject(`object`), requiring the enumerable attribute too where `enumerable`, answered per kind by
 * {@link ownPropertyOfKind}, a proxy's by {@link proxyOwnsProperty}.
 */
export function ownsProperty(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  { object: receiver, key, known, enumerable }: OwnPropertyQuery,
  detached = false,
): Arm {
  const ofObject =
    (object: IrValueId): Arm =>
    (r) => {
      const owned = ownPropertyOfKind(b, instr, b.program, { object, key, known, enumerable });
      const arm = (kind: CarrierKind, s: IrValueId): IrInstr[] =>
        isUncoercible(kind) ? typeErrorAnswer(b, instr, TO_OBJECT, s) : owned(kind, s);
      return b.kindChain(instr, object, r, arm, receiverKinds(b, object, detached), CARRIER);
    };
  return withProxies(
    b,
    instr,
    receiver,
    (proxies, proxy) => proxyOwnsProperty(b, instr, proxies, proxy, key, enumerable),
    ofObject,
    CARRIER,
  );
}

/** §20.1.3.2 / §20.1.3.4: ToPropertyKey(V) first, then {@link ownsProperty} of the this value. */
export function ownProperty(
  b: ObjectStaticBuilders,
  call: InPlaceCall,
  method: "hasOwnProperty" | "propertyIsEnumerable",
  result: IrValueId,
): IrInstr[] {
  const { instr } = call;
  const argument = call.args[0];
  const key = b.fresh();
  const known = constantArgumentOf(b.definitions, argument);
  const query = { object: call.receiver, key, known, enumerable: method === "propertyIsEnumerable" };
  const owns = ownsProperty(b, instr, query, call.detached);
  if (argument === undefined) {
    const text = b.fresh();
    return [b.text("undefined", text), carried(text, key), ...owns(result)];
  }
  const full: Arm = (r) => [...toPropertyKey(b, instr, argument, key, known), ...owns(r)];
  // Only a primitive string can pass the probe. Any other input still goes through ToPropertyKey before ToObject.
  if (query.enumerable || known !== undefined) return full(result);
  return unlessTableKnows(b, instr, call.receiver, argument, full)(result);
}

/** (#9695) An ordinary object or array can answer a hashed name before the general kind dispatch. */
const unlessTableKnows =
  (b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, key: IrValueId, otherwise: Arm): Arm =>
  (result) => {
    const [answer, unknown, asked] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      realmCall("js.object.try-array-has-own", [object, key], answer),
      i32Const(2, unknown),
      { kind: "binary", op: "i32.eq", lhs: answer, rhs: unknown, result: asked, resultType: BOOLEAN },
      b.branch(asked, otherwise, (r) => [b.intrinsic(instr, "js.boolean.box", [answer], r)], result, CARRIER),
    ];
  };

/**
 * §20.1.3.3: a V that is not an object answers false before ToObject(this value); else V's [[Prototype]] chain is
 * walked for `this` (`inheritsFrom`).
 */
export function prototypeOf(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const argument = call.args[0];
  if (argument === undefined) return boxedBoolean(b, instr, constant(false), result);
  const onObject: Arm = (r) =>
    b.answeringProxies.splitKinds(
      instr,
      receiver,
      isUncoercible,
      (s) => typeErrorAnswer(b, instr, TO_OBJECT, s),
      () => (s) => boxedBoolean(b, instr, inheritsFrom(b, instr, argument, receiver), s),
      r,
      CARRIER,
      receiverKinds(b, receiver, call.detached),
    );
  return b.answeringProxies.splitKinds(
    instr,
    argument,
    (kind) => IS_OBJECT[kind],
    onObject,
    () => (r) => boxedBoolean(b, instr, constant(false), r),
    result,
    CARRIER,
  );
}

/** (#8589) §20.2.3.6 Function.prototype[@@hasInstance](V): OrdinaryHasInstance(this, V), `false` for a non-callable `this`. */
export function functionHasInstance(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const value = operand(b, instr, call.args[0]);
  const test = ordinaryHasInstance(b.functionOperations, instr, value.value, receiver, constant(false));
  return [...value.instrs, ...boxedBoolean(b, instr, test, result)];
}

/**
 * (#8142) §20.1.3.5 Object.prototype.toLocaleString: Invoke(this, "toString"), whose GetV reads ToObject(this) with
 * `this` itself as the receiver and calls the method on `this`: a conversion method the realm holds in place, any other
 * through the dispatcher.
 */
export function objectToLocaleString(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, detached } = call;
  const [object, method] = [b.fresh(), b.fresh()];
  const key = namedKey(b, "toString");
  const kinds = receiverKinds(b, receiver, detached);
  const invoke = builtinMethodChain(
    b,
    conversionMethodTests(b, b.program, "toString", { instr, method, receiver, detached }),
    (r) => callbackCall(b, instr, "Object.prototype.toLocaleString", method, receiver, [], r),
    CARRIER,
  );
  return [
    ...arrayLikeObject(b, instr, receiver, kinds, "Object.prototype.toLocaleString receiver", undefined, object),
    ...key.instrs,
    objectOperation(b, "get", [object, key.key, receiver], method),
    ...invoke(result),
  ];
}

/**
 * (#10446) has-brand rejects non-object layouts before reading the flags. Only
 * omit it when none of the possible kinds can carry the requested slots.
 */
export const brandOfKinds = (
  b: ObjectStaticBuilders,
  value: IrValueId,
  kinds: readonly CarrierKind[],
  brands: RealmBrand,
): Arm => (kinds.some(isOrdinaryObject) ? (r) => hasBrand(b, value, brands, r) : constant(false));

/** Whether a non-proxy value has the realm's Array brand. */
export const arrayBrand = (b: ObjectStaticBuilders, value: IrValueId, kinds: readonly CarrierKind[]): Arm =>
  brandOfKinds(b, value, kinds, REALM_BRAND.array);

/**
 * The boxed Boolean of whether the call's first argument is an object with one of the realm's brands `brands`. (#8541)
 * A proxy has none: it lacks its target's internal slots.
 */
const argumentBranded =
  (brands: RealmBrand) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const argument = call.args[0];
    const test =
      argument === undefined ? constant(false) : brandOfKinds(b, argument, b.kinds.kindsOf(argument), brands);
    return boxedBoolean(b, call.instr, test, result);
  };

/** (#8353) §20.5.2.1 Error.isError: whether the call's first argument has an [[ErrorData]]. */
export const isError = argumentBranded(REALM_BRAND.error);

/** (#8360) JSON.isRawJSON: whether the call's first argument has an [[IsRawJSON]]. */
export const isRawJson = argumentBranded(REALM_BRAND.rawJson);

/** (#8168) §25.1.5.1 ArrayBuffer.isView: whether the call's first argument has a [[ViewedArrayBuffer]]. */
export const isView = argumentBranded(anyBrand(REALM_BRAND.dataView, REALM_BRAND.typedArray));
