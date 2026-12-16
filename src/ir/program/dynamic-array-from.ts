// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8083) Array's constructor-generic statics, beside the Array constructor (`dynamic-array-constructors.ts`):
 * Array.from (§23.1.2.1) and Array.of (§23.1.2.3). The `this` C makes their result: %Array% itself and any value that
 * is no constructor make an Array (ArrayCreate), any other constructor is constructed (`constructOr`). Each element is
 * CreateDataPropertyOrThrow (the realm's define throws its TypeError), then `length` is Set.
 */
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { indexKey, lengthOfArrayLike, setLength } from "./dynamic-array-like.js";
import { ARRAY_ID } from "./dynamic-array-species.js";
import { builtinMethodChain, identityTest } from "./dynamic-builtin-methods.js";
import { iteratorMethodOf, type ValueLoop } from "./dynamic-for-of.js";
import { constructOr } from "./dynamic-function-operations.js";
import { forEachArgument, indexLoop, readSlot, successor, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount, callbackCall, namedKey, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { article, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried, numberConst } from "./dynamic-value-types.js";

const FROM = "Array.from";
const LENGTH = "length";

/**
 * The result of a call of Array.from or Array.of on `this` C: Construct(C, `args`) where C is a constructor other than
 * %Array%, else ArrayCreate(`length`). A constructed Proxy is the run-time abort: the realm's define of an element
 * does not call its `defineProperty` trap.
 */
function created(b: ObjectStaticBuilders, call: BuiltinCall, args: readonly IrValueId[], length: IrValueId): Arm {
  const { instr, receiver } = call;
  const array: Arm = (r) => [realmCall("js.object.create-array", [length], r)];
  const result = builtinMethodChain(
    b,
    [() => identityTest(b, instr, ARRAY_ID, receiver, array)],
    constructOr(b.functionOperations, instr, receiver, args, array),
    CARRIER,
  );
  if (b.memberAccess.proxies === undefined) return result;
  return (r) => {
    const object = b.fresh();
    const proxy: Arm = (s) => b.abort(instr, "Array.from or Array.of constructing a Proxy", s);
    return [
      ...result(object),
      ...b.answeringProxies.splitKinds(
        instr,
        object,
        (kind) => kind === "proxy",
        proxy,
        () => (s) => [carried(object, s)],
        r,
        CARRIER,
      ),
    ];
  };
}

/** `array`'s element `index` defined as `value`, under the key `key` (ToString(`index`)). */
const defineAt = (array: IrValueId, key: IrValueId, value: IrValueId, descriptor: IrValueId): IrInstr =>
  realmCall("js.object.define-data", [array, key, value, descriptor]);

/** The value Array.from defines for the value `value` at `index`: `mapfn`'s answer, else `value` itself. */
type Mapping = (value: IrValueId, index: IrValueId, result: IrValueId) => IrInstr[];

/** `value`, mapped, defined at `index` on `array`. */
function defineMapped(
  b: ObjectStaticBuilders,
  map: Mapping,
  array: IrValueId,
  descriptor: IrValueId,
  index: IrValueId,
  value: IrValueId,
): IrInstr[] {
  const [key, mapped] = [b.fresh(), b.fresh()];
  return [...indexKey(b, index, key), ...map(value, index, mapped), defineAt(array, key, mapped, descriptor)];
}

/**
 * §23.1.2.1 step 5 over an iterator (`values`, which closes it where a step throws): the result constructed without
 * arguments, then an element per value at the count of those before it; `length` is Set to the count.
 */
const fromIterated =
  (b: ObjectStaticBuilders, call: BuiltinCall, map: Mapping) =>
  (values: ValueLoop): Arm =>
  (r) => {
    const [zero, array, descriptor, count] = Array.from({ length: 4 }, b.fresh);
    const slot = b.slot(`${FROM} count`, { kind: "f64" });
    const lengthKey = namedKey(b, LENGTH);
    return [
      numberConst(0, zero),
      ...created(b, call, [], zero)(array),
      numberConst(FULL_DATA_DESCRIPTOR, descriptor),
      writeSlot(slot, zero),
      ...values((value) => {
        const [index, next] = [b.fresh(), b.fresh()];
        return [
          readSlot(slot, index),
          ...defineMapped(b, map, array, descriptor, index, value),
          ...successor(b, index, next),
          writeSlot(slot, next),
        ];
      }),
      readSlot(slot, count),
      ...lengthKey.instrs,
      ...setLength(b, call.instr, FROM, array, lengthKey.key, count),
      carried(array, r),
    ];
  };

/** §23.1.2.1 steps 7-13: LengthOfArrayLike once, the result constructed with it, an element per index, `length` Set. */
const fromArrayLike =
  (b: ObjectStaticBuilders, call: BuiltinCall, items: IrValueId, map: Mapping): Arm =>
  (r) => {
    const [length, boxed, zero, array, descriptor] = Array.from({ length: 5 }, b.fresh);
    const read = lengthOfArrayLike(b, call.instr, items, length);
    return [
      ...read.instrs,
      b.intrinsic(call.instr, "js.number.box", [length], boxed),
      ...created(b, call, [boxed], length)(array),
      numberConst(FULL_DATA_DESCRIPTOR, descriptor),
      numberConst(0, zero),
      ...indexLoop(b, `${FROM} index`, zero, length, (index) => {
        const [key, value] = [b.fresh(), b.fresh()];
        return [
          ...indexKey(b, index, key),
          realmCall("js.object.get", [items, key, items], value),
          ...defineMapped(b, map, array, descriptor, index, value),
        ];
      }),
      ...setLength(b, call.instr, FROM, array, read.key, length),
      carried(array, r),
    ];
  };

/**
 * §23.1.2.1 steps 4-5 by the kind of `items`: an object (a function too) by its `@@iterator` (`iteratorMethodOf`);
 * `undefined` and `null` are GetMethod's TypeError; a String's code points and a primitive's wrapper are the run-time
 * abort.
 */
function fromItems(b: ObjectStaticBuilders, call: BuiltinCall, items: IrValueId | undefined, map: Mapping): Arm {
  const { instr } = call;
  if (items === undefined) return (r) => typeErrorAnswer(b, instr, "undefined is not iterable", r);
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind === "undefined" || kind === "null") return typeErrorAnswer(b, instr, `${kind} is not iterable`, r);
    if (!isOrdinaryObject(kind) && kind !== "function") return b.abort(instr, `${FROM} over ${article(kind)}`, r);
    const iterated = fromIterated(b, call, map);
    return iteratorMethodOf(b, instr, items, kind, FROM, iterated, fromArrayLike(b, call, items, map))(r);
  };
  return (r) => b.kindChain(instr, items, r, arm, b.kinds.kindsOf(items), CARRIER);
}

/**
 * Array.from(items, mapfn, thisArg) (§23.1.2.1): a `mapfn` that is neither `undefined` nor callable is the TypeError
 * before `items` is read; a callable one is called with `thisArg`, each value and its index ({@link fromItems}).
 */
export function arrayFrom(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    args: [items, mapfn, thisArg],
  } = call;
  if (mapfn === undefined) return fromItems(b, call, items, (value, _, mapped) => [carried(value, mapped)])(result);
  const [absent, valid, receiver] = [b.fresh(), b.fresh(), b.fresh()];
  const callable = b.holds(instr, mapfn, ["function"]);
  const map: Mapping = (value, index, mapped) => {
    const boxed = b.fresh();
    const invoke: Arm = (r) => [
      b.intrinsic(instr, "js.number.box", [index], boxed),
      ...callbackCall(b, instr, FROM, mapfn, receiver, [value, boxed], r),
    ];
    return [b.branch(callable.cond, invoke, (r) => [carried(value, r)], mapped, CARRIER)];
  };
  return [
    ...b.anyKind(instr, ["undefined"], mapfn, absent),
    ...callable.instrs,
    { kind: "binary", op: "i32.or", lhs: absent, rhs: callable.cond, result: valid, resultType: BOOLEAN },
    thisArg === undefined ? b.intrinsic(instr, "js.value.undefined", [], receiver) : carried(thisArg, receiver),
    b.branch(
      valid,
      fromItems(b, call, items, map),
      (r) => typeErrorAnswer(b, instr, `${FROM}: the mapper is not a function`, r),
      result,
      CARRIER,
    ),
  ];
}

/**
 * Array.of(...items) (§23.1.2.3): the result of the argument count, each argument defined at its index, then
 * `length` Set to the count. A call through the realm's built-in caller reads its arguments from the caller's vector.
 */
export function arrayOf(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, args, argumentVector } = call;
  const [count, boxed, array, descriptor, zero] = Array.from({ length: 5 }, b.fresh);
  const lengthKey = namedKey(b, LENGTH);
  const define = (value: IrValueId, index: IrValueId): IrInstr[] => {
    const key = b.fresh();
    return [...indexKey(b, index, key), defineAt(array, key, value, descriptor)];
  };
  const defineArguments = (): IrInstr[] => {
    if (argumentVector !== undefined) return forEachArgument(b, "Array.of index", argumentVector, zero, count, define);
    return args.flatMap((value, position) => {
      const index = b.fresh();
      return [numberConst(position, index), ...define(value, index)];
    });
  };
  return [
    argumentVector === undefined ? numberConst(args.length, count) : argumentCount(argumentVector, count),
    b.intrinsic(instr, "js.number.box", [count], boxed),
    ...created(b, call, [boxed], count)(array),
    numberConst(FULL_DATA_DESCRIPTOR, descriptor),
    numberConst(0, zero),
    ...defineArguments(),
    ...lengthKey.instrs,
    ...setLength(b, instr, "Array.of", array, lengthKey.key, count),
    carried(array, result),
  ];
}
