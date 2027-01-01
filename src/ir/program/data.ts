// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { IR_CLASS_SHAPE_CELL } from "../core/types.js";
import { PreparedIrProgramInvariantError } from "./errors.js";
import { FrozenList } from "./frozen-list.js";
import type { RuntimeProviderDefinition } from "../runtime/contracts/manifest.js";
import { hasCollectionSlot } from "../../shared/contracts/native-slots.js";
import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { firstMutablePart, hasDataPrototype, isFrozenDataNode } from "../../shared/contracts/settled-verdict.js";

// Bound in `FrozenCollection`'s static block: module-local functions, not class properties reachable via `.constructor`.
let settleMembers: <T extends FrozenCollection>(collection: T) => T;
let membersFrozen: (collection: FrozenCollection) => boolean;

/**
 * The one fact a frozen collection's shape cannot show: whether its members are deeply frozen prepared data. Only the
 * two producers that establish it set it: `copyChildren`, whose members are copies or roots already deeply frozen, and
 * `freezePreparedIrRuntimeValue` after its walk froze them. A `preparedIrReadonlyMap` of live members keeps it false.
 */
class FrozenCollection {
  #membersFrozen = false;

  static {
    settleMembers = (collection) => {
      collection.#membersFrozen = true;
      return collection;
    };
    membersFrozen = (collection) => collection.#membersFrozen;
  }
}

class FrozenMap<K, V> extends FrozenCollection implements ReadonlyMap<K, V> {
  readonly #map: Map<K, V>;

  constructor(entries: Iterable<readonly [K, V]>) {
    super();
    this.#map = new Map(entries);
    Object.freeze(this);
  }

  /** Brand check through the private field: the prototype alone can be borrowed by any object. */
  static branded(value: object): value is FrozenMap<unknown, unknown> {
    return #map in value;
  }

  get size(): number {
    return this.#map.size;
  }
  has(key: K): boolean {
    return this.#map.has(key);
  }
  get(key: K): V | undefined {
    return this.#map.get(key);
  }
  forEach(callbackfn: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown): void {
    for (const [key, value] of this.#map) callbackfn.call(thisArg, value, key, this);
  }
  entries(): MapIterator<[K, V]> {
    return this.#map.entries();
  }
  keys(): MapIterator<K> {
    return this.#map.keys();
  }
  values(): MapIterator<V> {
    return this.#map.values();
  }
  [Symbol.iterator](): MapIterator<[K, V]> {
    return this.#map[Symbol.iterator]();
  }
  get [Symbol.toStringTag](): string {
    return "FrozenMap";
  }
}

class FrozenSet<T> extends FrozenCollection implements ReadonlySet<T> {
  readonly #set: Set<T>;

  constructor(values: Iterable<T>) {
    super();
    this.#set = new Set(values);
    Object.freeze(this);
  }

  /** Brand check through the private field: the prototype alone can be borrowed by any object. */
  static branded(value: object): value is FrozenSet<unknown> {
    return #set in value;
  }

  get size(): number {
    return this.#set.size;
  }
  has(value: T): boolean {
    return this.#set.has(value);
  }
  forEach(callbackfn: (value: T, value2: T, set: ReadonlySet<T>) => void, thisArg?: unknown): void {
    for (const value of this.#set) callbackfn.call(thisArg, value, value, this);
  }
  entries(): SetIterator<[T, T]> {
    return this.#set.entries();
  }
  keys(): SetIterator<T> {
    return this.#set.keys();
  }
  values(): SetIterator<T> {
    return this.#set.values();
  }
  [Symbol.iterator](): SetIterator<T> {
    return this.#set[Symbol.iterator]();
  }
  get [Symbol.toStringTag](): string {
    return "FrozenSet";
  }
}

Object.freeze(FrozenCollection.prototype);

Object.freeze(FrozenCollection);

Object.freeze(FrozenMap.prototype);

Object.freeze(FrozenMap);

Object.freeze(FrozenSet.prototype);

Object.freeze(FrozenSet);

type FrozenCollectionKind = "map" | "set";

export function preparedIrReadonlyMap<K, V>(entries: Iterable<readonly [K, V]>): ReadonlyMap<K, V> {
  return new FrozenMap(entries);
}

/**
 * Which genuine frozen collection `value` is (private brand and exact prototype), or undefined for anything else. Its
 * entries never change after construction (only the settled-members bit may, once, from false to true); a borrowed
 * prototype proves nothing. Brand + exact prototype suffice: the constructor freezes `this` before anyone holds it, so
 * no own key can exist. A subclass carries the brand but not the prototype: it is not a collection here.
 */
function genuineFrozenCollection(value: object): FrozenCollectionKind | undefined {
  const prototype = Object.getPrototypeOf(value);
  if (FrozenMap.branded(value) && prototype === FrozenMap.prototype) return "map";
  if (FrozenSet.branded(value) && prototype === FrozenSet.prototype) return "set";
  return undefined;
}

/** The keys and values of a genuine frozen collection, the parts of a frozen list, or undefined for anything else. */
export function preparedIrFrozenCollectionMembers(value: object): readonly unknown[] | undefined {
  const kind = genuineFrozenCollection(value);
  if (kind === undefined) return FrozenList.partsOf(value);
  return kind === "map" ? [...(value as ReadonlyMap<unknown, unknown>)].flat() : [...(value as ReadonlySet<unknown>)];
}

/** Exact data comparison for replay/projection evidence, including recursive layouts and collection entries. */
export function preparedIrDataMismatch(left: unknown, right: unknown): string | undefined {
  const firstPair = new Map<object, object>();
  let extraPairs: Map<object, Set<object>> | undefined;
  const compare = (expected: unknown, actual: unknown): string | undefined => {
    if (typeof expected === "function" || typeof actual === "function") return " (executable function)";
    if (expected === null || actual === null || typeof expected !== "object" || typeof actual !== "object") {
      return Object.is(expected, actual) ? undefined : "";
    }
    // Deeply frozen prepared data holds only data, so it equals itself without a walk.
    if (expected === actual && isDeeplyFrozenPreparedIrValue(expected)) return undefined;
    const first = firstPair.get(expected);
    if (first === actual) return undefined;
    if (first === undefined) firstPair.set(expected, actual);
    else {
      const pairs = (extraPairs ??= new Map());
      const extra = pairs.get(expected);
      if (extra?.has(actual)) return undefined;
      if (extra) extra.add(actual);
      else pairs.set(expected, new Set([actual]));
    }
    const expectedMap = FrozenMap.branded(expected) || expected instanceof Map;
    const actualMap = FrozenMap.branded(actual) || actual instanceof Map;
    if (expectedMap || actualMap) {
      if (!expectedMap || !actualMap) return " (map kind)";
      const mismatch = compare([...expected], [...actual]);
      return mismatch === undefined ? undefined : ".entries" + mismatch;
    }
    const expectedSet = FrozenSet.branded(expected) || expected instanceof Set;
    const actualSet = FrozenSet.branded(actual) || actual instanceof Set;
    if (expectedSet || actualSet) {
      if (!expectedSet || !actualSet) return " (set kind)";
      const mismatch = compare([...expected], [...actual]);
      return mismatch === undefined ? undefined : ".values" + mismatch;
    }
    const lists = [expected, actual].map(FrozenList.contentsOf);
    if (lists[0] && lists[1]) {
      const sameKind = Object.getPrototypeOf(expected) === Object.getPrototypeOf(actual);
      return sameKind ? compare(lists[0], lists[1]) : " (list kind)";
    }
    if (Array.isArray(expected) !== Array.isArray(actual)) return " (array kind)";
    if (isNonDataObject(expected) || isNonDataObject(actual)) return " (non-data object)";
    const expectedKeys = Reflect.ownKeys(expected);
    const actualKeys = Reflect.ownKeys(actual);
    if (expectedKeys.length !== actualKeys.length) return " (field population)";
    for (const key of expectedKeys) {
      const before = Object.getOwnPropertyDescriptor(expected, key);
      const after = Object.getOwnPropertyDescriptor(actual, key);
      if (!before || !after || !("value" in before) || !("value" in after)) return "." + String(key);
      const mismatch = compare(before.value, after.value);
      if (mismatch !== undefined) return "." + String(key) + mismatch;
    }
    return undefined;
  };
  const mismatch = compare(left, right);
  return mismatch === undefined ? undefined : "$root" + mismatch;
}

export function invalidPreparedData(detail: string): never {
  throw new PreparedIrProgramInvariantError("invalid-prepared-data", detail);
}

function isRecursiveIrClassShape(value: object): boolean {
  const own = (key: PropertyKey): unknown => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
  };
  const classId = own("classId");
  return (
    own(IR_CLASS_SHAPE_CELL) === true &&
    typeof classId === "string" &&
    classId.startsWith("ir-class:v1:") &&
    typeof own("className") === "string" &&
    Array.isArray(own("fields")) &&
    Array.isArray(own("methods")) &&
    Array.isArray(own("constructorParams"))
  );
}

const setRecordPrototype = Object.setPrototypeOf;

/**
 * Whether `value` is deeply frozen prepared data, read from the value itself (#7704: no table): a frozen array or plain
 * record, or a genuine frozen collection whose members were settled. Every producer of prepared data must freeze
 * bottom-up, children before their parent; on that constraint the root stands for its tree and is passed on by
 * reference, never copied or walked again. So with the self-checks off a nested function, accessor or cycle under such
 * a root is not refused and `preparedIrDataMismatch(x, x)` does not walk: the trust #7380 grants the compiler's own
 * data. With the self-checks on, every trusted root is walked first and a part that can still change under it throws
 * (`checkFrozenBottomUp`), so each test run enforces the constraint on every producer it reaches.
 */
export function isDeeplyFrozenPreparedIrValue(value: object): boolean {
  return trustedDeeplyFrozen(value, genuineFrozenCollection(value));
}

/** `isDeeplyFrozenPreparedIrValue` for a caller that already knows `value`'s `genuineFrozenCollection` kind. */
function trustedDeeplyFrozen(value: object, kind: FrozenCollectionKind | undefined): boolean {
  const trusted = kind ? membersFrozen(value as FrozenCollection) : isFrozenDataNode(value);
  if (trusted && preparedValidationEnabled()) checkFrozenBottomUp(value);
  return trusted;
}

/** Throws when `root`, trusted by its shape, holds a part that can still change: its producer did not freeze bottom-up. */
function checkFrozenBottomUp(root: object): void {
  const path = firstMutablePart(root, preparedIrFrozenCollectionMembers, () => false);
  if (path !== undefined) {
    invalidPreparedData(`a root frozen as prepared data holds a part that can still change at (root)${path}`);
  }
}

function immutableCopy(value: unknown, ancestors: Set<object>, activeCopies: Map<object, unknown>): unknown {
  if (typeof value === "function") invalidPreparedData("prepared data cannot contain executable functions");
  if (value === null || typeof value !== "object" || isDeeplyFrozenPreparedIrValue(value)) return value;
  if (ancestors.has(value)) {
    const recursiveShapeCopy = activeCopies.get(value);
    if (recursiveShapeCopy !== undefined && isRecursiveIrClassShape(value)) return recursiveShapeCopy;
    invalidPreparedData("prepared data must be acyclic outside exact IR class shapes");
  }
  ancestors.add(value);
  const copy = copyChildren(value, ancestors, activeCopies);
  ancestors.delete(value);
  return copy;
}

function copyChildren(value: object, ancestors: Set<object>, activeCopies: Map<object, unknown>): object {
  const copyItem = (item: unknown) => immutableCopy(item, ancestors, activeCopies);
  if (FrozenMap.branded(value) || value instanceof Map)
    return settleMembers(new FrozenMap([...value].map(([key, item]) => [copyItem(key), copyItem(item)] as const)));
  if (FrozenSet.branded(value) || value instanceof Set) return settleMembers(new FrozenSet([...value].map(copyItem)));
  if (!hasDataPrototype(value)) {
    const prototype = Object.getPrototypeOf(value);
    invalidPreparedData(`prepared data contains unsupported mutable ${prototype?.constructor?.name ?? "object"}`);
  }
  if (Array.isArray(value)) {
    // Not `map` or `forEach`: an own property of `value` can redirect either (`map` also through `constructor`).
    const copy = new Array<unknown>(value.length);
    for (let index = 0; index < value.length; index++) if (index in value) copy[index] = copyItem(value[index]);
    return Object.freeze(copy);
  }
  // Establish the null prototype before copying any fields while allowing compact layouts for small records.
  const copy = setRecordPrototype({}, null) as Record<PropertyKey, unknown>;
  activeCopies.set(value, copy);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) {
      invalidPreparedData(`prepared data property ${String(key)} must be a non-executable data property`);
    }
    const item = copyItem(descriptor.value);
    // The copy has no prototype, so an assignment creates the property under any key; `freeze` below locks it.
    if (descriptor.enumerable) copy[key] = item;
    else Object.defineProperty(copy, key, { value: item });
  }
  activeCopies.delete(value);
  return Object.freeze(copy);
}

export function freezePreparedIrValue(value: unknown): unknown {
  return immutableCopy(value, new Set(), new Map());
}

/**
 * Whether `value` is refused as prepared data by the comparison and the in-place freezer: an object with a native
 * collection slot, or a non-array whose prototype is neither `Object.prototype` nor null. An array is data whatever its
 * prototype (it is compared and frozen element by element), but only `isFrozenDataNode` arrays are ever vouched for.
 */
function isNonDataObject(value: object): boolean {
  // The prototype refuses every genuine collection. The slot adds one whose prototype was replaced or erased: a forged
  // input, so it is asked only with the self-checks on (#7380).
  return (
    (preparedValidationEnabled() && hasCollectionSlot(value)) || (!Array.isArray(value) && !hasDataPrototype(value))
  );
}

/**
 * Visits what `item` holds, with the keys. Two faults that only a producer of prepared data can make are looked for with
 * the self-checks on alone (#7380): an accessor, which is refused, and a property of an array beside its elements, which
 * is frozen too. Asking for each descriptor and for the keys of each array took most of the time that freezing takes.
 */
function forEachPart(item: object, visit: (part: unknown, key: PropertyKey) => void): void {
  const checked = preparedValidationEnabled();
  if (!checked && Array.isArray(item)) {
    // Not `forEach`: an own property of `item` can redirect it.
    for (let index = 0; index < item.length; index++) if (index in item) visit(item[index], index);
    return;
  }
  for (const key of Reflect.ownKeys(item)) {
    if (checked && !("value" in Object.getOwnPropertyDescriptor(item, key)!))
      invalidPreparedData(`runtime property ${String(key)} must be non-executable data`);
    visit((item as Record<PropertyKey, unknown>)[key], key);
  }
}

/**
 * How many nodes the in-place freezer remembers. A visit of a frozen node changes nothing, so it can forget them all: a
 * program can have more nodes than the 2^24 entries a Set holds.
 */
const REMEMBERED_VISITS = 2 ** 20;

/**
 * Freeze what its producer owns, bodies and runtime attachments, without replacing authenticated identities. `source`
 * is what `value` was made of: a part of `value` that is the same object at the same place in it is deeply frozen
 * already, if `source` holds prepared data there, and is not walked again.
 */
export function freezePreparedIrRuntimeValue<T>(value: T, source?: object): T {
  const visited = new Set<object>();
  const active = new Set<object>();
  const collections: FrozenCollection[] = [];
  let dataNodesOnly = true;
  const freeze = (item: unknown, original?: unknown): void => {
    if (typeof item === "function") invalidPreparedData("runtime data cannot contain executable functions");
    if (item === null || typeof item !== "object") return;
    if (item === original && isDeeplyFrozenPreparedIrValue(item)) return;
    if (active.has(item)) {
      if (!isRecursiveIrClassShape(item))
        invalidPreparedData("runtime data must be acyclic outside exact IR class shapes");
      return;
    }
    if (visited.has(item)) return;
    // A settled collection's members are already frozen; a frozen record or array is not a stop, since some producers
    // freeze only the top of what they hand over and rely on this walk for the rest. A branded collection that is not
    // genuine (a subclass) is never walked through its own iterator: it takes the record path, which refuses it.
    const kind = genuineFrozenCollection(item);
    if (kind !== undefined && trustedDeeplyFrozen(item, kind)) return;
    active.add(item);
    if (kind === "map") {
      for (const [key, entry] of item as ReadonlyMap<unknown, unknown>) {
        freeze(key);
        freeze(entry);
      }
      collections.push(item as FrozenCollection);
    } else if (kind === "set") {
      for (const entry of item as ReadonlySet<unknown>) freeze(entry);
      collections.push(item as FrozenCollection);
    } else {
      if (isNonDataObject(item)) invalidPreparedData("runtime data contains mutable or executable context state");
      dataNodesOnly &&= hasDataPrototype(item);
      forEachPart(item, (part, key) =>
        freeze(part, (original as Partial<Record<PropertyKey, unknown>> | null | undefined)?.[key]),
      );
    }
    active.delete(item);
    Object.freeze(item);
    if (visited.size === REMEMBERED_VISITS) visited.clear();
    visited.add(item);
  };
  freeze(value, source);
  // Only after the whole walk (a refusal part-way, or a cycle back to an ancestor, leaves members still unfrozen), and
  // only when every node walked is one `isFrozenDataNode` accepts: an array with a foreign prototype is frozen as data
  // but must not be vouched for by a settled collection above it.
  if (dataNodesOnly) for (const collection of collections) settleMembers(collection);
  return value;
}

/**
 * Whether `provider` is exactly the row of `catalogue` (ids unique) with its id, free of dependencies and host
 * capabilities: its implementation can then be joined, as data, to a runtime callable of the physical plan.
 */
export function canonicalProvider(
  catalogue: readonly RuntimeProviderDefinition[],
  provider: RuntimeProviderDefinition,
): boolean {
  return (
    preparedIrDataMismatch(
      catalogue.find((row) => row.id === provider.id),
      provider,
    ) === undefined &&
    !provider.dependencies.length &&
    !provider.hostCapabilities.length
  );
}
