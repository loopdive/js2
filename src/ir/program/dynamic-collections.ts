// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7933) The keyed collections (§24.1-24.4: Map, Set, WeakMap, WeakSet) of the dynamic-value legalization. A
 * collection is a realm object branded with its kind, whose entries the realm stores in insertion order
 * (`dynamic-collection-entries.ts`). A weak collection holds its keys strongly: no
 * program can observe the difference without a host's collector.
 *
 * {@link collectionMethod} is one prototype method behind RequireInternalSlot; {@link dynamicCollectionConstruction}
 * is the constructor, which adds an iterable's entries through the adder it reads off the new object.
 */
import {
  COLLECTION_BRAND,
  COLLECTION_ENTRY,
  KEYED_COLLECTIONS,
  type CollectionMethod,
  type KeyedCollection,
  type SetAlgebraMethod,
} from "../../shared/contracts/keyed-collections.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  collectionIteratorKind,
  realmMethodId,
  type IterationKind,
  type RealmConstructor,
} from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { entryOf, forEachEntry } from "./dynamic-collection-entries.js";
import { forEachIterated } from "./dynamic-for-of.js";
import { createIteratorObject } from "./dynamic-iterator-objects.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  callbackCall,
  getNamed,
  operand,
  realmCall,
  requiresNew,
  typeErrorAnswer,
  type RealmConstruction,
} from "./dynamic-realm-calls.js";
import { setAlgebraMethod } from "./dynamic-set-algebra.js";
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { CARRIER, carried, statementIf } from "./dynamic-value-types.js";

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

/** The entry of the first operand ({@link entryOf}). */
function lookup(b: ObjectStaticBuilders, { instr, receiver, args }: Operands) {
  const raw = operand(b, instr, args[0]);
  const entry = entryOf(b, instr, receiver, raw.value);
  return { ...entry, instrs: [...raw.instrs, ...entry.instrs] };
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
  const held = holdsObject(b, instr, entry.key);
  const invalid: Arm = (r) =>
    typeErrorAnswer(b, instr, `Invalid value used ${collection.keyed ? "as weak map key" : "in weak set"}`, r);
  return [...entry.instrs, ...held.instrs, b.branch(held.cond, store, invalid, result, CARRIER)];
};

const clear: Algorithm = (b, _collection, { instr, receiver }, result) => [
  realmCall("js.object.collection-clear", [receiver]),
  b.intrinsic(instr, "js.value.undefined", [], result),
];

/** §24.1.3.5 / §24.2.3.6: the callback sees each live entry ({@link forEachEntry}). */
const forEach: Algorithm = (b, collection, { instr, receiver, args }, result) => {
  const callback = operand(b, instr, args[0]);
  const thisArg = operand(b, instr, args[1]);
  const callable = b.holds(instr, callback.value, ["function"]);
  const visit: Arm = (r) => [
    ...thisArg.instrs,
    ...forEachEntry(b, `${collection.name} forEach`, receiver, (index) => {
      const [key, value] = [b.fresh(), b.fresh()];
      return [
        ...b.selectorCall("js.object.collection-entry", [receiver, index], COLLECTION_ENTRY.key, key),
        ...b.selectorCall("js.object.collection-entry", [receiver, index], COLLECTION_ENTRY.value, value),
        ...callbackCall(b, instr, collection.name, callback.value, thisArg.value, [value, key, receiver], b.fresh()),
      ];
    }),
    b.intrinsic(instr, "js.value.undefined", [], r),
  ];
  const invalid: Arm = (r) => typeErrorAnswer(b, instr, "The collection's callback is not a function", r);
  return [...callback.instrs, ...callable.instrs, b.branch(callable.cond, visit, invalid, result, CARRIER)];
};

/**
 * (#8126) `entries`, `keys` and `values`: CreateMapIterator / CreateSetIterator (§24.1.5.1, §24.2.5.1) of the kind the
 * method names. Only a collection that is not weak has them (`KEYED_COLLECTIONS`' `native`).
 */
const iterate =
  (kind: IterationKind): Algorithm =>
  (b, collection, { receiver }, result) =>
    createIteratorObject(b, collectionIteratorKind(collection.name), receiver, kind, result);

/** (#8407) A Set method that takes another set. */
const algebra =
  (name: SetAlgebraMethod): Algorithm =>
  (b, _collection, operands, result) =>
    setAlgebraMethod(b, name, operands, result);

const ALGORITHMS: Readonly<Record<CollectionMethod, Algorithm>> = {
  add: put,
  clear,
  delete: remove,
  entries: iterate("entries"),
  forEach,
  get,
  has,
  keys: iterate("keys"),
  set: put,
  values: iterate("values"),
  difference: algebra("difference"),
  intersection: algebra("intersection"),
  isDisjointFrom: algebra("isDisjointFrom"),
  isSubsetOf: algebra("isSubsetOf"),
  isSupersetOf: algebra("isSupersetOf"),
  symmetricDifference: algebra("symmetricDifference"),
  union: algebra("union"),
};

/** The name of the collection's adder, which its constructor reads (`set` of a keyed one, else `add`). */
const adderName = (collection: KeyedCollection): CollectionMethod => (collection.keyed ? "set" : "add");

/**
 * The method `name` of `collection`'s prototype called on `call`'s receiver: RequireInternalSlot's TypeError for any
 * receiver that is no such collection, else the method's algorithm.
 */
export function collectionMethod(
  b: ObjectStaticBuilders,
  collection: KeyedCollection,
  name: CollectionMethod,
  call: BuiltinCall,
  result: IrValueId,
): IrInstr[] {
  const algorithm: Arm = (r) => ALGORITHMS[name](b, collection, call, r);
  return requireReceiverBrand(b, call, COLLECTION_BRAND[collection.name], collection.name, name, algorithm, result);
}

/**
 * §24.1.1.1 / §24.2.1.1 steps 5-9 on the new `collection`: the adder is read once and must be callable, then called
 * with each value the iterable yields (a Map's as the entry object's `0` and `1`), by `forEachIterated`, whose iterator
 * a throw of either closes. The pristine adder is its algorithm in place: the realm's caller holds it only where the
 * source names it as a value.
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
  const adder = b.fresh();
  const read = getNamed(b, target, name, adder);
  const callable = b.holds(instr, adder, ["function"]);
  const [builtin, pristine] = [b.fresh(), b.fresh()];
  const add = (args: readonly IrValueId[]): IrInstr[] => [
    b.branch(
      pristine,
      (r) => put(b, collection, { instr, receiver: target, args }, r),
      (r) => callbackCall(b, instr, collection.name, adder, target, args, r),
      b.fresh(),
      CARRIER,
    ),
  ];
  const entry = (item: IrValueId): IrInstr[] => {
    if (!collection.keyed) return add([item]);
    const [key, value] = [b.fresh(), b.fresh()];
    const [readKey, readValue] = [getNamed(b, item, "0", key), getNamed(b, item, "1", value)];
    const object = holdsObject(b, instr, item);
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
  const fill: Arm = (r) => [
    ...b.realmIntrinsic(realmMethodId(`${collection.name}.prototype`, name), builtin),
    b.intrinsic(instr, "js.value.strict_eq", [adder, builtin], pristine),
    ...forEachIterated(b, instr, iterable, `${collection.name} entries`, entry),
    carried(target, r),
  ];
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
  const withoutNew = requiresNew(b, instr, ctor.name, result);
  if (withoutNew) return withoutNew;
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
