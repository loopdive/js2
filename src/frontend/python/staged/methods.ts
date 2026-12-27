// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The methods of Python's own types. */
import { refuse } from "../diagnostics.js";
import { RANDOM_MODULE } from "../library.js";
import type { Node } from "../syntax.js";
import { chosen } from "./branches.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { enter, entriesOf, keyName, keysOf, missingKey } from "./dicts.js";
import { hasKey, itemOf } from "./items.js";
import { gathered } from "./iteration.js";
import { INDEX, itemsOf, LIST_METHODS } from "./lists.js";
import { checkArguments, type Signature, takes } from "./signatures.js";
import { joined, percentFormatted } from "./text.js";
import {
  type Arguments,
  Cells,
  bool,
  type DictObject,
  int,
  type LaterList,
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
  upper: takes(0, (_, { value }) => str(value.toUpperCase())),
  strip: takes(0, (_, { value }) => str(value.replace(EDGES, ""))),
  replace: takes(2, (_, { value }, [old, next], at) => str(value.replaceAll(text(old, at), () => text(next, at)))),
  split: takes([0, 1], (_, { value }, [separator = NONE], at) => {
    if (separator.kind === "none") return new ListObject(value.split(SPACES).filter(Boolean).map(str));
    const by = text(separator, at) || raise("ValueError", "empty separator", at);
    return new ListObject(value.split(by).map(str));
  }),
  join: takes(1, (run, separator, [values], at) => {
    // Python joins a set in its order.
    const all = values!.kind === "set" ? tuple(run.iterate(values!, at)) : gathered(run, values!, at);
    if (all.kind === "list" && !all.known) return joinedLater(run, separator, all.content as LaterList, at);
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

/** The residual program joins the texts of its list. */
function joinedLater({ residual }: Evaluator, separator: Scalar, { element, name }: LaterList, at: Node): Value {
  if (element !== "str") raise("TypeError", `sequence item 0: expected str instance, ${element} found`, at);
  const callee = residual.make({ kind: "attribute", object: residual.of(separator), name: "join" });
  return residual.hold("str", residual.make({ kind: "call", callee, args: [residual.name(name)], keywords: [] }));
}

const view = (name: string, read: (self: DictObject) => readonly Value[]): Signature<MethodOf<DictObject>> =>
  takes(0, (_, self) => ({ kind: "view", name, of: self, read: () => read(self) }));

const DICT: Readonly<Record<string, Signature<MethodOf<DictObject>>>> = {
  items: view("dict_items", (self) => entriesOf(self).map(tuple)),
  keys: view("dict_keys", keysOf),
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
};

const SET: Readonly<Record<string, Signature<MethodOf<DictObject>>>> = {
  add: takes(1, (run, self, [value], at) => {
    enter(self, value!, NONE, at, run.heap);
    return NONE;
  }),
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

export function methodOfBuiltin(run: Evaluator, self: Value, name: string): Value | undefined {
  const methods = typeName(self) === "int" ? INT : METHODS[self.kind];
  if (!methods || !Object.hasOwn(methods, name)) return undefined;
  const signature = methods[name] as Signature<MethodOf<Value>>;
  const call = (args: Arguments, at: Node): Value => {
    checkArguments(name, signature, args, at);
    return signature.call(run, self, args.values, at, args.keywords);
  };
  return { kind: "builtin", name, call };
}
