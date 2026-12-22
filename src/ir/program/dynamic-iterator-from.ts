// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8371) GetIteratorFlattenable (§7.4.5), which `flatMap` (`dynamic-lazy-iterators.ts`) and Iterator.from share, in the
 * dynamic-value legalization; Iterator.from (§27.1.3.2.1) with %WrapForValidIteratorPrototype%'s `next` and `return`,
 * whose object is a realm iterator object holding the record « iterator, next » it wraps.
 */
import type { LazyIteratorMethod } from "../../runtime/contracts/iterator-objects.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { ITERATOR_PROTOTYPE_ID, LAZY_ITERATOR_OBJECTS, REALM_BRAND } from "./builtin-prototype-keys.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { iterationByMethod, iteratorMethodOf, type Iterated } from "./dynamic-for-of.js";
import { createIteratorObject, exhausted } from "./dynamic-iterator-objects.js";
import { protocolCall, selfIterator, type RecordRead } from "./dynamic-iterator-protocol.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentOf, getNamed, operand, realmCall, typeErrorAnswer, vectorOf } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, holdsFamily, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

/** The methods of the iterators of one family made over another. */
export type LazyIteratorMethods = Readonly<
  Record<LazyIteratorMethod, (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[]>
>;

/** The record `pair` « iterator, next » holds. */
export function recordIn(b: ObjectStaticBuilders, pair: IrValueId): RecordRead {
  const [iterator, next] = [argumentOf(b, pair, 0), argumentOf(b, pair, 1)];
  return { record: { iterator: iterator.value, next: next.value }, instrs: [...iterator.instrs, ...next.instrs] };
}

/** The record `read` answers, as a pair. */
const pairOf =
  (b: ObjectStaticBuilders, read: () => RecordRead): Arm =>
  (r) => {
    const { instrs, record } = read();
    return [...instrs, ...vectorOf(b, [record.iterator, record.next], r)];
  };

/** The pair of what GetIterator found of `value`: an array's or a TypedArray's default iterator is made here. */
const iteratedPair =
  (b: ObjectStaticBuilders, value: IrValueId): Iterated =>
  (_values, _family, read) =>
    pairOf(
      b,
      read ??
        (() => {
          const iterator = b.fresh();
          const { instrs, record } = selfIterator(b, iterator);
          return { record, instrs: [...createIteratorObject(b, "Array", value, "values", iterator), ...instrs] };
        }),
    );

const iterates = (kind: CarrierKind): boolean => isOrdinaryObject(kind) || kind === "function";

/**
 * `iterate` of `value` for `what`, into `result`: an Object's, or where `strings` a String's; of any other value, the
 * TypeError.
 */
export function iterableObject(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  value: IrValueId,
  strings: boolean,
  iterate: (kind: CarrierKind) => Arm,
  result: IrValueId,
): IrInstr[] {
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (iterates(kind)) return iterate(kind)(r);
    if (IS_OBJECT[kind] || (kind === "string" && strings && !holdsFamily(b.program, "stringIterator")))
      return b.abort(instr, `${what} over a ${kind}`, r);
    if (kind === "string" && strings) return iterate(kind)(r);
    return typeErrorAnswer(b, instr, `${what} of a value that is not an object`, r);
  };
  return b.kindChain(instr, value, result, arm, b.kinds.kindsOf(value), CARRIER);
}

/**
 * GetIteratorFlattenable(`value`) (§7.4.5) for `what`, into `result` as its record « iterator, next »: an Object's
 * @@iterator, or the object itself where it has none; of a primitive, a String's where `strings`, else the TypeError.
 */
export const flattenable = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  value: IrValueId,
  strings: boolean,
  result: IrValueId,
): IrInstr[] =>
  iterableObject(
    b,
    instr,
    what,
    value,
    strings,
    (kind) =>
      iteratorMethodOf(
        b,
        instr,
        value,
        kind,
        what,
        iteratedPair(b, value),
        pairOf(b, () => selfIterator(b, value)),
      ),
    result,
  );

/**
 * (#8361) The record of the iterator `method`, the @@iterator of `value` that {@link iterableObject} read, answers for
 * `what`, into `result`.
 */
export function openIterator(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  value: IrValueId,
  method: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] =>
    iterationByMethod(b, instr, value, kind, what, iteratedPair(b, value), method)(r);
  return b.kindChain(instr, value, result, arm, b.kinds.kindsOf(value).filter(iterates), CARRIER);
}

/** Iterator.from (§27.1.3.2.1): the iterator of its argument where that is an %Iterator%, else a wrapper of its record. */
export function iteratorFrom(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const value = operand(b, instr, args[0]);
  const [pair, prototype, inherits] = [b.fresh(), b.fresh(), b.fresh()];
  const { instrs, record } = recordIn(b, pair);
  return [
    ...value.instrs,
    ...flattenable(b, instr, "Iterator.from", value.value, true, pair),
    ...instrs,
    ...b.realmIntrinsic(ITERATOR_PROTOTYPE_ID, prototype),
    realmCall("js.object.inherits", [record.iterator, prototype], inherits),
    b.branch(
      inherits,
      (r) => [carried(record.iterator, r)],
      (r) => b.selectorCall(LAZY_ITERATOR_OBJECTS.wrapper.create, [pair], 0, r),
      result,
      CARRIER,
    ),
  ];
}

/** %WrapForValidIteratorPrototype%'s `name`: the wrapped iterator's `next`, or its `return` where it has one. */
const wrapperMethod =
  (name: LazyIteratorMethod) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const { instr, receiver } = call;
    const { brand, prototype } = LAZY_ITERATOR_OBJECTS.wrapper;
    const what = `%${prototype}%.${name}`;
    const whole: Arm = (r) => {
      const pair = b.fresh();
      const { instrs, record } = recordIn(b, pair);
      const forward =
        (method: IrValueId): Arm =>
        (s) =>
          protocolCall(b, instr, what, name, method, record.iterator, [], s);
      const read: Arm = (s) => {
        const [method, absent] = [b.fresh(), b.fresh()];
        const get = getNamed(b, record.iterator, name, method);
        return [
          ...get.instrs,
          get.get,
          ...b.anyKind(instr, ["undefined", "null"], method, absent),
          b.branch(absent, (t) => exhausted(b, instr, t), forward(method), s, CARRIER),
        ];
      };
      return [
        realmCall("js.object.iterator-object", [receiver], pair),
        ...instrs,
        ...(name === "next" ? forward(record.next) : read)(r),
      ];
    };
    return requireReceiverBrand(b, call, REALM_BRAND[brand], prototype, name, whole, result);
  };

/** %WrapForValidIteratorPrototype%'s methods. */
export const WRAPPER_METHODS: LazyIteratorMethods = { next: wrapperMethod("next"), return: wrapperMethod("return") };
