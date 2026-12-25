// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How the arguments of a call reach the parameters. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import { type Arguments, Cells, DictObject, type FunctionObject, str, tuple, type Value } from "./values.js";

export function bindArguments({ name, parameters, defaults }: FunctionObject, args: Arguments, at: Node): Cells {
  const cells: Cells = new Cells();
  const keywords = new Map(args.keywords);
  let next = 0;
  for (const { name: parameter, rest } of parameters) {
    if (rest === "*") {
      cells.set(parameter, tuple(args.values.slice(next)));
      next = args.values.length;
    } else if (rest === "**") {
      cells.set(parameter, dictOf(keywords));
      keywords.clear();
    } else {
      const given = next < args.values.length ? args.values[next++] : keywords.get(parameter);
      if (given && given !== keywords.get(parameter) && keywords.has(parameter))
        raise("TypeError", `${name}() got multiple values for argument '${parameter}'`, at);
      keywords.delete(parameter);
      const value = given ?? defaults.get(parameter);
      if (!value) return raise("TypeError", `${name}() missing the argument '${parameter}'`, at);
      cells.set(parameter, value);
    }
  }
  if (next < args.values.length)
    raise("TypeError", `${name}() takes ${next} positional arguments but ${args.values.length} were given`, at);
  const [unknown] = keywords.keys();
  if (unknown !== undefined) raise("TypeError", `${name}() got an unexpected keyword argument '${unknown}'`, at);
  return cells;
}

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
    case "class":
    case "function":
    case "instance":
      return identityOf(key);
    default:
      return refuse(
        `a key of type ${key.kind === "dynamic" ? `${key.type} known only at run time` : key.kind} is not supported`,
        at,
      );
  }
}

const identities = new WeakMap<object, string>();
let identityCount = 0;

function identityOf(object: object): string {
  let found = identities.get(object);
  if (!found) identities.set(object, (found = `object ${identityCount++}`));
  return found;
}

/** A dict that nothing else can hold yet. */
export function dictOf(entries: Iterable<readonly [string, Value]>): DictObject {
  const dict = new DictObject();
  for (const [name, value] of entries) {
    const key = keyName(str(name), { position: { line: 0, column: 0 } });
    dict.keys.set(key, str(name));
    dict.cells.set(key, value);
  }
  return dict;
}
