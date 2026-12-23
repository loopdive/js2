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
import {
  COLLECTION_ENTRY,
  KEYED_COLLECTIONS,
  type CollectionMethod,
  type KeyedCollection,
} from "../../shared/contracts/keyed-collections.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  collectionIteratorKind,
  realmMethodId,
  type IterationKind,
  type RealmConstructor,
} from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { forEachIterated } from "./dynamic-for-of.js";
import { createIteratorObject } from "./dynamic-iterator-objects.js";
import { slotLoop, successor } from "./dynamic-index-loop.js";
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
import { holdsObject, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, isSymbolKind, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, booleanConst, carried, numberConst, statementIf } from "./dynamic-value-types.js";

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
  return b.answeringProxies.kindChain(
    instr,
    key,
    result,
    arm,
    ["number", ...kinds.filter((kind) => kind !== "number")],
    CARRIER,
  );
}

/** The entry of the canonical `key`: its `index` (-1 for none) and whether it is `present`. */
export function findEntry(b: ObjectStaticBuilders, receiver: IrValueId, key: IrValueId) {
  const [index, zero, present] = [b.fresh(), b.fresh(), b.fresh()];
  const instrs: IrInstr[] = [
    realmCall("js.object.collection-find", [receiver, key], index),
    numberConst(0, zero),
    { kind: "binary", op: "f64.ge", lhs: index, rhs: zero, result: present, resultType: BOOLEAN },
  ];
  return { index, present, instrs };
}
type FoundEntry = ReturnType<typeof findEntry>;

/** The entry of the first operand ({@link findEntry}) and its canonical `key`. */
function lookup(b: ObjectStaticBuilders, { instr, receiver, args }: Operands) {
  const key = b.fresh();
  const entry = findEntry(b, receiver, key);
  const raw = operand(b, instr, args[0]);
  return { ...entry, key, instrs: [...raw.instrs, ...canonicalKey(b, instr, raw.value, key), ...entry.instrs] };
}

/** The `part` of the live entry at `index`, into the arm's result. */
const entryPart =
  (b: ObjectStaticBuilders, receiver: IrValueId, index: IrValueId, part: keyof typeof COLLECTION_ENTRY): Arm =>
  (r) =>
    b.selectorCall("js.object.collection-entry", [receiver, index], COLLECTION_ENTRY[part], r);

/**
 * CanBeHeldWeakly (§9.14) of `key`, into `cond`: an object, or a symbol the GlobalSymbolRegistry holds no key for
 * (`Symbol.for`'s are refused, a well-known one is not).
 */
export function canBeHeldWeakly(b: ObjectStaticBuilders, instr: IrInstr, key: IrValueId) {
  const cond = b.fresh();
  const unregistered: Arm = (r) => {
    const registryKey = b.fresh();
    return [
      realmCall("js.object.symbol-key-for", [key], registryKey),
      { kind: "unary", op: "ref.is_null", rand: registryKey, result: r, resultType: BOOLEAN },
    ];
  };
  const { splitKinds } = b.answeringProxies;
  const instrs = splitKinds(
    instr,
    key,
    (kind) => IS_OBJECT[kind],
    (r) => [booleanConst(true, r)],
    (primitives) => (r) =>
      splitKinds(instr, key, isSymbolKind, unregistered, () => (s) => [booleanConst(false, s)], r, BOOLEAN, primitives),
    cond,
    BOOLEAN,
  );
  return { cond, instrs };
}

/** `whole` where `collection` may hold `key`: any key of a strong one, else {@link canBeHeldWeakly}'s TypeError. */
function requireKey(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  collection: KeyedCollection,
  key: IrValueId,
  whole: Arm,
  result: IrValueId,
): IrInstr[] {
  if (!collection.weak) return whole(result);
  const held = canBeHeldWeakly(b, instr, key);
  const invalid: Arm = (r) =>
    typeErrorAnswer(b, instr, `Invalid value used ${collection.keyed ? "as weak map key" : "in weak set"}`, r);
  return [...held.instrs, b.branch(held.cond, whole, invalid, result, CARRIER)];
}

/** The operand `callback` evaluated, then `whole` where it is callable (IsCallable, §7.2.3), else a TypeError. */
function requireCallback(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  callback: ReturnType<typeof operand>,
  whole: Arm,
  result: IrValueId,
): IrInstr[] {
  const callable = b.holds(instr, callback.value, ["function"]);
  const invalid: Arm = (r) => typeErrorAnswer(b, instr, "The collection's callback is not a function", r);
  return [...callback.instrs, ...callable.instrs, b.branch(callable.cond, whole, invalid, result, CARRIER)];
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
      entryPart(b, operands.receiver, entry.index, "value"),
      (r) => [b.intrinsic(operands.instr, "js.value.undefined", [], r)],
      result,
      CARRIER,
    ),
  ];
};

/** The removal of `entry` where it is present, answering whether it was. */
export const removeEntry = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  entry: Pick<FoundEntry, "index" | "present">,
  result: IrValueId,
): IrInstr[] => [
  statementIf(entry.present, [realmCall("js.object.collection-remove", [receiver, entry.index])]),
  b.intrinsic(instr, "js.boolean.box", [entry.present], result),
];

const remove: Algorithm = (b, _collection, operands, result) => {
  const entry = lookup(b, operands);
  return [...entry.instrs, ...removeEntry(b, operands.instr, operands.receiver, entry, result)];
};

/**
 * `set(key, value)` and `add(value)`: a present entry takes the value, a new one is appended; a Set's entry holds its
 * key as its value too, which is what its `forEach` passes twice. A weak collection takes only a key it can hold
 * ({@link requireKey}).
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
  return [...entry.instrs, ...requireKey(b, instr, collection, entry.key, store, result)];
};

/**
 * `getOrInsert(key, value)` and, `computed`, `getOrInsertComputed(key, callbackfn)` (§24.1.3.7-8, §24.3.3.5-6): the
 * value of the key's entry, else the one inserted for it. The computed one calls `callbackfn(key)` with the canonical
 * key and then looks the key up again, since the callback may have added or removed its entry: its answer replaces the
 * value of an entry added meanwhile. IsCallable is checked before the key, whether or not the key is present.
 */
const upsert =
  (computed: boolean): Algorithm =>
  (b, collection, operands, result) => {
    const { instr, receiver, args } = operands;
    const entry = lookup(b, operands);
    const second = operand(b, instr, args[1]);
    const store = (index: IrValueId, value: IrValueId, r: IrValueId): IrInstr[] => [
      realmCall("js.object.collection-put", [receiver, index, entry.key, value]),
      carried(value, r),
    ];
    const insert: Arm = (r) => {
      if (!computed) return store(entry.index, second.value, r);
      const [self, value, index] = [b.fresh(), b.fresh(), b.fresh()];
      return [
        b.intrinsic(instr, "js.value.undefined", [], self),
        ...callbackCall(b, instr, collection.name, second.value, self, [entry.key], value),
        realmCall("js.object.collection-find", [receiver, entry.key], index),
        ...store(index, value, r),
      ];
    };
    const found: Arm = (r) => [
      b.branch(entry.present, entryPart(b, receiver, entry.index, "value"), insert, r, CARRIER),
    ];
    const keyed: Arm = (r) => [...entry.instrs, ...requireKey(b, instr, collection, entry.key, found, r)];
    return computed ? requireCallback(b, instr, second, keyed, result) : [...second.instrs, ...keyed(result)];
  };

const clear: Algorithm = (b, _collection, { instr, receiver }, result) => [
  realmCall("js.object.collection-clear", [receiver]),
  b.intrinsic(instr, "js.value.undefined", [], result),
];

/**
 * §24.1.3.5 / §24.2.3.6: the callback sees each live entry once, in insertion order, with the entries it adds while it
 * runs. The storage answers the next live index at or after one (-1 at the end), so a deleted entry is passed over.
 */
const forEach: Algorithm = (b, collection, { instr, receiver, args }, result) => {
  const callback = operand(b, instr, args[0]);
  const thisArg = operand(b, instr, args[1]);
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
            ...entryPart(b, receiver, index, "key")(key),
            ...entryPart(b, receiver, index, "value")(value),
            ...callbackCall(
              b,
              instr,
              collection.name,
              callback.value,
              thisArg.value,
              [value, key, receiver],
              b.fresh(),
            ),
            ...successor(b, index, after),
            nextFrom(after, next),
          ];
        },
      ),
      b.intrinsic(instr, "js.value.undefined", [], r),
    ];
  };
  return requireCallback(b, instr, callback, visit, result);
};

/**
 * (#8126) `entries`, `keys` and `values`: CreateMapIterator / CreateSetIterator (§24.1.5.1, §24.2.5.1) of the kind the
 * method names. Only a collection that is not weak has them (`KEYED_COLLECTIONS`' `native`).
 */
const iterate =
  (kind: IterationKind): Algorithm =>
  (b, collection, { receiver }, result) =>
    createIteratorObject(b, collectionIteratorKind(collection.name), receiver, kind, result);

const ALGORITHMS: Readonly<Record<CollectionMethod, Algorithm>> = {
  add: put,
  clear,
  delete: remove,
  entries: iterate("entries"),
  forEach,
  get,
  getOrInsert: upsert(false),
  getOrInsertComputed: upsert(true),
  has,
  keys: iterate("keys"),
  set: put,
  values: iterate("values"),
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
  return requireReceiverBrand(b, call, REALM_BRAND[collection.name], collection.name, name, algorithm, result);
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
  link: (collection: IrValueId) => IrInstr[] = () => [],
): IrInstr[] {
  const result = instr.result!;
  const withoutNew = requiresNew(b, instr, ctor.name, result);
  if (withoutNew) return withoutNew;
  const [iterable] = args;
  const create = (r: IrValueId) => [...b.selectorCall("js.object.create-collection", [], ctor.selector, r), ...link(r)];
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
