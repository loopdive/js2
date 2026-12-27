// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The methods of Python's own types. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { enter, enterAll, keyName, missingKey } from "./dicts.js";
import { position } from "./items.js";
import { overAll } from "./loops.js";
import { comparison, isKnownTrue } from "./operators.js";
import { calculated } from "./scalars.js";
import { accepts, checkArguments, type Signature, takes } from "./signatures.js";
import { textMethod } from "./text-methods.js";
import { filled, joined, percentFormatted, reprOf } from "./text.js";
import {
  type Arguments,
  Cells,
  bool,
  type Builtin,
  DictObject,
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

type MethodOf<T> = (
  run: Evaluator,
  self: T,
  args: readonly Value[],
  at: Node,
  keywords: Arguments["keywords"],
) => Value;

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
  format: takes(
    [0, Infinity],
    (run, { value }, args, at, keywords) => filled(run, value, { values: args, keywords }, at),
    "**",
  ),
  upper: takes(0, (_, { value }) => str(value.toUpperCase())),
  strip: takes(0, (_, { value }) => str(value.replace(EDGES, ""))),
  replace: takes(2, (_, { value }, [old, next], at) => str(value.replaceAll(text(old, at), () => text(next, at)))),
  split: takes(
    [0, 2],
    (_, { value }, [separator = NONE, limit = int(-1)], at, keywords) => {
      const most = keywords.get("maxsplit") ?? limit;
      if (most.kind !== "int") return refuse("split() with this number of parts is not supported", at);
      const parts =
        separator.kind === "none" ? value.split(SPACES).filter(Boolean) : value.split(separatorOf(separator, at));
      if (most.value < 0 || parts.length <= most.value) return new ListObject(parts.map(str));
      if (separator.kind === "none") return refuse("split() at white space into so many parts is not supported", at);
      const rest = parts.slice(most.value).join(separatorOf(separator, at));
      return new ListObject([...parts.slice(0, most.value), rest].map(str));
    },
    "maxsplit",
  ),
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

const separatorOf = (value: Value | undefined, at: Node): string =>
  text(value, at) || raise("ValueError", "empty separator", at);

/** The texts of a list of the residual program, one behind the other. */
function joinedLater(run: Evaluator, separator: Scalar, items: Dynamic, at: Node): Value {
  if (separator.kind !== "str" || separator.value) refuse("join with a separator is not supported for this list", at);
  const all = new Cells([["all", str("")]]);
  overAll(run, items, at, (item) =>
    run.heap.set(all, "all", calculated(run.residual, "+", all.get("all")!, item, at)!),
  );
  return all.get("all")!;
}

const LIST: Readonly<Record<string, Signature<MethodOf<ListObject>>>> = {
  append: takes(1, (run, self, [value]) => {
    run.heap.change(self, (items) => items.push(value!));
    return NONE;
  }),
  extend: takes(1, (run, self, [values], at) => {
    const added = run.iterate(values!, at);
    run.heap.change(self, (items) => {
      for (const value of added) items.push(value);
    });
    return NONE;
  }),
  insert: takes(2, (run, self, [index, value], at) => {
    if (index?.kind !== "int") return refuse("insert() at this place is not supported", at);
    run.heap.change(self, (items) => items.splice(index.value, 0, value!));
    return NONE;
  }),
  pop: takes([0, 1], (run, self, [index = int(-1)], at) => {
    if (!self.items.length) raise("IndexError", "pop from empty list", at);
    const place = position(index, self.items.length, "pop", at);
    const found = self.items[place]!;
    run.heap.change(self, (items) => items.splice(place, 1));
    return found;
  }),
  remove: takes(1, (run, self, [value], at) => {
    const place = placeOf(run, self, value!, at);
    if (place < 0) raise("ValueError", "list.remove(x): x not in list", at);
    run.heap.change(self, (items) => items.splice(place, 1));
    return NONE;
  }),
  clear: takes(0, (run, self) => {
    run.heap.change(self, (items) => items.splice(0));
    return NONE;
  }),
  copy: takes(0, (_, self) => new ListObject([...self.items])),
  reverse: takes(0, (run, self) => {
    run.heap.change(self, (items) => items.reverse());
    return NONE;
  }),
  sort: takes(
    0,
    (run, self, _, at, keywords) => {
      const sorted = run.iterate(run.call(run.builtins.get("sorted")!, { values: [self], keywords }, at), at);
      run.heap.change(self, (items) => sorted.forEach((value, place) => (items[place] = value)));
      return NONE;
    },
    "key",
    "reverse",
  ),
};

const placeOf = (run: Evaluator, { items }: ListObject | Tuple, value: Value, at: Node): number =>
  items.findIndex((item) => item === value || isKnownTrue(run, comparison(run, "==", item, value, at), at));

const SEQUENCE: Readonly<Record<string, Signature<MethodOf<ListObject | Tuple>>>> = {
  index: takes(1, (run, self, [value], at) => {
    const index = placeOf(run, self, value!, at);
    if (index >= 0) return int(index);
    if (self.kind === "tuple") return raise("ValueError", "tuple.index(x): x not in tuple", at);
    return run.raiseText("ValueError", joined(run, [reprOf(run, value!, at), str(" is not in list")]), at);
  }),
  count: takes(1, (run, { items }, [value], at) =>
    int(items.filter((item) => item === value || isKnownTrue(run, comparison(run, "==", item, value!, at), at)).length),
  ),
};

const view = (name: string, read: (self: DictObject) => readonly Value[]): Signature<MethodOf<DictObject>> =>
  takes(0, (_, self) => ({ kind: "view", name, of: self, read: () => read(self) }));

const DICT: Readonly<Record<string, Signature<MethodOf<DictObject>>>> = {
  items: view("dict_items", (self) => self.entries().map(tuple)),
  keys: view("dict_keys", (self) => self.inOrder()),
  values: view("dict_values", ({ cells }) => [...cells.values()]),
  get: takes([1, 2], (_, { cells }, [key, otherwise = NONE], at) => cells.get(keyName(key!, at)) ?? otherwise),
  pop: takes([1, 2], (run, { cells }, [key, otherwise], at) => {
    const name = keyName(key!, at);
    const found = cells.get(name) ?? otherwise ?? missingKey(run, key!, at);
    if (cells.has(name)) run.heap.delete(cells, name);
    return found;
  }),
  setdefault: takes([1, 2], (run, self, [key, otherwise = NONE], at) => {
    const found = self.cells.get(keyName(key!, at));
    if (!found) enter(self, key!, otherwise, at, run.heap);
    return found ?? otherwise;
  }),
  update: takes(
    [0, 1],
    (run, self, [values], at, keywords) => {
      if (values) enterAll(run, self, values, at);
      for (const [name, value] of keywords) enter(self, str(name), value, at, run.heap);
      return NONE;
    },
    "**",
  ),
  copy: takes(0, (run, self, _, at) => copyOf(run, self, at)),
  clear: takes(0, (run, { cells }) => {
    for (const name of [...cells.keys()]) run.heap.delete(cells, name);
    return NONE;
  }),
};

const ORDERED: typeof DICT = {
  move_to_end: takes(
    [1, 2],
    (run, { cells }, [key, last], at, keywords) => {
      const name = keyName(key!, at);
      if (!cells.has(name)) missingKey(run, key!, at);
      const others = [...cells.keys()].filter((other) => other !== name);
      const isLast = isKnownTrue(run, last ?? keywords.get("last") ?? bool(true), at);
      run.heap.reorder(cells, isLast ? [...others, name] : [name, ...others]);
      return NONE;
    },
    "last",
  ),
};

function copyOf(run: Evaluator, self: DictObject, at: Node): DictObject {
  if (self.attributes?.size) refuse("a copy of an OrderedDict with attributes is not supported", at);
  const made = new DictObject(self.kind, undefined, self.attributes && new Cells());
  for (const [key, value] of self.entries()) enter(made, key, value, at, run.heap);
  return made;
}

const SET: Readonly<Record<string, Signature<MethodOf<DictObject>>>> = {
  add: takes(1, (run, self, [value], at) => {
    enter(self, value!, NONE, at, run.heap);
    return NONE;
  }),
  discard: takes(1, (run, { cells }, [value], at) => {
    const name = keyName(value!, at);
    if (cells.has(name)) run.heap.delete(cells, name);
    return NONE;
  }),
  remove: takes(1, (run, { cells }, [value], at) => {
    const name = keyName(value!, at);
    if (!cells.has(name)) missingKey(run, value!, at);
    run.heap.delete(cells, name);
    return NONE;
  }),
  copy: takes(0, (run, self, _, at) => copyOf(run, self, at)),
};

const METHODS: Readonly<Partial<Record<Value["kind"], Readonly<Record<string, Signature<MethodOf<never>>>>>>> = {
  str: TEXT,
  list: { ...SEQUENCE, ...LIST },
  tuple: SEQUENCE,
  dict: DICT,
  set: SET,
};

export function methodOfBuiltin(run: Evaluator, self: Value, name: string): Value | undefined {
  const methods = self.kind === "dict" && self.attributes ? { ...DICT, ...ORDERED } : METHODS[self.kind];
  const inPython = (): Builtin | undefined => (self.kind === "str" ? textMethod(run, self, name) : undefined);
  if (!methods || !Object.hasOwn(methods, name)) return inPython();
  const signature = methods[name] as Signature<MethodOf<Value>>;
  const call = (args: Arguments, at: Node): Value => {
    const other = accepts(signature, args) ? undefined : inPython();
    if (other) return other.call(args, at);
    checkArguments(name, signature, args, at);
    return signature.call(run, self, args.values, at, args.keywords);
  };
  return { kind: "builtin", name, call };
}
