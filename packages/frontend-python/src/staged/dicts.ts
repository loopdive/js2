// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The keys of dicts and sets. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise, Raised } from "./errors.js";
import { rangeKey } from "./ranges.js";
import { pythonHash } from "./number-hash.js";
import { isKnownTrue, isItem } from "./operators.js";
import type { Evaluator } from "./evaluator.js";
import { reprOf } from "./text.js";
import { float, DictObject, isNumber, sliceParts, str, typeName, type Value } from "./values.js";

/** In front of the names that are no texts of the program. */
const MARK = "\0";

/** The name of a key among the cells of a dict: equal keys have the same. That of a text is the text, as for attributes. */
export function keyName(key: Value, at: Node): string {
  if (key.kind === "instance" && key.container?.kind === "frozenset" && !key.type.find("__hash__")) key = key.container;
  if (key.kind === "instance" && key.strValue && !key.type.find("__eq__") && !key.type.find("__hash__"))
    key = key.strValue;
  if (key.kind === "str" && !key.value.startsWith(MARK)) return key.value;
  return MARK + markedName(key, at);
}

/** Prefix the components with their lengths so nested keys need no repeated escaping. */
const packed = (names: string[]): string => names.map((name) => `${name.length}:${name}`).join("");
const frozenName = (key: DictObject): string => "frozenset " + packed([...key.cells.keys()].sort());

// Most keys have a canonical representation. Keys with Python __hash__
// need a collision chain local to this container. Keep deleted slots in
// keys so a lookup can still reach later entries with the same hash.
// Only mixed tables require checking built-in keys after a custom hash misses.
const customKeys = new WeakMap<DictObject, "only" | "mixed">();
export const canonicalKeys = (dict: DictObject) => !customKeys.has(dict);
const HASH = MARK + "hash ";
export function storedHash(name: string): number | undefined {
  return name.startsWith(HASH) ? Number(name.slice(HASH.length, name.lastIndexOf(" "))) : undefined;
}

function custom(key: Value): boolean {
  if (key.kind === "frozenset") return customKeys.has(key);
  if (key.kind === "slice") return sliceParts(key).some(custom);
  if (key.kind === "tuple") return key.items.some(custom);
  if (key.kind !== "instance") return false;
  const method = key.type.find("__hash__");
  return !!method && method.kind !== "none" && !(key.type.isFromLibrary && key.type.find("_is_number"));
}

export function lookupName(run: Evaluator, dict: DictObject, key: Value, at: Node, known?: string): string {
  // A hash is stable across tables. Its collision index belongs to the source alone.
  const stored = known === undefined ? undefined : storedHash(known);
  const ordinary =
    stored !== undefined || (known === undefined && custom(key)) ? undefined : (known ?? keyName(key, at));
  if (ordinary !== undefined && (!customKeys.has(dict) || dict.cells.has(ordinary))) return ordinary;
  const hash = stored ?? pythonHash(run, key, at);
  const base = HASH + hash + " ";
  const matches = (other: Value) => isKnownTrue(run, isItem(run, other, key, at), at);
  let free: string | undefined;
  for (let i = 0; ; i++) {
    const name = base + i;
    const candidate = dict.keys.get(name);
    if (!candidate) {
      free ??= name;
      break;
    }
    if (!dict.cells.has(name)) free ??= name;
    else if (matches(candidate)) return name;
  }
  if (ordinary !== undefined) return ordinary;
  if (customKeys.get(dict) === "only") return free;
  // A user-defined key can also compare equal to a built-in value.
  for (const name of dict.cells.keys()) {
    if (name.startsWith(HASH)) continue;
    const other = dict.keys.get(name) ?? str(name);
    const h = pythonHash(run, other, at);
    if (h === hash && matches(other)) return name;
  }
  return free;
}

/** Translate storage names between containers only when a Python key needs comparison. */
export function* namesIn(run: Evaluator, source: DictObject, target: DictObject, at: Node): Iterable<string> {
  if (!customKeys.has(source) && !customKeys.has(target)) {
    yield* source.cells.keys();
    return;
  }
  for (const name of source.cells.keys()) yield lookupName(run, target, source.keyOf(name), at, name);
}

export function allKeysIn(run: Evaluator, source: DictObject, target: DictObject, at: Node, expected = true): boolean {
  for (const name of namesIn(run, source, target, at)) if (target.cells.has(name) !== expected) return false;
  return true;
}

/** Set lookup also accepts a mutable set as the probe for a frozen key. */
export function memberName(run: Evaluator, dict: DictObject, key: Value, at: Node): string {
  if (key.kind === "instance" && key.container?.kind === "set" && key.type.find("__hash__")?.kind === "none")
    key = key.container;
  return key.kind === "set" ? MARK + frozenName(key) : lookupName(run, dict, key, at);
}

function markedName(key: Value, at: Node): string {
  if (key.kind === "instance" && key.scalarValue && !key.type.find("__eq__") && !key.type.find("__hash__"))
    return markedName(key.scalarValue, at);
  switch (key.kind) {
    case "generic":
      return (
        (key.unpacked ? "*generic " : "generic ") + packed([key.origin, ...key.args].map((arg) => keyName(arg, at)))
      );
    case "annotation":
      return key.union ? "union " + packed(key.union.map((arg) => keyName(arg, at))) : identityOf(key);
    case "builtin":
      return key.self ? "builtin " + packed([identityOf(key.self), key.name]) : identityOf(key);
    case "complex":
      if (Number.isNaN(key.real) || Number.isNaN(key.imag)) return identityOf(key);
      return key.imag === 0 ? markedName(float(key.real), at) : `complex ${key.real} ${key.imag}`;
    case "wide":
      return `number ${key.value}`;
    case "float":
    case "int":
    case "bool":
      if (key.kind === "float" && Number.isInteger(key.value) && !Number.isSafeInteger(key.value))
        return `number ${BigInt(key.value)}`;
      return Number.isNaN(key.value) ? identityOf(key) : `number ${Number(key.value)}`;
    case "memoryview":
      if (!key.check(at).readOnly) return raise("ValueError", "cannot hash writable memoryview object", at);
      if (key.source.kind === "bytearray") return unhashable(key.source, at);
      return "bytes " + key.read(at);
    case "bytes":
    case "str":
      return `${key.kind} ${key.value}`;
    case "none":
      return "None";
    case "range":
      return "range " + markedName(rangeKey(key, at), at);
    case "tuple":
      return `(${packed(key.items.map((item) => keyName(item, at)))})`;
    case "slice":
      return "slice " + packed(sliceParts(key).map((item) => keyName(item, at)));
    case "frozenset":
      return frozenName(key);
    case "instance":
      if (key.type.find("__hash__")?.kind === "none") return unhashable(key, at);
      if (key.tupleValue && key.type.find("__eq__")?.kind === "builtin") {
        if (key.type.find("__hash__")) return refuse("a custom hash on a tuple is not supported", at);
        return markedName(key.tupleValue, at);
      }
      // A number of a library equals the number of Python that it holds.
      if (key.type.isFromLibrary && key.type.find("_is_number")) return markedName(key.cells.get("_value")!, at);
      if (key.type.find("__eq__") && !key.type.isFromLibrary) return unhashable(key, at);
      return identityOf(key);
    case "class":
    case "function":
      return identityOf(key);
    case "cell":
    case "bytearray":
    case "list":
    case "dict":
    case "set":
      return unhashable(key, at);
    default:
      return refuse(
        `a key of type ${key.kind === "dynamic" ? `${key.type} known only at run time` : key.kind} is not supported`,
        at,
      );
  }
}

const unhashable = (key: Value, at: Node): never => raise("TypeError", `unhashable type: '${typeName(key)}'`, at);

const identities = new WeakMap<object, string>();
let identityCount = 0;

function identityOf(object: object): string {
  let found = identities.get(object);
  if (!found) identities.set(object, (found = `object ${identityCount++}`));
  return found;
}

/** `dict[key] = value`: an equal key that is there already stays. Track mutations on the heap for a dict that others can hold. */
export function enter(dict: DictObject, key: Value, value: Value, at: Node, run?: Evaluator, tracked = false): void {
  storeKey(dict, entryName(dict, key, at, run), key, value, tracked ? run : undefined);
}

export function entryName(dict: DictObject, key: Value, at: Node, run?: Evaluator, known?: string): string {
  try {
    return run ? lookupName(run, dict, key, at, known) : keyName(key, at);
  } catch (error) {
    // The failed hash may belong to a nested item. Report the outer key too.
    if (!(error instanceof Raised) || error.exception !== "TypeError") throw error;
    const target = dict.kind === "dict" ? "dict key" : "set element";
    raise("TypeError", `cannot use '${typeName(key)}' as a ${target} (${error.text})`, at);
  }
}

export function storeKey(dict: DictObject, name: string, key: Value, value: Value, run?: Evaluator): void {
  if (name.startsWith(HASH)) {
    if (!customKeys.has(dict)) customKeys.set(dict, dict.cells.size ? "mixed" : "only");
  } else if (customKeys.get(dict) === "only") customKeys.set(dict, "mixed");
  if (!dict.cells.has(name)) dict.keys.set(name, key);
  if (run) run.heap.set(dict.cells, name, value);
  else dict.cells.set(name, value);
}

export const missingKey = (run: Evaluator, key: Value, at: Node): never =>
  run.raiseText("KeyError", reprOf(run, key, at), at, { args: [key] });

/** Enter everything that `dict()` and `dict.update()` can take: another dict or pairs. */
export function enterAll(run: Evaluator, dict: DictObject, values: Value, at: Node): void {
  if (values.kind === "dict") {
    for (const [key, value] of values.entries()) enter(dict, key, value, at, run, true);
    return;
  }
  run.iterate(values, at).forEach((entry, index) => {
    const what = `dictionary update sequence element #${index}`;
    if (isNumber(entry) || entry.kind === "none") raise("TypeError", `cannot convert ${what} to a sequence`, at);
    const pair = run.iterate(entry, at);
    if (pair.length !== 2) raise("ValueError", `${what} has length ${pair.length}; 2 is required`, at);
    enter(dict, pair[0]!, pair[1]!, at, run, true);
  });
}

/** A dict that nothing else can hold yet. */
export function dictOf(entries: Iterable<readonly [string, Value]>): DictObject {
  const dict = new DictObject();
  for (const [name, value] of entries) enter(dict, str(name), value, { position: { line: 0, column: 0 } });
  return dict;
}
