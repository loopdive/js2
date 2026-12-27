// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The methods of Python's own types. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { enter, entriesOf, keyName, keysOf, missingKey } from "./dicts.js";
import { overAll } from "./loops.js";
import { comparison, isKnownTrue } from "./operators.js";
import { calculated } from "./scalars.js";
import { checkArguments, type Signature, takes } from "./signatures.js";
import { joined, percentFormatted } from "./text.js";
import {
  type Arguments,
  Cells,
  bool,
  type DictObject,
  int,
  type Dynamic,
  ListObject,
  NONE,
  type Scalar,
  str,
  tuple,
  type Tuple,
  typeName,
  type Value,
} from "./values.js";

type MethodOf<T> = (run: Evaluator, self: T, args: readonly Value[], at: Node) => Value;

const text = (value: Value | undefined, at: Node): string =>
  value?.kind === "str" ? value.value : refuse("only a text known at compile time is supported here", at);

const oneOf = (value: Value | undefined, at: Node, holds: (each: string) => boolean): Value =>
  bool(value?.kind === "tuple" ? value.items.some((item) => holds(text(item, at))) : holds(text(value, at)));

/** What Python takes for white space, which is not quite JavaScript's `\s`. */
const SPACE = "[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+";
const SPACES = new RegExp(SPACE);
const EDGES = new RegExp(`^${SPACE}|${SPACE}$`, "g");

const TEXT: Readonly<Record<string, Signature<MethodOf<Extract<Scalar, { kind: "str" }>>>>> = {
  "%": takes(1, (run, self, [values], at) => percentFormatted(run, self.value, values!, at)),
  endswith: takes(1, (_, { value }, [end], at) => oneOf(end, at, (each) => value.endsWith(each))),
  startswith: takes(1, (_, { value }, [start], at) => oneOf(start, at, (each) => value.startsWith(each))),
  lower: takes(0, (_, { value }) => str(value.toLowerCase())),
  upper: takes(0, (_, { value }) => str(value.toUpperCase())),
  strip: takes(0, (_, { value }) => str(value.replace(EDGES, ""))),
  replace: takes(2, (_, { value }, [old, next], at) => str(value.replaceAll(text(old, at), () => text(next, at)))),
  split: takes([0, 1], (_, { value }, [separator = NONE], at) => {
    if (separator.kind === "none") return new ListObject(value.split(SPACES).filter(Boolean).map(str));
    const by = text(separator, at) || raise("ValueError", "empty separator", at);
    return new ListObject(value.split(by).map(str));
  }),
  join: takes(1, (run, separator, [items], at) => {
    if (items?.kind === "dynamic") return joinedLater(run, separator, items, at);
    const texts = run
      .iterate(items!, at)
      .map((item, index) =>
        typeName(item) === "str"
          ? (item as Scalar)
          : raise("TypeError", `sequence item ${index}: expected str instance, ${typeName(item)} found`, at),
      );
    return joined(
      run,
      texts.flatMap((item, index) => (index ? [separator, item] : [item])),
    );
  }),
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

const placeOf = (run: Evaluator, { items }: ListObject | Tuple, value: Value, at: Node): number =>
  items.findIndex((item) => isKnownTrue(run, comparison(run, "==", item, value, at), at));

const LIST: Readonly<Record<string, Signature<MethodOf<ListObject>>>> = {
  append: takes(1, (run, self, [value]) => {
    run.heap.set(self.cells, "items", tuple([...self.items, value!]));
    return NONE;
  }),
  extend: takes(1, (run, self, [values], at) => {
    run.heap.set(self.cells, "items", tuple([...self.items, ...run.iterate(values!, at)]));
    return NONE;
  }),
  insert: takes(2, (run, self, [place, value], at) => {
    if (place!.kind !== "int") return refuse("only a place known at compile time is supported here", at);
    const items = [...self.items];
    items.splice(place!.value, 0, value!);
    run.heap.set(self.cells, "items", tuple(items));
    return NONE;
  }),
  remove: takes(1, (run, self, [value], at) => {
    const index = placeOf(run, self, value!, at);
    if (index < 0) raise("ValueError", "list.remove(x): x not in list", at);
    run.heap.set(self.cells, "items", tuple(self.items.filter((_, place) => place !== index)));
    return NONE;
  }),
};

const SEQUENCE: Readonly<Record<string, Signature<MethodOf<ListObject | Tuple>>>> = {
  index: takes(1, (run, self, [value], at) => {
    const index = placeOf(run, self, value!, at);
    return index < 0 ? raise("ValueError", `${self.kind}.index(x): x not in ${self.kind}`, at) : int(index);
  }),
};

const view = (name: string, read: (self: DictObject) => readonly Value[]): Signature<MethodOf<DictObject>> =>
  takes(0, (_, self) => ({ kind: "view", name, of: self, read: () => read(self) }));

const DICT: Readonly<Record<string, Signature<MethodOf<DictObject>>>> = {
  items: view("dict_items", (self) => entriesOf(self).map(tuple)),
  keys: view("dict_keys", keysOf),
  values: view("dict_values", ({ cells }) => [...cells.values()]),
  get: takes([1, 2], (_, { cells }, [key, otherwise = NONE], at) => cells.get(keyName(key!, at)) ?? otherwise),
  pop: takes([1, 2], (run, { cells }, [key, otherwise], at) => {
    const name = keyName(key!, at);
    const found = cells.get(name) ?? otherwise ?? missingKey(run, key!, at);
    if (cells.has(name)) run.heap.delete(cells, name);
    return found;
  }),
};

const SET: Readonly<Record<string, Signature<MethodOf<DictObject>>>> = {
  add: takes(1, (run, self, [value], at) => {
    enter(self, value!, NONE, at, run.heap);
    return NONE;
  }),
};

const METHODS: Readonly<Partial<Record<Value["kind"], Readonly<Record<string, Signature<MethodOf<never>>>>>>> = {
  str: TEXT,
  list: { ...SEQUENCE, ...LIST },
  tuple: SEQUENCE,
  dict: DICT,
  set: SET,
};

export function methodOfBuiltin(run: Evaluator, self: Value, name: string): Value | undefined {
  const methods = METHODS[self.kind];
  if (!methods || !Object.hasOwn(methods, name)) return undefined;
  const signature = methods[name] as Signature<MethodOf<Value>>;
  const call = (args: Arguments, at: Node): Value => {
    checkArguments(name, signature, args, at);
    return signature.call(run, self, args.values, at);
  };
  return { kind: "builtin", name, call };
}
