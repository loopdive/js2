// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's built-in functions and the modules of its library that evaluated programs use. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { attributeOf, findAttribute, isInstanceOf, setAttribute } from "./attributes.js";
import { chosen } from "./branches.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { dictOf, keyName } from "./functions.js";
import { both, comparison, lengthOf, negation, operated, truth } from "./operators.js";
import { calledLater, compared, negated } from "./scalars.js";
import { reprOf, textOf } from "./text.js";
import {
  type Arguments,
  bool,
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

/** The first of the values that no other one precedes in the order of `operator`. */
const extreme =
  (operator: "<" | ">"): Call =>
  (run, args, at) =>
    (args.length === 1 ? run.iterate(args[0]!, at) : args).reduce((best, next) =>
      chosen(
        run,
        compared(run.residual, operator, next, best) ?? refuse("only numbers can be compared here", at),
        () => next,
        () => best,
        at,
      ),
    );

const descriptor =
  (role: Descriptor["role"]): Call =>
  (_, [callee]) => ({ kind: "descriptor", role, callee: callee! });

const quantified =
  (stopsAt: boolean): Call =>
  (run, [values], at) => {
    let all: Scalar = bool(true);
    for (const value of run.iterate(values!, at)) {
      const holds = truth(run, value, at);
      all = both(run, all, () => (stopsAt ? negation(run, holds) : holds));
    }
    return stopsAt ? negation(run, all) : all;
  };

const BUILTINS: Readonly<Record<string, Call>> = {
  print: (run, args, at, keywords) => {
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
    return NONE;
  },
  len: (run, [value], at) => lengthOf(run, value!, at),
  range: (_, args, at) => {
    const [start, stop, step] = args.length === 1 ? [int(0), args[0]!] : args;
    for (const bound of args)
      if (typeName(bound) !== "int")
        raise("TypeError", `'${typeName(bound)}' object cannot be interpreted as an integer`, at);
    return { kind: "range", start: start as Scalar, stop: stop as Scalar, step: (step ?? int(1)) as Scalar };
  },
  str: (run, [value = str("")], at) => textOf(run, value, at),
  chr: (_, [value], at) =>
    value?.kind === "int"
      ? str(String.fromCodePoint(value.value))
      : refuse("only a number known at compile time is supported here", at),
  ord: (_, [value], at) => int(name(value, at).codePointAt(0) ?? refuse("ord() takes one character", at)),
  repr: (run, [value], at) => reprOf(run, value!, at),
  int: (run, [value], at) => {
    if (value?.kind === "str") {
      if (!/^\s*[-+]?\d+\s*$/.test(value.value))
        raise("ValueError", `invalid literal for int() with base 10: '${value.value}'`, at);
      return int(Number(value.value));
    }
    const given = number("int()", value, at);
    if (isConstant(given)) return int(Math.trunc(Number(given.value)) + 0);
    return typeName(given) === "int" ? given : calledLater(run.residual, "int", "int", [given]);
  },
  float: (run, [value = int(0)], at) => {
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
  },
  bool: (run, [value], at) => truth(run, value!, at),
  abs: (run, [value], at) => {
    const given = number("abs()", value, at);
    return chosen(
      run,
      compared(run.residual, "<", given, int(0))!,
      () => negated(run.residual, given, at),
      () => given,
      at,
    );
  },
  min: extreme("<"),
  max: extreme(">"),
  sum: (run, [values, start = int(0)], at) =>
    run.iterate(values!, at).reduce<Value>((total, value) => operated(run, "+", total, value, at), start),
  any: quantified(true),
  all: quantified(false),
  list: (run, [values], at) => new ListObject(values ? run.iterate(values, at) : []),
  tuple: (run, [values], at) => tuple(values ? run.iterate(values, at) : []),
  iter: (run, [values], at) => new ListObject(run.iterate(values!, at)),
  sorted: (run, [values], at) =>
    new ListObject(
      [...run.iterate(values!, at)].sort((left, right) => {
        const isBefore = (one: Value, two: Value): boolean => {
          const result = comparison(run, "<", one, two, at);
          return result.kind === "bool"
            ? result.value
            : refuse("sorted() of values known only at run time is not supported", at);
        };
        return isBefore(left, right) ? -1 : isBefore(right, left) ? 1 : 0;
      }),
    ),
  reversed: (run, [values], at) => new ListObject([...run.iterate(values!, at)].reverse()),
  enumerate: (run, [values, start], at) =>
    new ListObject(
      run
        .iterate(values!, at)
        .map((value, index) => tuple([int(index + (start?.kind === "int" ? start.value : 0)), value])),
    ),
  zip: (run, args, at) => {
    const columns = args.map((values) => run.iterate(values, at));
    const length = columns.length ? Math.min(...columns.map((column) => column.length)) : 0;
    return new ListObject(Array.from({ length }, (_, index) => tuple(columns.map((column) => column[index]!))));
  },
  map: (run, [callee, values], at) =>
    new ListObject(
      run.iterate(values!, at).map((value) => run.call(callee!, { values: [value], keywords: new Map() }, at)),
    ),
  dict: (run, [values], at, keywords) => {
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
  set: (run, [values], at) => {
    const set = new DictObject("set");
    for (const value of values ? run.iterate(values, at) : []) {
      set.keys.set(keyName(value, at), value);
      set.cells.set(keyName(value, at), NONE);
    }
    return set;
  },
  slice: (_, args) => {
    const [start = NONE, stop = NONE, step = NONE] = args.length === 1 ? [NONE, args[0]!] : args;
    return { kind: "slice", start, stop, step };
  },
  isinstance: (_, [value, type]) => bool(isInstanceOf(value!, type!)),
  hasattr: (run, [object, attribute], at) => bool(findAttribute(run, object!, name(attribute, at), at) !== undefined),
  getattr: (run, [object, attribute, otherwise], at) =>
    findAttribute(run, object!, name(attribute, at), at) ??
    otherwise ??
    attributeOf(run, object!, name(attribute, at), at),
  setattr: (run, [object, attribute, value], at) => {
    setAttribute(run, object!, name(attribute, at), value!, at);
    return NONE;
  },
  callable: (_, [value]) => bool(["function", "method", "builtin", "class"].includes(value!.kind)),
  type: (_, [value], at) =>
    value?.kind === "instance" ? value.type : refuse(`type() of a ${typeName(value!)} is not supported`, at),
  property: descriptor("property"),
  classmethod: descriptor("classmethod"),
  staticmethod: descriptor("staticmethod"),
  super: (_, __, at) => refuse("super() is only supported in a method", at),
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

const MATH: Readonly<Record<string, Call>> = {
  sqrt: root("sqrt", Math.sqrt, (value) => value >= 0),
  floor: (run, [value], at) => {
    const given = number("math.floor()", value, at);
    return isConstant(given)
      ? int(Math.floor(Number(given.value)))
      : refuse("math.floor() of a value known only at run time is not supported", at);
  },
  ceil: (_, [value], at) => {
    const given = number("math.ceil()", value, at);
    return isConstant(given)
      ? int(Math.ceil(Number(given.value)) + 0)
      : refuse("math.ceil() of a value known only at run time is not supported", at);
  },
};

const bind = (run: () => Evaluator, calls: Readonly<Record<string, Call>>): [string, Value][] =>
  Object.entries(calls).map(([key, call]) => [
    key,
    { kind: "builtin", name: key, call: ({ values, keywords }, at) => call(run(), values, at, keywords) },
  ]);

export const builtins = (run: () => Evaluator): ReadonlyMap<string, Value> => new Map(bind(run, BUILTINS));

export const mathModule = (run: () => Evaluator): Map<string, Value> =>
  new Map([...bind(run, MATH), ["pi", float(Math.PI)], ["e", float(Math.E)], ["inf", float(Infinity)]]);
