// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The methods of Python's own types. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { enter, enterAll, keyName, missingKey } from "./dicts.js";
import { position } from "./items.js";
import { valuesOf } from "./iteration.js";
import { overAll } from "./loops.js";
import { isItem, isKnownTrue } from "./operators.js";
import { calculated } from "./scalars.js";
import { accepts, checkArguments, type Signature, takes } from "./signatures.js";
import { textMethod } from "./text-methods.js";
import { filled, joined, percentFormatted, reprOf } from "./text.js";
import {
  type Arguments,
  Cells,
  bool,
  DictObject,
  int,
  type Dynamic,
  isNumber,
  type IteratorObject,
  ListObject,
  NONE,
  type Scalar,
  str,
  tuple,
  type Tuple,
  typeName,
  type Value,
  type View,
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

/** What Python takes for white space, which is not quite JavaScript's `\s`. */
const SPACE = "[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+";
const SPACES = new RegExp(SPACE);
const EDGES = new RegExp(`^${SPACE}|${SPACE}$`, "g");

type TextMethods = Readonly<Record<string, Signature<MethodOf<Extract<Scalar, { kind: "str" }>>>>>;

const TEXT: TextMethods = {
  "%": takes(1, (run, self, [values], at) => percentFormatted(run, self.value, values!, at)),
  format: takes(
    [0, Infinity],
    (run, { value }, args, at, keywords) => filled(run, value, { values: args, keywords }, at),
    "**",
  ),
  join: takes(1, (run, separator, [items], at) => {
    if (items?.kind === "dynamic") return joinedLater(run, separator, items, at);
    if (isNumber(items!) || items!.kind === "none") raise("TypeError", "can only join an iterable", at);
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

/** Short cuts for arguments that are texts with a character at least. The methods in Python do the same for all others. */
const PLAIN_TEXT: TextMethods = {
  endswith: takes(1, (_, { value }, [end], at) => bool(value.endsWith(text(end, at)))),
  startswith: takes(1, (_, { value }, [start], at) => bool(value.startsWith(text(start, at)))),
  lower: takes(0, (_, { value }) => str(value.toLowerCase())),
  upper: takes(0, (_, { value }) => str(value.toUpperCase())),
  strip: takes(0, (_, { value }) => str(value.replace(EDGES, ""))),
  replace: takes(2, (_, { value }, [old, next], at) => str(value.replaceAll(text(old, at), () => text(next, at)))),
  split: takes([0, 1], (_, { value }, [separator], at) => {
    const parts = separator ? value.split(text(separator, at)) : value.split(SPACES).filter(Boolean);
    return new ListObject(parts.map(str));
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

const LIST: Readonly<Record<string, Signature<MethodOf<ListObject>>>> = {
  append: takes(1, (run, self, [value]) => {
    run.heap.change(self, (items) => items.push(value!));
    return NONE;
  }),
  extend: takes(1, (run, self, [values], at) => {
    const add = (added: readonly Value[]): void =>
      run.heap.change(self, (items) => {
        for (const value of added) items.push(value);
      });
    // What an iterator has given before it raises stays.
    if (values!.kind === "iterator") for (const value of valuesOf(values as IteratorObject, at)) add([value]);
    else add(run.iterate(values!, at));
    return NONE;
  }),
  insert: takes(2, (run, self, [index, value], at) => {
    if (index?.kind !== "int") return refuse("insert() at this place is not supported", at);
    run.heap.change(self, (items) => items.splice(index.value, 0, value!));
    return NONE;
  }),
  pop: takes([0, 1], (run, self, [index = int(-1)], at) => {
    if (!self.items.length) raise("IndexError", "pop from empty list", at);
    if (!isNumber(index) || typeName(index) === "float")
      raise("TypeError", `'${typeName(index)}' object cannot be interpreted as an integer`, at);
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
      const before = [...self.items];
      const sorted = run.iterate(run.call(run.builtins.get("sorted")!, { values: [self], keywords }, at), at);
      if (self.items.length !== before.length || before.some((value, place) => value !== self.items[place]))
        raise("ValueError", "list modified during sort", at);
      run.heap.change(self, (items) => sorted.forEach((value, place) => (items[place] = value)));
      return NONE;
    },
    "key",
    "reverse",
  ),
};

/** The comparison can run code that changes the list. */
function placeOf(run: Evaluator, self: ListObject | Tuple, value: Value, at: Node): number {
  for (let place = 0; place < self.items.length; place++)
    if (isKnownTrue(run, isItem(run, self.items[place]!, value, at), at)) return place;
  return -1;
}

const SEQUENCE: Readonly<Record<string, Signature<MethodOf<ListObject | Tuple>>>> = {
  index: takes(1, (run, self, [value], at) => {
    const index = placeOf(run, self, value!, at);
    if (index >= 0) return int(index);
    if (self.kind === "tuple") return raise("ValueError", "tuple.index(x): x not in tuple", at);
    return run.raiseText("ValueError", joined(run, [reprOf(run, value!, at), str(" is not in list")]), at);
  }),
  count: takes(1, (run, self, [value], at) => {
    let count = 0;
    for (let place = 0; place < self.items.length; place++)
      if (isKnownTrue(run, isItem(run, self.items[place]!, value!, at), at)) count++;
    return int(count);
  }),
};

const view = (name: string, pick: View["pick"]): Signature<MethodOf<DictObject>> =>
  takes(0, (_, self) => ({ kind: "view", name, of: self, pick }));

const DICT: Readonly<Record<string, Signature<MethodOf<DictObject>>>> = {
  items: view("dict_items", (key, value) => tuple([key, value])),
  keys: view("dict_keys", (key) => key),
  values: view("dict_values", (_, value) => value),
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

function drop(run: Evaluator, set: DictObject, value: Value, at: Node): void {
  // The table of a set has eight places at least.
  if (value.kind !== "int" || value.value < 0 || value.value > 7) set.hadLarge = true;
  run.heap.delete(set.cells, keyName(value, at));
}

const SET: Readonly<Record<string, Signature<MethodOf<DictObject>>>> = {
  add: takes(1, (run, self, [value], at) => {
    enter(self, value!, NONE, at, run.heap);
    return NONE;
  }),
  discard: takes(1, (run, self, [value], at) => {
    if (self.cells.has(keyName(value!, at))) drop(run, self, value!, at);
    return NONE;
  }),
  remove: takes(1, (run, self, [value], at) => {
    if (!self.cells.has(keyName(value!, at))) missingKey(run, value!, at);
    drop(run, self, value!, at);
    return NONE;
  }),
  copy: takes(0, (run, self, _, at) => copyOf(run, self, at)),
};

const METHODS: Readonly<Partial<Record<Value["kind"], Readonly<Record<string, Signature<MethodOf<never>>>>>>> = {
  str: { ...TEXT, ...PLAIN_TEXT },
  list: { ...SEQUENCE, ...LIST },
  tuple: SEQUENCE,
  dict: DICT,
  set: SET,
};

const isPlain = (signature: Signature<unknown>, args: Arguments): boolean =>
  accepts(signature, args) && args.values.every((value) => value.kind === "str" && value.value !== "");

export function methodOfBuiltin(run: Evaluator, self: Value, name: string): Value | undefined {
  const methods = self.kind === "dict" && self.attributes ? { ...DICT, ...ORDERED } : METHODS[self.kind];
  if (!methods || !Object.hasOwn(methods, name)) return self.kind === "str" ? textMethod(run, self, name) : undefined;
  const signature = methods[name] as Signature<MethodOf<Value>>;
  const call = (args: Arguments, at: Node): Value => {
    if (self.kind === "str" && Object.hasOwn(PLAIN_TEXT, name) && !isPlain(signature, args))
      return textMethod(run, self, name)!.call(args, at);
    checkArguments(name, signature, args, at);
    return signature.call(run, self, args.values, at, args.keywords);
  };
  return { kind: "builtin", name, call };
}
