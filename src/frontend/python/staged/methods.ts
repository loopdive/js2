// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The methods of Python's own types. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { keyName } from "./functions.js";
import { overAll } from "./loops.js";
import { calculated } from "./scalars.js";
import { joined, percentFormatted } from "./text.js";
import {
  type Arguments,
  Cells,
  bool,
  type DictObject,
  type Dynamic,
  ListObject,
  NONE,
  type Scalar,
  str,
  tuple,
  typeName,
  type Value,
} from "./values.js";

type MethodOf<T> = (run: Evaluator, self: T, args: readonly Value[], at: Node) => Value;

const text = (value: Value | undefined, at: Node): string =>
  value?.kind === "str" ? value.value : refuse("only a text known at compile time is supported here", at);

const oneOf = (value: Value | undefined, at: Node, holds: (each: string) => boolean): Value =>
  bool(value?.kind === "tuple" ? value.items.some((item) => holds(text(item, at))) : holds(text(value, at)));

const TEXT: Readonly<Record<string, MethodOf<Extract<Scalar, { kind: "str" }>>>> = {
  "%": (run, self, [values], at) => percentFormatted(run, self.value, values!, at),
  endswith: (_, { value }, [end], at) => oneOf(end, at, (each) => value.endsWith(each)),
  startswith: (_, { value }, [start], at) => oneOf(start, at, (each) => value.startsWith(each)),
  lower: (_, { value }) => str(value.toLowerCase()),
  upper: (_, { value }) => str(value.toUpperCase()),
  strip: (_, { value }) => str(value.trim()),
  replace: (_, { value }, [old, next], at) => str(value.replaceAll(text(old, at), () => text(next, at))),
  split: (_, { value }, [separator], at) =>
    new ListObject((separator ? value.split(text(separator, at)) : value.trim().split(/\s+/)).map(str)),
  join: (run, separator, [items], at) => {
    if (items?.kind === "dynamic") return joinedLater(run, separator, items, at);
    const texts = run
      .iterate(items!, at)
      .map((item) =>
        typeName(item) === "str"
          ? (item as Scalar)
          : raise("TypeError", `expected str instance, ${typeName(item)} found`, at),
      );
    return joined(
      run,
      texts.flatMap((item, index) => (index ? [separator, item] : [item])),
    );
  },
};

/** The texts of a list of the residual program, one behind the other. */
function joinedLater(run: Evaluator, separator: Scalar, items: Dynamic, at: Node): Value {
  if (separator.kind !== "str" || separator.value) refuse("join with a separator is not supported for this list", at);
  const all = new Cells([["all", str("")]]);
  overAll(run, items, at, (item) =>
    run.heap.set(all, "all", calculated(run.residual, "+", all.get("all")!, item, at)!),
  );
  return all.get("all")!;
}

const LIST: Readonly<Record<string, MethodOf<ListObject>>> = {
  append: (run, self, [value]) => {
    run.heap.set(self.cells, "items", tuple([...self.items, value!]));
    return NONE;
  },
  extend: (run, self, [values], at) => {
    run.heap.set(self.cells, "items", tuple([...self.items, ...run.iterate(values!, at)]));
    return NONE;
  },
};

const entriesOf = ({ cells, keys }: DictObject): readonly (readonly [Value, Value])[] =>
  [...cells].map(([key, value]) => [keys.get(key)!, value]);

const DICT: Readonly<Record<string, MethodOf<DictObject>>> = {
  items: (_, self) => tuple(entriesOf(self).map(tuple)),
  keys: (_, self) => new ListObject(entriesOf(self).map(([key]) => key)),
  values: (_, self) => new ListObject(entriesOf(self).map(([, value]) => value)),
  get: (_, { cells }, [key, otherwise = NONE], at) => cells.get(keyName(key!, at)) ?? otherwise,
  pop: (run, { cells }, [key, otherwise], at) => {
    const name = keyName(key!, at);
    const found = cells.get(name) ?? otherwise ?? raise("KeyError", name, at);
    if (cells.has(name)) run.heap.delete(cells, name);
    return found;
  },
  add: (run, self, [value], at) => {
    const name = keyName(value!, at);
    self.keys.set(name, value!);
    if (!self.cells.has(name)) run.heap.set(self.cells, name, NONE);
    return NONE;
  },
};

const METHODS: Readonly<Partial<Record<Value["kind"], Readonly<Record<string, MethodOf<never>>>>>> = {
  str: TEXT,
  list: LIST,
  dict: DICT,
  set: DICT,
};

export function methodOfBuiltin(run: Evaluator, self: Value, name: string): Value | undefined {
  const methods = METHODS[self.kind];
  if (!methods || !Object.hasOwn(methods, name)) return undefined;
  const method = methods[name] as MethodOf<Value>;
  return { kind: "builtin", name, call: ({ values }: Arguments, at) => method(run, self, values, at) };
}
