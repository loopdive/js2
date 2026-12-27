// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The keys of dicts and sets. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Heap } from "./heap.js";
import type { Evaluator } from "./evaluator.js";
import { reprOf } from "./text.js";
import { DictObject, str, typeName, type Value } from "./values.js";

/** The name of a key among the cells of a dict: equal keys have the same. */
export function keyName(key: Value, at: Node): string {
  switch (key.kind) {
    case "int":
    case "float":
    case "bool":
      return `number ${Number(key.value)}`;
    case "str":
      return `str ${key.value}`;
    case "none":
      return "None";
    case "tuple":
      return `(${key.items.map((item) => JSON.stringify(keyName(item, at))).join()})`;
    case "instance":
      if (key.type.find("__hash__")?.kind === "none") return unhashable(key, at);
      // A number of a library equals the number of Python that it holds.
      if (key.type.isFromLibrary && key.type.find("_is_number")) return keyName(key.cells.get("_value")!, at);
      if (key.type.find("__eq__") && !key.type.isFromLibrary) return unhashable(key, at);
      return identityOf(key);
    case "class":
    case "function":
      return identityOf(key);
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

/** `dict[key] = value`: an equal key that is there already stays. With `heap` for a dict that others can hold. */
export function enter(dict: DictObject, key: Value, value: Value, at: Node, heap?: Heap): void {
  const name = keyName(key, at);
  if (!dict.cells.has(name)) dict.keys.set(name, key);
  if (heap) heap.set(dict.cells, name, value);
  else dict.cells.set(name, value);
}

export const missingKey = (run: Evaluator, key: Value, at: Node): never =>
  run.raiseText("KeyError", reprOf(run, key, at), at, { args: [key] });

/** A dict that nothing else can hold yet. */
export function dictOf(entries: Iterable<readonly [string, Value]>): DictObject {
  const dict = new DictObject();
  for (const [name, value] of entries) enter(dict, str(name), value, { position: { line: 0, column: 0 } });
  return dict;
}

export const keysOf = ({ cells, keys }: DictObject): readonly Value[] => [...cells.keys()].map((key) => keys.get(key)!);

export const entriesOf = ({ cells, keys }: DictObject): readonly (readonly [Value, Value])[] =>
  [...cells].map(([key, value]) => [keys.get(key)!, value]);
