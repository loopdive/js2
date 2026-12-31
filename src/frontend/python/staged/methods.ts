// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The methods of Python's own types. */
import { refuse } from "../diagnostics.js";
import { RANDOM_MODULE } from "../library.js";
import type { Node } from "../syntax.js";
import type { ByteArray } from "./buffers.js";
import { ARRAY_METHODS, HEX_METHOD, JOIN_METHOD, VIEW_METHODS } from "./buffer-methods.js";
import { chosen } from "./branches.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { enter, enterAll, keyName, memberName, missingKey } from "./dicts.js";
import { hasKey, itemOf } from "./items.js";
import { gathered, nextItem } from "./iteration.js";
import { COUNT, elementOf, INDEX, itemsOf, LIST_METHODS, readExpression } from "./lists.js";
import { comparison, isKnownTrue, negation, truth } from "./operators.js";
import { accepts, checkArguments, type MethodOf, type Signature, takes } from "./signatures.js";
import { textMethod } from "./text-methods.js";
import { filled, joined, percentFormatted } from "./text.js";
import {
  type Arguments,
  Cells,
  bool,
  DictObject,
  int,
  type IteratorObject,
  isNumber,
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

const text = (value: Value | undefined, at: Node): string =>
  value?.kind === "str" ? value.value : refuse("only a text known at compile time is supported here", at);

/** What Python takes for white space, which is not quite JavaScript's `\s`. */
const SPACE = "[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+";
const SPACES = new RegExp(SPACE);
const EDGES = new RegExp(`^${SPACE}|${SPACE}$`, "g");

type TextMethods = Readonly<Record<string, Signature<MethodOf<Extract<Scalar, { kind: "str" }>>>>>;

function textCodec(method: "encode" | "decode"): Signature<MethodOf<Value>> {
  return takes(
    [0, 2],
    (run, self, args, at, keywords) => {
      const codecs = run.importModule("_codecs", at);
      const result = run.callMethod(codecs, "_text_" + method, [self, ...args], at, keywords);
      if (result.kind !== (method === "encode" ? "bytes" : "str"))
        return refuse("a text codec must convert between str and bytes", at);
      return result;
    },
    "encoding",
    "errors",
  );
}

const TEXT: TextMethods = {
  encode: textCodec("encode"),
  "%": takes(1, (run, self, [values], at) => percentFormatted(run, self.value, values!, at)),
  format: takes(
    [0, Infinity],
    (run, { value }, args, at, keywords) => filled(run, value, { values: args, keywords }, at),
    "**",
  ),
  join: takes(1, (run, separator, [values], at) => {
    if (isNumber(values!) || values!.kind === "none") raise("TypeError", "can only join an iterable", at);
    // Python joins a set in its order.
    const all = gathered(run, values!, at, true);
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

const view = (name: string, pick: View["pick"]): Signature<MethodOf<DictObject>> =>
  takes(0, (_, self) => ({ kind: "view", name, of: self, pick }));

/** Dicts and sets use the same table. Mutations go through the heap so evaluation can undo them. */
const TABLE: Readonly<Record<string, Signature<MethodOf<DictObject>>>> = {
  copy: takes(0, (run, self, _, at) => copyOf(run, self, at)),
  clear: takes(0, (run, { cells }) => {
    for (const name of [...cells.keys()]) run.heap.delete(cells, name);
    return NONE;
  }),
};

const DICT: typeof TABLE = {
  ...TABLE,
  items: view("dict_items", (key, value) => tuple([key, value])),
  keys: view("dict_keys", (key) => key),
  values: view("dict_values", (_, value) => value),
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

function drop(run: Evaluator, set: DictObject, value: Value, at: Node, required: boolean): Value {
  const name = memberName(value, at);
  if (!set.cells.has(name)) return required ? missingKey(run, value, at) : NONE;
  // The table of a set has eight places at least.
  if (value.kind !== "int" || value.value < 0 || value.value > 7) set.hadLarge = true;
  run.heap.delete(set.cells, name);
  return NONE;
}

const CONTAINS: Signature<MethodOf<DictObject>> = takes(1, (run, self, [key], at) =>
  comparison(run, "in", key!, self, at),
);

const FROZEN: typeof TABLE = { __contains__: CONTAINS, copy: takes(0, (_, self) => self) };

const SET: typeof TABLE = {
  ...TABLE,
  __contains__: CONTAINS,
  add: takes(1, (run, self, [value], at) => {
    enter(self, value!, NONE, at, run.heap);
    return NONE;
  }),
  discard: takes(1, (run, self, [value], at) => drop(run, self, value!, at, false)),
  remove: takes(1, (run, self, [value], at) => drop(run, self, value!, at, true)),
};

const INT: Readonly<Record<string, Signature<MethodOf<Scalar>>>> = {
  bit_length: takes(0, ({ residual }, self) =>
    self.kind === "dynamic"
      ? residual.hold("int", residual.callIn(RANDOM_MODULE, "bit_length", [residual.of(self)]))
      : int(Number(self.value) && BigInt(Math.abs(Number(self.value))).toString(2).length),
  ),
};

const BYTES: Readonly<Record<string, Signature<MethodOf<ByteArray | Extract<Value, { kind: "bytes" }>>>>> = {
  decode: textCodec("decode"),
  startswith: takes(1, (_, self, [prefix], at) =>
    prefix?.kind === "bytes" || prefix?.kind === "bytearray"
      ? bool(self.value.startsWith(prefix.value))
      : refuse("bytes.startswith needs a bytes prefix here", at),
  ),
  hex: HEX_METHOD,
  join: JOIN_METHOD,
};

const METHODS: Readonly<Partial<Record<Value["kind"], Readonly<Record<string, Signature<MethodOf<never>>>>>>> = {
  bytes: BYTES,
  bytearray: { ...BYTES, ...ARRAY_METHODS },
  memoryview: VIEW_METHODS,
  str: { ...TEXT, ...PLAIN_TEXT },
  list: LIST_METHODS,
  tuple: { count: COUNT, index: INDEX },
  iterator: { __next__: takes<MethodOf<IteratorObject>>(0, (run, self, _, at) => nextItem(run, self, at)) },
  dict: DICT,
  set: SET,
  frozenset: FROZEN,
};

const isPlain = (signature: Signature<unknown>, args: Arguments): boolean =>
  accepts(signature, args) && args.values.every((value) => value.kind === "str" && value.value !== "");

function methodsOf(self: Value): Readonly<Record<string, Signature<MethodOf<never>>>> | undefined {
  if (typeName(self) === "int") return INT;
  return self.kind === "dict" && self.attributes ? { ...DICT, ...ORDERED } : METHODS[self.kind];
}

export function methodOfBuiltin(run: Evaluator, self: Value, name: string): Value | undefined {
  const methods = methodsOf(self);
  if (!methods || !Object.hasOwn(methods, name)) return self.kind === "str" ? textMethod(run, self, name) : undefined;
  const signature = methods[name] as Signature<MethodOf<Value>>;
  const call = (args: Arguments, at: Node): Value => {
    if (self.kind === "str" && Object.hasOwn(PLAIN_TEXT, name) && !isPlain(signature, args))
      return textMethod(run, self, name)!.call(args, at);
    checkArguments(name, signature, args, at);
    return signature.call(run, self, args.values, at, args.keywords);
  };
  return { kind: "builtin", name, call, self };
}
