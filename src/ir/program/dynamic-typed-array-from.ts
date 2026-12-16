// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8098) %TypedArray%'s statics, beside Array's (`dynamic-array-from.ts`), whose mapper and source steps they share:
 * %TypedArray%.from (§23.2.2.1) and %TypedArray%.of (§23.2.2.2). Their `this` C makes the result (TypedArrayCreate,
 * `dynamic-typed-array-species.ts`), whose elements are written by Set, the ToNumber of each value first.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { indexKey, lengthOfArrayLike } from "./dynamic-array-like.js";
import { iterableOrArrayLike, mapperOf, type Mapping } from "./dynamic-array-from.js";
import { callArguments, indexLoop } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { listOf } from "./dynamic-typed-array.js";
import { setTypedArrayElement } from "./dynamic-typed-array-elements.js";
import { typedArrayCreate } from "./dynamic-typed-array-species.js";
import type { Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";

const FROM = "%TypedArray%.from";
const OF = "%TypedArray%.of";

/**
 * `then` where the `this` of `call` is a function, else IsConstructor's TypeError (step 2). A function without
 * [[Construct]] is TypedArrayCreate's TypeError, once the source is read.
 */
function constructorThis(b: ObjectStaticBuilders, call: BuiltinCall, method: string, then: Arm): Arm {
  const { instr, receiver } = call;
  const notConstructor: Arm = (r) => typeErrorAnswer(b, instr, `${method}: \`this\` is not a constructor`, r);
  if (!b.kinds.kindsOf(receiver).includes("function")) return notConstructor;
  return (r) => {
    const isFunction = b.holds(instr, receiver, ["function"]);
    return [...isFunction.instrs, b.branch(isFunction.cond, then, notConstructor, r, CARRIER)];
  };
}

/**
 * TypedArrayCreate(C, «`length`»), then for each index below `length` Get(`items`, its key), mapped by `map`, and
 * Set on the new TypedArray (§23.2.2.1 steps 6.e-f and 10-12).
 */
const filled =
  (b: ObjectStaticBuilders, call: BuiltinCall, map: Mapping) =>
  (items: IrValueId, length: IrValueId): Arm =>
  (r) => {
    const [target, zero] = [b.fresh(), b.fresh()];
    return [
      ...typedArrayCreate(b, call.instr, call.receiver, length)(target),
      numberConst(0, zero),
      ...indexLoop(b, `${FROM} index`, zero, length, (index) => {
        const [key, value, mapped] = [b.fresh(), b.fresh(), b.fresh()];
        return [
          ...indexKey(b, index, key),
          realmCall("js.object.get", [items, key, items], value),
          ...map(value, index, mapped),
          ...setTypedArrayElement(b, call.instr, target, index, mapped),
        ];
      }),
      carried(target, r),
    ];
  };

/**
 * %TypedArray%.from(source, mapfn, thisArg) (§23.2.2.1): IsConstructor of `this`, the mapper (`mapperOf`), then an
 * iterated source listed whole before the result is created (IterableToList), any other read as an array-like.
 */
export function typedArrayFrom(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const fromSource = (map: Mapping) =>
    iterableOrArrayLike(
      b,
      call.instr,
      call.args[0],
      FROM,
      (items, lengthOf) => (r) => {
        const [length, list] = [b.fresh(), b.fresh()];
        return [...listOf(b, items, lengthOf, length, list), ...filled(b, call, map)(list, length)(r)];
      },
      (items) => (r) => {
        const length = b.fresh();
        return [...lengthOfArrayLike(b, call.instr, items, length).instrs, ...filled(b, call, map)(items, length)(r)];
      },
    );
  return constructorThis(b, call, FROM, mapperOf(b, call, FROM, fromSource))(result);
}

/** %TypedArray%.of(...items) (§23.2.2.2): IsConstructor of `this`, TypedArrayCreate of the count, each item Set. */
export function typedArrayOf(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const [count, target] = [b.fresh(), b.fresh()];
  const items = callArguments(b, `${OF} index`, call, count);
  const create: Arm = (r) => [
    items.count,
    ...typedArrayCreate(b, instr, receiver, count)(target),
    ...items.each((value, index) => setTypedArrayElement(b, instr, target, index, value)),
    carried(target, r),
  ];
  return constructorThis(b, call, OF, create)(result);
}
