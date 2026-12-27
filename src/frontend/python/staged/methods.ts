// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The methods of Python's own types. */
import { refuse } from "../diagnostics.js";
import { RANDOM_MODULE } from "../library.js";
import type { Node } from "../syntax.js";
import { chosen } from "./branches.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { enter, enterAll, keyName, missingKey } from "./dicts.js";
import { hasKey, itemOf } from "./items.js";
import { gathered } from "./iteration.js";
import { elementOf, INDEX, itemsOf, LIST_METHODS, readExpression } from "./lists.js";
import { isKnownTrue, negation, truth } from "./operators.js";
import { checkArguments, type MethodOf, type Signature, takes } from "./signatures.js";
import { filled, joined, percentFormatted } from "./text.js";
import {
  type Arguments,
  Cells,
  bool,
  DictObject,
  int,
  ListObject,
  NONE,
  type Scalar,
  str,
  tuple,
  type Tuple,
  typeName,
  type Value,
} from "./values.js";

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
  isdigit: takes(0, (_, { value }) => bool(/^\p{Nd}+$/u.test(value))),
  partition: takes(1, (_, { value }, [separator], at) => {
    const by = separatorOf(separator, at);
    const index = value.indexOf(by);
    return tuple((index < 0 ? [value, "", ""] : partedAt(value, index, by)).map(str));
  }),
  rpartition: takes(1, (_, { value }, [separator], at) => {
    const by = separatorOf(separator, at);
    const index = value.lastIndexOf(by);
    return tuple((index < 0 ? ["", "", value] : partedAt(value, index, by)).map(str));
  }),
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
  join: takes(1, (run, separator, [values], at) => {
    // Python joins a set in its order.
    const all = values!.kind === "set" ? tuple(run.iterate(values!, at)) : gathered(run, values!, at);
    if (all.kind === "list" && !all.known) return joinedLater(run, separator, all, at);
    const texts = itemsOf(all, at).map((item, index) =>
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

const partedAt = (value: string, index: number, separator: string): readonly string[] => [
  value.slice(0, index),
  separator,
  value.slice(index + separator.length),
];

const separatorOf = (value: Value | undefined, at: Node): string =>
  text(value, at) || raise("ValueError", "empty separator", at);

/** The residual program joins the texts of its list. */
function joinedLater(run: Evaluator, separator: Scalar, list: ListObject, at: Node): Value {
  const { residual } = run;
  const element = elementOf(list)!;
  if (element === "str")
    return residual.hold("str", residual.callMethod(residual.of(separator), "join", [readExpression(run, list, at)]));
  const isEmpty = negation(run, truth(run, list, at));
  run.assert(isEmpty, "TypeError", str(`sequence item 0: expected str instance, ${element} found`), at);
  return str("");
}

const view = (name: string, read: (self: DictObject) => readonly Value[]): Signature<MethodOf<DictObject>> =>
  takes(0, (_, self) => ({ kind: "view", name, of: self, read: () => read(self) }));

const DICT: Readonly<Record<string, Signature<MethodOf<DictObject>>>> = {
  items: view("dict_items", (self) => self.entries().map(tuple)),
  keys: view("dict_keys", (self) => self.inOrder()),
  values: view("dict_values", ({ cells }) => [...cells.values()]),
  get: takes([1, 2], (run, self, [key, otherwise = NONE], at) => {
    if (key!.kind !== "dynamic") return self.cells.get(keyName(key!, at)) ?? otherwise;
    const [isThere, value] = [hasKey(run, self, key!, at), () => itemOf(run, self, key!, at)];
    return chosen(run, isThere, value, () => otherwise, at);
  }),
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

const INT: Readonly<Record<string, Signature<MethodOf<Scalar>>>> = {
  bit_length: takes(0, ({ residual }, self) =>
    self.kind === "dynamic"
      ? residual.hold("int", residual.callIn(RANDOM_MODULE, "bit_length", [residual.of(self)]))
      : int(Number(self.value) && BigInt(Math.abs(Number(self.value))).toString(2).length),
  ),
};

const METHODS: Readonly<Partial<Record<Value["kind"], Readonly<Record<string, Signature<MethodOf<never>>>>>>> = {
  str: TEXT,
  list: { ...LIST_METHODS, index: INDEX },
  tuple: { index: INDEX },
  dict: DICT,
  set: SET,
};

function methodsOf(self: Value): Readonly<Record<string, Signature<MethodOf<never>>>> | undefined {
  if (typeName(self) === "int") return INT;
  return self.kind === "dict" && self.attributes ? { ...DICT, ...ORDERED } : METHODS[self.kind];
}

export function methodOfBuiltin(run: Evaluator, self: Value, name: string): Value | undefined {
  const methods = methodsOf(self);
  if (!methods || !Object.hasOwn(methods, name)) return undefined;
  const signature = methods[name] as Signature<MethodOf<Value>>;
  const call = (args: Arguments, at: Node): Value => {
    checkArguments(name, signature, args, at);
    return signature.call(run, self, args.values, at, args.keywords);
  };
  return { kind: "builtin", name, call };
}
