// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8098) %TypedArray%'s statics, beside Array's (`dynamic-array-from.ts`), whose mapper and source steps they share:
 * %TypedArray%.from (§23.2.2.1) and %TypedArray%.of (§23.2.2.2). Their `this` C makes the result (TypedArrayCreate,
 * `dynamic-typed-array-species.ts`), whose elements are written by Set, the ToNumber of each value first.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall, InPlaceCall } from "./builtin-method-algorithms.js";
import { getIndex, lengthOfArrayLike } from "./dynamic-array-like.js";
import { iterableOrArrayLike, mapperOf, sharedFrom, sharedFromBody, type Mapping } from "./dynamic-array-from.js";
import type { ValueLoop } from "./dynamic-for-of.js";
import { whereConstructor } from "./dynamic-function-operations.js";
import { callArguments, indexLoop } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { typeErrorAnswer } from "./dynamic-realm-calls.js";
import { listOf } from "./dynamic-typed-array.js";
import { setTypedArrayElement } from "./dynamic-typed-array-elements.js";
import { typedArrayCreate } from "./dynamic-typed-array-species.js";
import type { Arm } from "./dynamic-value-chains.js";
import { carried, numberConst } from "./dynamic-value-types.js";
import { TYPED_ARRAY_FROM_HELPER } from "./to-primitive-variants.js";

const FROM = "%TypedArray%.from";
const OF = "%TypedArray%.of";

/** `then` where the `this` of `call` is a constructor, else IsConstructor's TypeError (step 2), before any read. */
function constructorThis(b: ObjectStaticBuilders, call: InPlaceCall, method: string, then: Arm): Arm {
  const notConstructor: Arm = (r) => typeErrorAnswer(b, call.instr, `${method}: \`this\` is not a constructor`, r);
  return whereConstructor(b.functionOperations, call.instr, call.receiver, then, notConstructor);
}

/**
 * LengthOfArrayLike(`items`), TypedArrayCreate(C, «len»), then for each index below it Get(`items`, its key), mapped
 * by `map`, and Set on the new TypedArray (§23.2.2.1 steps 6.c-f and 8-12; an iterated source is its list).
 */
const filled =
  (b: ObjectStaticBuilders, call: InPlaceCall, map: Mapping, items: IrValueId): Arm =>
  (r) => {
    const [length, target, zero] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      ...lengthOfArrayLike(b, call.instr, items, length).instrs,
      ...typedArrayCreate(b, call.instr, call.receiver, length)(target),
      numberConst(0, zero),
      ...indexLoop(b, `${FROM} index`, zero, length, (index) => {
        const [value, mapped] = [b.fresh(), b.fresh()];
        return [
          ...getIndex(b, items, index, value),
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
function from(b: ObjectStaticBuilders, call: InPlaceCall): Arm {
  const listed =
    (values: ValueLoop): Arm =>
    (r) =>
      listOf(b, values, r);
  const itself =
    (items: IrValueId): Arm =>
    (r) => [carried(items, r)];
  const source = iterableOrArrayLike(b, call.instr, call.args[0], FROM, listed, itself);
  const fromSource =
    (map: Mapping): Arm =>
    (r) => {
      const items = b.fresh();
      return [...source(items), ...filled(b, call, map, items)(r)];
    };
  return constructorThis(b, call, FROM, mapperOf(b, call, FROM, fromSource));
}
export const typedArrayFrom = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] =>
  sharedFrom(b, call, TYPED_ARRAY_FROM_HELPER, (at) => from(b, at))(result);
export const sharedTypedArrayFrom = sharedFromBody(from);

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
