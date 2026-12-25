// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8371) GetIteratorFlattenable (§7.4.5), which `flatMap` (`dynamic-lazy-helpers.ts`) and Iterator.from share, in the
 * dynamic-value legalization; Iterator.from (§27.1.3.2.1) with %WrapForValidIteratorPrototype%'s `next` and `return`,
 * whose object is a realm iterator object holding the record « iterator, next » it wraps.
 */
import { LAZY_ITERATOR_METHODS, type LazyIteratorMethod } from "../../runtime/contracts/iterator-objects.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Algorithm, BuiltinCall } from "./builtin-method-algorithms.js";
import { ITERATOR_PROTOTYPE_ID, LAZY_ITERATOR_OBJECTS, REALM_BRAND } from "./builtin-prototype-keys.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { iteratorMethodOf } from "./dynamic-for-of.js";
import { openedPair } from "./dynamic-iterator-helper-object.js";
import { pairOf, recordIn } from "./dynamic-iterator-pair.js";
import { exhausted } from "./dynamic-iterator-objects.js";
import { iteratorMethodCall, selfIterator } from "./dynamic-iterator-protocol.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { operand, realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, article, holdsFamily, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import { inheritsFrom } from "./prototype-chain.js";

/**
 * GetIteratorFlattenable(`value`) (§7.4.5) for `what`, into `result` as its record « iterator, next »: an Object's
 * @@iterator, or the object itself where it has none; of a primitive, a String's where `strings`, else the TypeError.
 */
export function flattenable(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  what: string,
  value: IrValueId,
  strings: boolean,
  result: IrValueId,
): IrInstr[] {
  const itself: Arm = (r) => pairOf(b, selfIterator(b, value))(r);
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    const string = kind === "string" && strings;
    if (IS_OBJECT[kind] || (string && holdsFamily(b.program, "stringIterator")))
      return iteratorMethodOf(b, instr, value, kind, what, openedPair(b, value), itself)(r);
    if (string) return b.abort(instr, `${what} over ${article(kind)}`, r);
    return typeErrorAnswer(b, instr, `${what} result is not an object`, r);
  };
  return b.answeringProxies.kindChain(instr, value, result, arm, b.kinds.kindsOf(value), CARRIER);
}

/** Iterator.from: the iterator of its argument where that is an %Iterator%, else a wrapper of its record. */
export function iteratorFrom(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] {
  const value = operand(b, instr, args[0]);
  const [pair, prototype, inherits] = [b.fresh(), b.fresh(), b.fresh()];
  const { instrs, record } = recordIn(b, pair);
  return [
    ...value.instrs,
    ...flattenable(b, instr, "Iterator.from", value.value, true, pair),
    ...instrs,
    ...b.realmIntrinsic(ITERATOR_PROTOTYPE_ID, prototype),
    ...inheritsFrom(b, instr, record.iterator, prototype)(inherits),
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
  (name: LazyIteratorMethod): Algorithm =>
  (b, call, result) => {
    const { instr, receiver } = call;
    const { brand, prototype } = LAZY_ITERATOR_OBJECTS.wrapper;
    const whole: Arm = (r) => {
      const pair = b.fresh();
      const { instrs, record } = recordIn(b, pair);
      const missing: Arm = (s) => exhausted(b, instr, s);
      return [
        realmCall("js.object.iterator-object", [receiver], pair),
        ...instrs,
        ...iteratorMethodCall(b, instr, `%${prototype}%.${name}`, name, record, [], { missing, checked: false }, r),
      ];
    };
    return requireReceiverBrand(b, call, REALM_BRAND[brand], prototype, name, whole, result);
  };

/** %WrapForValidIteratorPrototype%'s methods. */
export const WRAPPER_METHODS = Object.fromEntries(
  LAZY_ITERATOR_METHODS.map((name) => [name, wrapperMethod(name)]),
) as Readonly<Record<LazyIteratorMethod, Algorithm>>;
