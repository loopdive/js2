// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The methods of Python's own types. */
import { CASE_METHODS, PREDICATES, mapCase, testText } from "../unicode.js";
import { refuse } from "../diagnostics.js";
import { RANDOM_MODULE } from "../library.js";
import type { Node } from "../syntax.js";
import type { ByteArray } from "./buffers.js";
import { BYTE_PARTS } from "./byte-parts.js";
import { BYTE_SEARCH } from "./byte-methods.js";
import { TRANSLATE } from "./byte-codecs.js";
import { BYTE_ASCII } from "./byte-ascii.js";
import { ARRAY_METHODS, HEX_METHOD, JOIN_METHOD, VIEW_METHODS } from "./buffer-methods.js";
import { chosen } from "./branches.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { allKeysIn, storeKey, enter, enterAll, lookupName, memberName, missingKey, setFrom } from "./dicts.js";
import { hasKey, itemOf } from "./items.js";
import { elementsOf, gathered, iteratorOf, nextItem, valuesOf } from "./iteration.js";
import { COUNT, elementOf, INDEX, itemsOf, LIST_METHODS, readExpression } from "./lists.js";
import { integer } from "./wide-integers.js";
import { exactPlaces, requireIndex } from "./indices.js";
import { comparison, isKnownTrue, negation, searchRange, truth } from "./operators.js";
import { accepts, checkArguments, type MethodOf, type Signature, takes } from "./signatures.js";
import { textMethod } from "./text-methods.js";
import { percentFormatted } from "./percent.js";
import { filled, joined } from "./text.js";
import {
  type Arguments,
  Cells,
  bool,
  DictObject,
  int,
  type IteratorObject,
  isNumber,
  isSet,
  ListObject,
  NONE,
  type Scalar,
  str,
  tuple,
  type Tuple,
  typeName,
  type Range,
  type Slice,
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
  ...Object.fromEntries(
    CASE_METHODS.map((name) => [
      name,
      takes<MethodOf<Extract<Value, { kind: "str" }>>>(0, (_, { value }) => str(mapCase(value, name))),
    ]),
  ),
  ...Object.fromEntries(
    PREDICATES.map((name) => [
      name,
      takes<MethodOf<Extract<Value, { kind: "str" }>>>(0, (_, { value }) => bool(testText(value, name))),
    ]),
  ),
  isascii: takes(0, (_, { value }) => bool(!/[\x80-\uffff]/.test(value))),
  encode: textCodec("encode"),
  "%": takes(1, (run, self, [values], at) => percentFormatted(run, self.value, values!, at)),
  format_map: takes(1, (run, { value }, [mapping], at, keywords) =>
    filled(run, value, { values: [], keywords }, at, (name) => itemOf(run, mapping!, str(name), at)),
  ),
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
    if (key!.kind !== "dynamic") return self.cells.get(lookupName(run, self, key!, at)) ?? otherwise;
    const [isThere, value] = [hasKey(run, self, key!, at), () => itemOf(run, self, key!, at)];
    return chosen(run, isThere, value, () => otherwise, at);
  }),
  popitem: takes(0, (run, self, _, at) => {
    const entry = self.entries().at(-1);
    if (!entry) return raise("KeyError", "popitem(): dictionary is empty", at);
    run.heap.delete(self.cells, [...self.cells.keys()].at(-1)!);
    return tuple([...entry]);
  }),
  pop: takes([1, 2], (run, self, [key, otherwise], at) => {
    const { cells } = self;
    const name = lookupName(run, self, key!, at);
    const found = cells.get(name) ?? otherwise ?? missingKey(run, key!, at);
    if (cells.has(name)) run.heap.delete(cells, name);
    return found;
  }),
  setdefault: takes([1, 2], (run, self, [key, otherwise = NONE], at) => {
    const name = lookupName(run, self, key!, at);
    const found = self.cells.get(name);
    if (!found) storeKey(self, name, key!, otherwise, run);
    return found ?? otherwise;
  }),
  update: takes(
    [0, 1],
    (run, self, [values], at, keywords) => {
      if (values) enterAll(run, self, values, at);
      for (const [name, value] of keywords) enter(self, str(name), value, at, run, true);
      return NONE;
    },
    "**",
  ),
};

const ORDERED: typeof DICT = {
  move_to_end: takes(
    [1, 2],
    (run, self, [key, last], at, keywords) => {
      const { cells } = self;
      const name = lookupName(run, self, key!, at);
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
  const made = new DictObject(
    self.kind,
    undefined,
    self.attributes && new Cells(),
    self.factory && new Cells(self.factory),
  );
  for (const [key, value] of self.entries()) enter(made, key, value, at, run, true);
  return made;
}

function drop(run: Evaluator, set: DictObject, value: Value, at: Node, required: boolean): Value {
  const name = memberName(run, set, value, at);
  if (!set.cells.has(name)) return required ? missingKey(run, value, at) : NONE;
  // A set has at least eight slots. Remember the strongest restriction seen.
  if (value.kind === "int" && value.value >= 0 && value.value < 8) set.deletedKey ??= "small";
  else set.deletedKey = "other";
  run.heap.delete(set.cells, name);
  return NONE;
}

const CONTAINS: Signature<MethodOf<DictObject>> = takes(1, (run, self, [key], at) =>
  comparison(run, "in", key!, self, at),
);

/** These predicates accept any iterable. A failing item leaves the rest untouched. */
function setPredicate(expected: boolean): Signature<MethodOf<DictObject>> {
  return takes(1, (run, self, [source], at) => {
    if (isSet(source!)) return bool(allKeysIn(run, source!, self, at, expected));
    for (const item of valuesOf(iteratorOf(run, source!, at), at)) {
      if (self.cells.has(lookupName(run, self, item, at)) !== expected) return bool(false);
    }
    return bool(true);
  });
}
const SET_OPERATIONS: typeof TABLE = {
  issuperset: setPredicate(true),
  isdisjoint: setPredicate(false),
  issubset: takes(1, (run, self, [source], at) => {
    const other = isSet(source!) ? source! : setFrom(run, "set", [source!], at);
    return bool(allKeysIn(run, self, other, at));
  }),
  __contains__: CONTAINS,
  union: takes([0, Infinity], (run, self, sources, at) =>
    setFrom(run, self.kind === "frozenset" ? "frozenset" : "set", [self, ...sources], at),
  ),
};
const FROZEN: typeof TABLE = { ...SET_OPERATIONS, copy: takes(0, (_, self) => self) };

const SET: typeof TABLE = {
  ...TABLE,
  ...SET_OPERATIONS,
  add: takes(1, (run, self, [value], at) => {
    enter(self, value!, NONE, at, run, true);
    return NONE;
  }),
  pop: takes(0, (run, self, _, at) => {
    const first = elementsOf(self, at)[0];
    if (!first) return raise("KeyError", "pop from an empty set", at);
    drop(run, self, first, at, true);
    return first;
  }),
  discard: takes(1, (run, self, [value], at) => drop(run, self, value!, at, false)),
  remove: takes(1, (run, self, [value], at) => drop(run, self, value!, at, true)),
};

type Integer = Scalar | Extract<Value, { kind: "wide" }>;
const INT: Readonly<Record<string, Signature<MethodOf<Integer>>>> = {
  is_integer: takes(0, () => bool(true)),
  bit_count: takes(0, (_, self, __, at) => {
    if (self.kind === "dynamic") return refuse("bit_count() needs a known integer", at);
    let count = 0;
    for (const bit of BigInt(self.value).toString(2)) if (bit === "1") count++;
    return int(count);
  }),
  __index__: takes(0, (_, self) => self),
  bit_length: takes(0, ({ residual }, self) =>
    self.kind === "dynamic"
      ? residual.hold("int", residual.callIn(RANDOM_MODULE, "bit_length", [residual.of(self)]))
      : int(self.value ? BigInt(self.value).toString(2).replace(/^-/, "").length : 0),
  ),
};

const BYTES: Readonly<Record<string, Signature<MethodOf<ByteArray | Extract<Value, { kind: "bytes" }>>>>> = {
  decode: textCodec("decode"),
  ...BYTE_ASCII,
  translate: TRANSLATE,
  ...BYTE_SEARCH,
  ...BYTE_PARTS,
  hex: HEX_METHOD,
  join: JOIN_METHOD,
};

function rangeMethod(name: "index" | "count"): Signature<MethodOf<Range>> {
  return takes(
    [0, Infinity],
    (run, self, args, at, keywords) => {
      if (keywords.size) return raise("TypeError", `range.${name}() takes no keyword arguments`, at);
      if (args.length !== 1)
        return raise("TypeError", `range.${name}() takes exactly one argument (${args.length} given)`, at);
      return integer(searchRange(run, self, args[0]!, name, at));
    },
    "**",
  );
}

const METHODS: Readonly<Partial<Record<Value["kind"], Readonly<Record<string, Signature<MethodOf<never>>>>>>> = {
  bool: {
    ...INT,
    __index__: takes<MethodOf<Extract<Value, { kind: "bool" }>>>(0, (_, self) => int(Number(self.value))),
  },
  bytes: BYTES,
  bytearray: { ...BYTES, ...ARRAY_METHODS },
  memoryview: VIEW_METHODS,
  range: { count: rangeMethod("count"), index: rangeMethod("index") },
  slice: {
    indices: takes<MethodOf<Slice>>(1, (run, self, [length], at) => {
      const n = requireIndex(run, length!, at);
      if (n.kind === "dynamic") return refuse("slice.indices() needs a known length", at);
      return tuple(exactPlaces(run, self, BigInt(n.value), at).map(integer));
    }),
  },
  str: { ...TEXT, ...PLAIN_TEXT },
  // Sequence methods also depend on item lookup. Read their bindings after module initialization.
  get list() {
    return LIST_METHODS;
  },
  get tuple() {
    return { count: COUNT, index: INDEX };
  },
  iterator: {
    __iter__: takes<MethodOf<IteratorObject>>(0, (_, self) => self),
    __next__: takes<MethodOf<IteratorObject>>(0, (run, self, _, at) => nextItem(run, self, at)),
  },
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

/** A descriptor fetched through the type takes its receiver explicitly. */
export function unboundMethod(
  run: Evaluator,
  type: "list" | "bytes" | "bytearray" | "range" | "slice",
  name: string,
): Value | undefined {
  if (Object.hasOwn(METHODS[type]!, name)) return methodDescriptor(run, type, name);
}

/** String methods include the Python definitions used for general arguments. */
export function unboundText(run: Evaluator, name: string): Value | undefined {
  if (Object.hasOwn(METHODS.str!, name) || (!name.startsWith("_") && run.textMethods().get(name)?.kind === "function"))
    return methodDescriptor(run, "str", name);
}

function methodDescriptor(run: Evaluator, type: string, name: string): Value {
  return {
    kind: "builtin",
    name,
    call: ({ values: [self, ...args], keywords }, at) => {
      if (!self) return raise("TypeError", "unbound method " + type + "." + name + "() needs an argument", at);
      const target = self.kind === "instance" ? (self.sequenceValue ?? self.container ?? self.scalarValue) : self;
      if (target?.kind !== type)
        return raise(
          "TypeError",
          "descriptor '" + name + "' for '" + type + "' objects doesn't apply to a '" + typeName(self) + "' object",
          at,
        );
      // Bound and unbound calls must agree on validation and text dispatch.
      return run.call(methodOfBuiltin(run, target, name)!, { values: args, keywords }, at);
    },
  };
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
