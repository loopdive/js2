// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7933) The keyed collections (§24.1-24.4: Map, Set, WeakMap, WeakSet) of the dynamic-value legalization. A
 * collection is a realm object branded with its kind, whose entries the realm stores in insertion order
 * (`js.object.collection-*`, `realm-collection-bodies.ts`): the storage finds an entry by SameValue, so every key
 * passes {@link canonicalKey} first, which makes that SameValueZero. A weak collection holds its keys strongly: no
 * program can observe the difference without a host's collector.
 *
 * {@link collectionMethod} is one prototype method behind RequireInternalSlot; {@link dynamicCollectionConstruction}
 * is the constructor, which adds an iterable's entries through the adder it reads off the new object.
 */
import { COLLECTION_ENTRY, KEYED_COLLECTIONS, type KeyedCollection } from "../../shared/contracts/keyed-collections.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { COLLECTION_BRAND, realmMethodId, type RealmConstructor } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { indexKey, lengthOfArrayLike } from "./dynamic-array-like.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import { defaultIteratedArray } from "./dynamic-for-of.js";
import { slotLoop } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, getNamed, realmCall, typeErrorAnswer, type RealmConstruction } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst, statementIf } from "./dynamic-value-types.js";

/** A method's operands once its receiver is known to be the collection: `args` may be shorter than its parameters. */
interface Operands {
  readonly instr: IrInstr;
  readonly receiver: IrValueId;
  readonly args: readonly (IrValueId | undefined)[];
}
type Algorithm = (
  b: ObjectStaticBuilders,
  collection: KeyedCollection,
  operands: Operands,
  result: IrValueId,
) => IrInstr[];

/** The operand `value`, or `undefined` where the call passes none. */
function operand(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId | undefined) {
  if (value !== undefined) return { value, instrs: [] };
  const absent = b.fresh();
  return { value: absent, instrs: [b.intrinsic(instr, "js.value.undefined", [], absent)] };
}

/** `key` with -0 as +0 into `result` (§24.1.3.9 step 5): the one difference between SameValue and SameValueZero. */
function canonicalKey(b: ObjectStaticBuilders, instr: IrInstr, key: IrValueId, result: IrValueId): IrInstr[] {
  const kinds = b.kinds.kindsOf(key);
  if (!kinds.includes("number")) return [carried(key, result)];
  const arm = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (kind !== "number") return [carried(key, r)];
    const [number, zero, sum] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      ...b.toNumber(instr, key, number),
      numberConst(0, zero),
      { kind: "binary", op: "f64.add", lhs: number, rhs: zero, result: sum, resultType: F64 },
      b.intrinsic(instr, "js.number.box", [sum], r),
    ];
  };
  return b.kindChain(instr, key, result, arm, ["number", ...kinds.filter((kind) => kind !== "number")], CARRIER);
}

/** The entry of the first operand: its canonical `key`, its `index` (-1 for none) and whether it is `present`. */
function lookup(b: ObjectStaticBuilders, { instr, receiver, args }: Operands) {
  const [key, index, zero, present] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  const raw = operand(b, instr, args[0]);
  return {
    key,
    index,
    present,
    instrs: [
      ...raw.instrs,
      ...canonicalKey(b, instr, raw.value, key),
      realmCall("js.object.collection-find", [receiver, key], index),
      numberConst(0, zero),
      { kind: "binary", op: "f64.ge", lhs: index, rhs: zero, result: present, resultType: BOOLEAN } as IrInstr,
    ],
  };
}

const has: Algorithm = (b, _collection, operands, result) => {
  const entry = lookup(b, operands);
  return [...entry.instrs, b.intrinsic(operands.instr, "js.boolean.box", [entry.present], result)];
};

const get: Algorithm = (b, _collection, operands, result) => {
  const entry = lookup(b, operands);
  return [
    ...entry.instrs,
    b.branch(
      entry.present,
      (r) => b.selectorCall("js.object.collection-entry", [operands.receiver, entry.index], COLLECTION_ENTRY.value, r),
      (r) => [b.intrinsic(operands.instr, "js.value.undefined", [], r)],
      result,
      CARRIER,
    ),
  ];
};

const remove: Algorithm = (b, _collection, operands, result) => {
  const entry = lookup(b, operands);
  return [
    ...entry.instrs,
    statementIf(entry.present, [realmCall("js.object.collection-remove", [operands.receiver, entry.index])]),
    b.intrinsic(operands.instr, "js.boolean.box", [entry.present], result),
  ];
};

/**
 * `set(key, value)` and `add(value)`: a present entry takes the value, a new one is appended; a Set's entry holds its
 * key as its value too, which is what its `forEach` passes twice. A weak collection takes only an object as its key
 * (CanBeHeldWeakly, §9.14; a symbol is not admitted here).
 */
const put: Algorithm = (b, collection, operands, result) => {
  const { instr, receiver, args } = operands;
  const entry = lookup(b, operands);
  const value = collection.keyed ? operand(b, instr, args[1]) : { value: entry.key, instrs: [] };
  const store: Arm = (r) => [
    ...value.instrs,
    realmCall("js.object.collection-put", [receiver, entry.index, entry.key, value.value]),
    carried(receiver, r),
  ];
  if (!collection.weak) return [...entry.instrs, ...store(result)];
  const held = b.holds(
    instr,
    entry.key,
    b.admitted.filter((kind) => IS_OBJECT[kind]),
  );
  const invalid: Arm = (r) =>
    typeErrorAnswer(b, instr, `Invalid value used ${collection.keyed ? "as weak map key" : "in weak set"}`, r);
  return [...entry.instrs, ...held.instrs, b.branch(held.cond, store, invalid, result, CARRIER)];
};

const clear: Algorithm = (b, _collection, { instr, receiver }, result) => [
  realmCall("js.object.collection-clear", [receiver]),
  b.intrinsic(instr, "js.value.undefined", [], result),
];

/** The algorithm a run-time abort names where a callback or a replaced adder has no dispatcher to go through. */
const CALLBACK_SITE = "a collection's callback";

/** `index + 1` into `result`. */
function successor(b: ObjectStaticBuilders, index: IrValueId, result: IrValueId): IrInstr[] {
  const one = b.fresh();
  return [numberConst(1, one), { kind: "binary", op: "f64.add", lhs: index, rhs: one, result, resultType: F64 }];
}

/**
 * §24.1.3.5 / §24.2.3.6: the callback sees each live entry once, in insertion order, with the entries it adds while it
 * runs. The storage answers the next live index at or after one (-1 at the end), so a deleted entry is passed over.
 */
const forEach: Algorithm = (b, collection, { instr, receiver, args }, result) => {
  const callback = operand(b, instr, args[0]);
  const thisArg = operand(b, instr, args[1]);
  const callable = b.holds(instr, callback.value, ["function"]);
  const nextFrom = (from: IrValueId, r: IrValueId) => realmCall("js.object.collection-next", [receiver, from], r);
  const visit: Arm = (r) => {
    const [zero, first] = [b.fresh(), b.fresh()];
    return [
      ...thisArg.instrs,
      numberConst(0, zero),
      nextFrom(zero, first),
      ...slotLoop(
        b,
        b.slot(`${collection.name} forEach index`, { kind: "f64" }),
        first,
        (index, live) => [{ kind: "binary", op: "f64.ge", lhs: index, rhs: zero, result: live, resultType: BOOLEAN }],
        (index, next) => {
          const [key, value, after] = [b.fresh(), b.fresh(), b.fresh()];
          return [
            ...b.selectorCall("js.object.collection-entry", [receiver, index], COLLECTION_ENTRY.key, key),
            ...b.selectorCall("js.object.collection-entry", [receiver, index], COLLECTION_ENTRY.value, value),
            ...callbackCall(b, instr, CALLBACK_SITE, callback.value, thisArg.value, [value, key, receiver], b.fresh()),
            ...successor(b, index, after),
            nextFrom(after, next),
          ];
        },
      ),
      b.intrinsic(instr, "js.value.undefined", [], r),
    ];
  };
  const invalid: Arm = (r) => typeErrorAnswer(b, instr, "The collection's callback is not a function", r);
  return [...callback.instrs, ...callable.instrs, b.branch(callable.cond, visit, invalid, result, CARRIER)];
};

const ALGORITHMS: Readonly<Record<string, Algorithm>> = {
  add: put,
  clear,
  delete: remove,
  forEach,
  get,
  has,
  set: put,
};

/** The name of the collection's adder, which its constructor reads (`set` of a keyed one, else `add`). */
const adderName = (collection: KeyedCollection): string => (collection.keyed ? "set" : "add");

/**
 * The method `name` of `collection`'s prototype called on `call`'s receiver: RequireInternalSlot's TypeError for any
 * receiver that is no such collection, else the method's algorithm.
 */
export function collectionMethod(
  b: ObjectStaticBuilders,
  collection: KeyedCollection,
  name: string,
  call: BuiltinCall,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver } = call;
  const incompatible: Arm = (r) =>
    typeErrorAnswer(b, instr, `Method ${collection.name}.prototype.${name} called on incompatible receiver`, r);
  return b.kindChain(
    instr,
    receiver,
    result,
    (kind, r) => {
      if (!isOrdinaryObject(kind)) return incompatible(r);
      const branded = b.fresh();
      return [
        ...b.selectorCall("js.object.has-brand", [receiver], COLLECTION_BRAND[collection.name], branded),
        b.branch(branded, (s) => ALGORITHMS[name]!(b, collection, call, s), incompatible, r, CARRIER),
      ];
    },
    receiverKinds(b, receiver, call.detached),
    CARRIER,
  );
}

/**
 * §24.1.1.1 / §24.2.1.1 steps 5-9 on the new `collection`: the adder is read once and must be callable, then called
 * with each value the iterable yields (a Map's as the entry object's `0` and `1`). The iterable is a realm array with
 * its default iterator (`defaultIteratedArray`), stepped as %ArrayIteratorPrototype%.next steps it. The pristine adder
 * is its algorithm in place: the realm's caller holds it only where the source names it as a value.
 */
function addEntries(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  collection: KeyedCollection,
  target: IrValueId,
  iterable: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const name = adderName(collection);
  const [adder, array] = [b.fresh(), b.fresh()];
  const read = getNamed(b, target, name, adder);
  const callable = b.holds(instr, adder, ["function"]);
  const [builtin, pristine] = [b.fresh(), b.fresh()];
  const add = (args: readonly IrValueId[]): IrInstr[] => [
    b.branch(
      pristine,
      (r) => put(b, collection, { instr, receiver: target, args }, r),
      (r) => callbackCall(b, instr, CALLBACK_SITE, adder, target, args, r),
      b.fresh(),
      CARRIER,
    ),
  ];
  const entry = (item: IrValueId): IrInstr[] => {
    if (!collection.keyed) return add([item]);
    const [key, value] = [b.fresh(), b.fresh()];
    const [readKey, readValue] = [getNamed(b, item, "0", key), getNamed(b, item, "1", value)];
    const object = b.holds(
      instr,
      item,
      b.admitted.filter((kind) => IS_OBJECT[kind]),
    );
    const fields: Arm = (r) => [
      ...readKey.instrs,
      readKey.get,
      ...readValue.instrs,
      readValue.get,
      ...add([key, value]),
      carried(item, r),
    ];
    const invalid: Arm = (r) => typeErrorAnswer(b, instr, "Iterator value is not an entry object", r);
    return [...object.instrs, b.branch(object.cond, fields, invalid, b.fresh(), CARRIER)];
  };
  const fill: Arm = (r) => {
    const zero = b.fresh();
    return [
      ...defaultIteratedArray(b, instr, iterable, array),
      ...b.realmIntrinsic(realmMethodId(`${collection.name}.prototype`, name), builtin),
      b.intrinsic(instr, "js.value.strict_eq", [adder, builtin], pristine),
      numberConst(0, zero),
      ...slotLoop(
        b,
        b.slot(`${collection.name} entries index`, { kind: "f64" }),
        zero,
        (index, inside) => {
          const length = b.fresh();
          return [
            ...lengthOfArrayLike(b, instr, array, length).instrs,
            { kind: "binary", op: "f64.lt", lhs: index, rhs: length, result: inside, resultType: BOOLEAN },
          ];
        },
        (index, next) => {
          const [key, item] = [b.fresh(), b.fresh()];
          return [
            ...indexKey(b, index, key),
            realmCall("js.object.get", [array, key, array], item),
            ...entry(item),
            ...successor(b, index, next),
          ];
        },
      ),
      carried(target, r),
    ];
  };
  const invalid: Arm = (r) => typeErrorAnswer(b, instr, `'${name}' of the new ${collection.name} is not a function`, r);
  return [...read.instrs, read.get, ...callable.instrs, b.branch(callable.cond, fill, invalid, result, CARRIER)];
}

/** `new X(iterable)` of the collection constructor `ctor`, into the instruction's result; `X(…)` is a TypeError. */
export function dynamicCollectionConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  ctor: RealmConstructor<"collection">,
  args: readonly IrValueId[],
): IrInstr[] {
  const result = instr.result!;
  if (instr.kind !== "dyn.construct")
    return typeErrorAnswer(b, instr, `Constructor ${ctor.name} requires 'new'`, result);
  const [iterable] = args;
  const create = (r: IrValueId) => b.selectorCall("js.object.create-collection", [], ctor.selector, r);
  if (iterable === undefined) return create(result);
  const target = b.fresh();
  const absent = b.holds(instr, iterable, ["undefined", "null"]);
  return [
    ...create(target),
    ...absent.instrs,
    b.branch(
      absent.cond,
      (r) => [carried(target, r)],
      (r) => addEntries(b, instr, KEYED_COLLECTIONS[ctor.selector]!, target, iterable, r),
      result,
      CARRIER,
    ),
  ];
}
