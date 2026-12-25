// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's built-in functions and the modules of its library that evaluated programs use. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { attributeOf, attributeIfAny, isInstanceOf, setAttribute } from "./attributes.js";
import { chosen } from "./branches.js";
import { raise } from "./errors.js";
import { type Evaluator, positional } from "./evaluator.js";
import { dictOf, keyName } from "./functions.js";
import { counting, iteratorOf, valuesOf } from "./iteration.js";
import { both, comparison, isKnownTrue, lengthOf, negation, operated, truth } from "./operators.js";
import { calledLater, compared, negated } from "./scalars.js";
import { checkArguments, type Signature, takes } from "./signatures.js";
import { fixed, reprOf, textOf } from "./text.js";
import {
  type Arguments,
  bool,
  type Builtin,
  type Descriptor,
  DictObject,
  float,
  int,
  isConstant,
  isNumber,
  isScalar,
  ListObject,
  NONE,
  type Scalar,
  str,
  tuple,
  typeName,
  type Value,
} from "./values.js";

/** `call` with the evaluator that runs the program. */
type Call = (run: Evaluator, args: readonly Value[], at: Node, keywords: Arguments["keywords"]) => Value;

const name = (value: Value | undefined, at: Node): string =>
  value?.kind === "str" ? value.value : refuse("only a name known at compile time is supported here", at);

const number = (what: string, value: Value | undefined, at: Node): Scalar =>
  value && isNumber(value)
    ? value
    : refuse(`${what} of a ${value ? typeName(value) : "missing value"} is not supported`, at);

const known = (value: Value | undefined, at: Node): Scalar & { readonly value: unknown } =>
  value && isConstant(value) ? value : refuse("only a value known at compile time is supported here", at);

/** The first of the values that no other one precedes in the order of `operator`. */
const extreme = (name: string, operator: "<" | ">"): Signature<Call> =>
  takes(
    [1, Infinity],
    (run, args, at, keywords) => {
      const values = args.length === 1 ? run.iterate(args[0]!, at) : args;
      if (!values.length)
        return keywords.get("default") ?? raise("ValueError", `${name}() iterable argument is empty`, at);
      const keyOf = keyBy(run, keywords, at);
      return values.reduce((best, next) =>
        chosen(
          run,
          truth(run, comparison(run, operator, keyOf(next), keyOf(best), at), at),
          () => next,
          () => best,
          at,
        ),
      );
    },
    "key",
    "default",
  );

/** What `key=` makes of a value that is compared. */
function keyBy(run: Evaluator, keywords: Arguments["keywords"], at: Node): (value: Value) => Value {
  const key = keywords.get("key") ?? NONE;
  if (key.kind === "none") return (value) => value;
  return (value) => run.call(key, positional(value), at);
}

const sorted: Call = (run, [values], at, keywords) => {
  const keyOf = keyBy(run, keywords, at);
  const isReversed = isKnownTrue(run, keywords.get("reverse") ?? bool(false), at);
  const isBefore = (left: Value, right: Value) =>
    isKnownTrue(run, comparison(run, isReversed ? ">" : "<", left, right, at), at);
  const entries = run.iterate(values!, at).map((value) => ({ value, key: keyOf(value) }));
  entries.sort(({ key: left }, { key: right }) => (isBefore(left, right) ? -1 : isBefore(right, left) ? 1 : 0));
  return new ListObject(entries.map(({ value }) => value));
};

const rounded: Call = (_, [value, digits], at) => {
  const given = known(value, at);
  if (given.kind === "str") return raise("TypeError", "type str doesn't define __round__ method", at);
  const places = digits && digits.kind !== "none" ? known(digits, at) : undefined;
  if (places && (places.kind !== "int" || places.value < 0 || places.value > 50))
    return refuse("this number of digits is not supported", at);
  const exact = Number(given.value);
  if (given.kind !== "float") return int(exact);
  if (!Number.isFinite(exact) || Math.abs(exact) > Number.MAX_SAFE_INTEGER)
    return refuse("round() of this number is not supported", at);
  const text = fixed(exact, places ? (places.value as number) : 0);
  return places ? float(Number(text)) : int(Number(text) + 0);
};

const descriptor = (role: Descriptor["role"]): Signature<Call> =>
  takes(1, (_, [callee]) => ({ kind: "descriptor", role, callee: callee! }));

const quantified = (stopsAt: boolean): Signature<Call> =>
  takes(1, (run, [values], at) => {
    let all: Scalar = bool(true);
    for (const value of valuesOf(iteratorOf(run, values!, at), at)) {
      const holds = truth(run, value, at);
      all = both(run, all, () => (stopsAt ? negation(run, holds) : holds));
      if (all.kind === "bool" && !all.value) break;
    }
    return stopsAt ? negation(run, all) : all;
  });

/** What `make` makes of a value of each of `args`, until one of them has none left. */
function overAll(
  run: Evaluator,
  name: string,
  args: readonly Value[],
  at: Node,
  make: (values: readonly Value[], at: Node) => Value,
): Value {
  const iterators = args.map((values) => iteratorOf(run, values, at));
  return counting(run, name, (index, node) => {
    if (index === Infinity || !iterators.length) return undefined;
    const values: Value[] = [];
    for (const iterator of iterators) {
      const value = iterator.next(node);
      if (!value) return undefined;
      values.push(value);
    }
    return make(values, node);
  });
}

const BUILTINS: Readonly<Record<string, Signature<Call>>> = {
  print: takes(
    [0, Infinity],
    (run, args, at, keywords) => {
      const { residual } = run;
      const texts = args.map((value) => residual.of(textOf(run, value, at)));
      const options = [...keywords].flatMap(([key, value]) => {
        if (key === "flush" || (value.kind === "none" && key !== "file")) return [];
        if ((key !== "sep" && key !== "end") || !isScalar(value))
          return refuse(`print with '${key}' is not supported`, at);
        return [{ name: key, value: residual.of(value) }];
      });
      const call = residual.make({ kind: "call", callee: residual.name("print"), args: texts, keywords: options });
      residual.emit({ kind: "expression", value: call });
      residual.effects++;
      return NONE;
    },
    "sep",
    "end",
    "file",
    "flush",
  ),
  len: takes(1, (run, [value], at) => lengthOf(run, value!, at)),
  range: takes([1, 3], (_, args, at) => {
    const [start, stop, step] = args.length === 1 ? [int(0), args[0]!] : args;
    for (const bound of args)
      if (typeName(bound) !== "int")
        raise("TypeError", `'${typeName(bound)}' object cannot be interpreted as an integer`, at);
    if (step && isConstant(step) && !step.value) raise("ValueError", "range() arg 3 must not be zero", at);
    return { kind: "range", start: start as Scalar, stop: stop as Scalar, step: (step ?? int(1)) as Scalar };
  }),
  str: takes([0, 1], (run, [value = str("")], at) => textOf(run, value, at)),
  chr: takes(1, (_, [value], at) =>
    value?.kind === "int"
      ? str(String.fromCodePoint(value.value))
      : refuse("only a number known at compile time is supported here", at),
  ),
  ord: takes(1, (_, [value], at) => int(name(value, at).codePointAt(0) ?? refuse("ord() takes one character", at))),
  repr: takes(1, (run, [value], at) => reprOf(run, value!, at)),
  int: takes([0, 1], (run, [value], at) => {
    if (value?.kind === "str") {
      if (!/^\s*[-+]?\d+\s*$/.test(value.value))
        raise("ValueError", `invalid literal for int() with base 10: '${value.value}'`, at);
      return int(Number(value.value));
    }
    const given = number("int()", value, at);
    if (isConstant(given)) return int(Math.trunc(Number(given.value)) + 0);
    return typeName(given) === "int" ? given : calledLater(run.residual, "int", "int", [given]);
  }),
  float: takes([0, 1], (run, [value = int(0)], at) => {
    if (value.kind === "str") {
      const text = value.value.trim().toLowerCase().replace(/^\+/, "");
      const known = { inf: Infinity, infinity: Infinity, "-inf": -Infinity, "-infinity": -Infinity, nan: NaN }[text];
      if (known === undefined && !(text && Number.isFinite(Number(text))))
        raise("ValueError", `could not convert string to float: '${value.value}'`, at);
      return float(known ?? Number(text));
    }
    const given = number("float()", value, at);
    if (isConstant(given)) return float(Number(given.value));
    return typeName(given) === "float" ? given : calledLater(run.residual, "float", "float", [given]);
  }),
  bool: takes([0, 1], (run, [value], at) => truth(run, value!, at)),
  abs: takes(1, (run, [value], at) => {
    const given = number("abs()", value, at);
    return chosen(
      run,
      compared(run.residual, "<", given, int(0))!,
      () => negated(run.residual, given, at),
      () => given,
      at,
    );
  }),
  min: extreme("min", "<"),
  max: extreme("max", ">"),
  sum: takes(
    [1, 2],
    (run, [values, start], at, keywords) =>
      run
        .iterate(values!, at)
        .reduce<Value>(
          (total, value) => operated(run, "+", total, value, at),
          start ?? keywords.get("start") ?? int(0),
        ),
    "start",
  ),
  any: quantified(true),
  all: quantified(false),
  list: takes([0, 1], (run, [values], at) => new ListObject(values ? run.iterate(values, at) : [])),
  tuple: takes([0, 1], (run, [values], at) => tuple(values ? run.iterate(values, at) : [])),
  iter: takes(1, (run, [values], at) => iteratorOf(run, values!, at)),
  sorted: takes(1, sorted, "key", "reverse"),
  reversed: takes(1, (run, [values], at) => {
    if (values?.kind !== "list" && values?.kind !== "tuple" && values?.kind !== "range")
      return refuse(`reversed() of a ${typeName(values!)} is not supported`, at);
    const items = run.iterate(values, at);
    return counting(run, "reversed", (index) => items[items.length - 1 - index]);
  }),
  enumerate: takes(
    [1, 2],
    (run, [values, second], at, keywords) => {
      const start = second ?? keywords.get("start") ?? int(0);
      if (start.kind !== "int") return refuse("enumerate() from this number is not supported", at);
      const iterator = iteratorOf(run, values!, at);
      return counting(run, "enumerate", (index, node) => {
        const value = index < Infinity && iterator.next(node);
        return value ? tuple([int(start.value + index), value]) : undefined;
      });
    },
    "start",
  ),
  zip: takes([0, Infinity], (run, args, at) => overAll(run, "zip", args, at, tuple)),
  map: takes([2, Infinity], (run, [callee, ...args], at) =>
    overAll(run, "map", args, at, (values, node) => run.call(callee!, positional(...values), node)),
  ),
  dict: takes(
    [0, 1],
    (run, [values], at, keywords) => {
      const dict = dictOf([]);
      if (values?.kind === "dict") {
        for (const [key, value] of values.cells) dict.cells.set(key, value);
        for (const [key, value] of values.keys) dict.keys.set(key, value);
      } else
        for (const entry of values ? run.iterate(values, at) : []) {
          const [key, value] = run.iterate(entry, at);
          dict.keys.set(keyName(key!, at), key!);
          dict.cells.set(keyName(key!, at), value!);
        }
      const named = dictOf(keywords);
      for (const [key, value] of named.cells) dict.cells.set(key, value);
      for (const [key, value] of named.keys) dict.keys.set(key, value);
      return dict;
    },
    "**",
  ),
  set: takes([0, 1], (run, [values], at) => {
    const set = new DictObject("set");
    for (const value of values ? run.iterate(values, at) : []) {
      set.keys.set(keyName(value, at), value);
      set.cells.set(keyName(value, at), NONE);
    }
    return set;
  }),
  slice: takes([1, 3], (_, args) => {
    const [start = NONE, stop = NONE, step = NONE] = args.length === 1 ? [NONE, args[0]!] : args;
    return { kind: "slice", start, stop, step };
  }),
  isinstance: takes(2, (_, [value, type]) => bool(isInstanceOf(value!, type!))),
  hasattr: takes(2, (run, [object, attribute], at) =>
    bool(attributeIfAny(run, object!, name(attribute, at), at) !== undefined),
  ),
  getattr: takes(
    [2, 3],
    (run, [object, attribute, otherwise], at) =>
      attributeIfAny(run, object!, name(attribute, at), at) ??
      otherwise ??
      attributeOf(run, object!, name(attribute, at), at),
  ),
  setattr: takes(3, (run, [object, attribute, value], at) => {
    setAttribute(run, object!, name(attribute, at), value!, at);
    return NONE;
  }),
  callable: takes(1, (_, [value]) => bool(["function", "method", "builtin", "class"].includes(value!.kind))),
  type: takes(1, (_, [value], at) =>
    value?.kind === "instance" ? value.type : refuse(`type() of a ${typeName(value!)} is not supported`, at),
  ),
  property: descriptor("property"),
  classmethod: descriptor("classmethod"),
  staticmethod: descriptor("staticmethod"),
  round: takes([1, 2], rounded, "ndigits"),
  super: takes(0, (_, __, at) => refuse("super() is only supported in a method", at)),
};

const root =
  (what: string, compute: (value: number) => number, holds: (value: number) => boolean): Call =>
  (run, [value], at) => {
    const given = number(`math.${what}()`, value, at);
    if (!isConstant(given))
      return what === "sqrt"
        ? run.residual.hold(
            "float",
            run.residual.make({
              kind: "call",
              callee: run.residual.make({ kind: "attribute", object: run.residual.name("math"), name: "sqrt" }),
              args: [run.residual.of(given)],
              keywords: [],
            }),
          )
        : refuse(`math.${what}() of a value known only at run time is not supported`, at);
    const known = Number(given.value);
    return holds(known) ? float(compute(known)) : raise("ValueError", "math domain error", at);
  };

const MATH: Readonly<Record<string, Signature<Call>>> = {
  sqrt: takes(
    1,
    root("sqrt", Math.sqrt, (value) => !(value < 0)),
  ),
  floor: takes(1, (_, [value], at) => {
    const given = number("math.floor()", value, at);
    return isConstant(given)
      ? int(Math.floor(Number(given.value)))
      : refuse("math.floor() of a value known only at run time is not supported", at);
  }),
  ceil: takes(1, (_, [value], at) => {
    const given = number("math.ceil()", value, at);
    return isConstant(given)
      ? int(Math.ceil(Number(given.value)) + 0)
      : refuse("math.ceil() of a value known only at run time is not supported", at);
  }),
};

const bind = (run: () => Evaluator, calls: Readonly<Record<string, Signature<Call>>>): [string, Value][] =>
  Object.entries(calls).map(([name, signature]) => {
    const call: Builtin["call"] = (args, at) => {
      checkArguments(name, signature, args, at);
      return signature.call(run(), args.values, at, args.keywords);
    };
    return [name, { kind: "builtin", name, call }];
  });

export const builtins = (run: () => Evaluator): ReadonlyMap<string, Value> => new Map(bind(run, BUILTINS));

export const mathModule = (run: () => Evaluator): Map<string, Value> =>
  new Map([...bind(run, MATH), ["pi", float(Math.PI)], ["e", float(Math.E)], ["inf", float(Infinity)]]);
