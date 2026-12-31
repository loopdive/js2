// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7933) The keyed collections (§24.1-24.4: Map, Set, WeakMap, WeakSet) of the dynamic-value legalization. A
 * collection is a realm object branded with its kind, whose entries the realm stores in insertion order
 * (`dynamic-collection-entries.ts`). A permanent weak collection or a local WeakMap for
 * private state may keep entries on the keys. Other entries keep their ordered storage.
 *
 * {@link collectionMethod} is one prototype method behind RequireInternalSlot; {@link dynamicCollectionConstruction}
 * is the constructor, which adds an iterable's entries through the adder it reads off the new object.
 */
import {
  COLLECTION_ENTRY,
  KEYED_COLLECTIONS,
  type CollectionMethod,
  type KeyedCollection,
  type SetAlgebraMethod,
} from "../../shared/contracts/keyed-collections.js";
import { REALM_BRAND } from "./builtin-prototype-keys.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  collectionIteratorKind,
  realmConstructorId,
  realmMethodId,
  type IterationKind,
  type RealmConstructor,
} from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { requireCallable, requireReceiverBrand } from "./dynamic-builtin-methods.js";
import { canonicalKey, entryOf, findEntry, forEachEntry, type FoundEntry } from "./dynamic-collection-entries.js";
import { forEachIterated } from "./dynamic-iterated-values.js";
import { forEachEntry as forEachIteratedEntry, groupBy, type Groups } from "./dynamic-iterated-objects.js";
import { createIteratorObject } from "./dynamic-iterator-objects.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import {
  callbackCall,
  getNamed,
  operand,
  ownAllocation,
  realmCall,
  requiresNew,
  typeErrorAnswer,
  type Allocation,
  type RealmConstruction,
} from "./dynamic-realm-calls.js";
import { setAlgebraMethod } from "./dynamic-set-algebra.js";
import { SHARED_COLLECTION_FILL } from "./dynamic-shared-collection-fill.js";
import { type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, isSymbolKind, sharesConverting } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, booleanConst, carried, statementIf } from "./dynamic-value-types.js";
import { privateWeakMap, weakKeyStorage } from "./weak-key-storage.js";
import { sharedCall } from "./shared-function-family.js";

type Call = Extract<IrInstr, { kind: "call" }>;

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
function lookup(
  b: ObjectStaticBuilders,
  collection: KeyedCollection,
  { instr, receiver, args }: Operands,
  insert = false,
) {
  const raw = operand(b, instr, args[0]);
  // A call named "set" can have a WeakMap arm even in a program holding only Map.
  const usesKeys = collection.weak && b.program.objects.weakCollections;
  const storage = usesKeys ? b.fresh() : receiver;
  const select = usesKeys ? weakKeyStorage(b, collection, receiver, raw.value, insert, storage) : [];
  const entry = entryOf(b, instr, storage, raw.value);
  return { ...entry, storage, instrs: [...raw.instrs, ...select, ...entry.instrs] };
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

/** The operand `callback` evaluated, then `whole` where it is callable, else a TypeError. */
const requireCallback = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  callback: ReturnType<typeof operand>,
  whole: Arm,
  result: IrValueId,
): IrInstr[] => [
  ...callback.instrs,
  ...requireCallable(b, instr, callback.value, "The collection's callback is not a function", whole, result),
];

const has: Algorithm = (b, collection, operands, result) => {
  const entry = lookup(b, collection, operands);
  return [...entry.instrs, b.intrinsic(operands.instr, "js.boolean.box", [entry.present], result)];
};

/** The value of `entry` in `collection`, `undefined` where it has none. */
const entryValue = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  collection: IrValueId,
  { instrs, present, index }: FoundEntry,
  result: IrValueId,
): IrInstr[] => [
  ...instrs,
  b.branch(
    present,
    entryPart(b, collection, index, "value"),
    (r) => [b.intrinsic(instr, "js.value.undefined", [], r)],
    result,
    CARRIER,
  ),
];

const get: Algorithm = (b, collection, operands, result) => {
  const entry = lookup(b, collection, operands);
  return entryValue(b, operands.instr, entry.storage, entry, result);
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

const remove: Algorithm = (b, collection, operands, result) => {
  const entry = lookup(b, collection, operands);
  return [...entry.instrs, ...removeEntry(b, operands.instr, entry.storage, entry, result)];
};

/**
 * `set(key, value)` and `add(value)`: a present entry takes the value, a new one is appended; a Set's entry holds its
 * key as its value too, which is what its `forEach` passes twice. A weak collection takes only a key it can hold
 * ({@link requireKey}).
 */
const put: Algorithm = (b, collection, operands, result) => {
  const { instr, receiver, args } = operands;
  const entry = lookup(b, collection, operands, true);
  const value = collection.keyed ? operand(b, instr, args[1]) : { value: entry.key, instrs: [] };
  const store: Arm = (r) => [
    ...value.instrs,
    realmCall("js.object.collection-put", [entry.storage, entry.index, entry.key, value.value]),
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
    const { instr, args } = operands;
    const entry = lookup(b, collection, operands, true);
    const second = operand(b, instr, args[1]);
    const store = (index: IrValueId, value: IrValueId, r: IrValueId): IrInstr[] => [
      realmCall("js.object.collection-put", [entry.storage, index, entry.key, value]),
      carried(value, r),
    ];
    const insert: Arm = (r) => {
      if (!computed) return store(entry.index, second.value, r);
      const [self, value, index] = [b.fresh(), b.fresh(), b.fresh()];
      return [
        b.intrinsic(instr, "js.value.undefined", [], self),
        ...callbackCall(b, instr, collection.name, second.value, self, [entry.key], value),
        realmCall("js.object.collection-find", [entry.storage, entry.key], index),
        ...store(index, value, r),
      ];
    };
    const found: Arm = (r) => [
      b.branch(entry.present, entryPart(b, entry.storage, entry.index, "value"), insert, r, CARRIER),
    ];
    const keyed: Arm = (r) => [...entry.instrs, ...requireKey(b, instr, collection, entry.key, found, r)];
    return computed ? requireCallback(b, instr, second, keyed, result) : [...second.instrs, ...keyed(result)];
  };

const clear: Algorithm = (b, _collection, { instr, receiver }, result) => [
  realmCall("js.object.collection-clear", [receiver]),
  b.intrinsic(instr, "js.value.undefined", [], result),
];

/** §24.1.3.5 / §24.2.3.6: the callback sees each live entry ({@link forEachEntry}). */
const forEach: Algorithm = (b, collection, { instr, receiver, args }, result) => {
  const callback = operand(b, instr, args[0]);
  const thisArg = operand(b, instr, args[1]);
  const visit: Arm = (r) => [
    ...thisArg.instrs,
    ...forEachEntry(b, `${collection.name} forEach`, receiver, (index) => {
      const [key, value] = [b.fresh(), b.fresh()];
      return [
        ...entryPart(b, receiver, index, "key")(key),
        ...entryPart(b, receiver, index, "value")(value),
        ...callbackCall(b, instr, collection.name, callback.value, thisArg.value, [value, key, receiver], b.fresh()),
      ];
    }),
    b.intrinsic(instr, "js.value.undefined", [], r),
  ];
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
  getOrInsert: upsert(false),
  getOrInsertComputed: upsert(true),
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

/** (#9201) §24.1.2.1 `Map.groupBy(items, callback)`: the groups are the entries of a new Map. */
export const mapGroupBy = (b: ObjectStaticBuilders, { instr, args }: BuiltinCall, result: IrValueId): IrInstr[] => {
  const [items, callback] = [operand(b, instr, args[0]), operand(b, instr, args[1])];
  const map = b.fresh();
  const groups: Groups = {
    keyOf: (answer, key) => canonicalKey(b, instr, answer, key),
    find: (key, group) => {
      const entry = findEntry(b, map, key);
      return {
        instrs: entryValue(b, instr, map, entry, group),
        add: (made) => [realmCall("js.object.collection-put", [map, entry.index, key, made])],
      };
    },
  };
  return [
    ...items.instrs,
    ...callback.instrs,
    ...b.selectorCall("js.object.create-collection", [], realmConstructorId("Map")!.selector, map),
    ...groupBy(b, instr, "Map.groupBy", [items.value, callback.value], groups, map)(result),
  ];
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
  const what = `${collection.name} entries`;
  const adder = b.fresh();
  const read = getNamed(b, target, name, adder);
  const callable = b.callable(instr, adder);
  const [builtin, pristine] = [b.fresh(), b.fresh()];
  const add = (...args: readonly IrValueId[]): IrInstr[] => [
    b.branch(
      pristine,
      (r) => put(b, collection, { instr, receiver: target, args }, r),
      (r) => callbackCall(b, instr, collection.name, adder, target, args, r),
      b.fresh(),
      CARRIER,
    ),
  ];
  const fill: Arm = (r) => [
    ...b.realmIntrinsic(realmMethodId(`${collection.name}.prototype`, name), builtin),
    b.intrinsic(instr, "js.value.strict_eq", [adder, builtin], pristine),
    ...(collection.keyed
      ? forEachIteratedEntry(b, instr, iterable, what, add)
      : forEachIterated(b, instr, iterable, what, (item) => add(item))),
    carried(target, r),
  ];
  const invalid: Arm = (r) => typeErrorAnswer(b, instr, `'${name}' of the new ${collection.name} is not a function`, r);
  return [...read.instrs, read.get, ...callable.instrs, b.branch(callable.cond, fill, invalid, result, CARRIER)];
}

/** The bodies of the shared functions that fill a collection, by helper symbol. */
export const COLLECTION_FILL_ALGORITHMS = KEYED_COLLECTIONS.map(
  (collection) =>
    [
      SHARED_COLLECTION_FILL.helperOf(collection.name),
      (b: ObjectStaticBuilders, call: Call): IrInstr[] => {
        const [target, iterable] = call.args as [IrValueId, IrValueId];
        return addEntries(b, call, collection, target, iterable, call.result!);
      },
    ] as const,
);

/** `new X(iterable)` of the collection constructor `ctor`, into the instruction's result; `X(…)` is a TypeError. */
export function dynamicCollectionConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  ctor: RealmConstructor<"collection">,
  args: readonly IrValueId[],
  allocate: Allocation = ownAllocation,
): IrInstr[] {
  const result = instr.result!;
  const withoutNew = requiresNew(b, instr, ctor.name, result);
  if (withoutNew) return withoutNew;
  const [iterable] = args;
  const create = allocate((r) => b.selectorCall("js.object.create-collection", [], ctor.selector, r));
  if (iterable === undefined) {
    const local = instr.kind === "dyn.construct" && instr.privateKeys && ctor.name === "WeakMap";
    return local && b.program.objects.weakCollections ? privateWeakMap(b, instr, create, result) : create(result);
  }
  const collection = KEYED_COLLECTIONS[ctor.selector]!;
  const target = b.fresh();
  const fill: Arm = (r) =>
    // One of a known kind leaves a loop shorter than the shared function, which the site writes.
    sharesConverting(b.program) && b.kinds.kindsOf(iterable).length > 1
      ? [sharedCall(instr, SHARED_COLLECTION_FILL.helperOf(collection.name), [target, iterable], r, CARRIER)]
      : addEntries(b, instr, collection, target, iterable, r);
  const absent = b.holds(instr, iterable, ["undefined", "null"]);
  return [
    ...create(target),
    ...absent.instrs,
    b.branch(absent.cond, (r) => [carried(target, r)], fill, result, CARRIER),
  ];
}
