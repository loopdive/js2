// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's built-in functions and the modules of its library that evaluated programs use. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import {
  attributeOf,
  attributeIfAny,
  deleteAttribute,
  isInstanceOf,
  isSubclassOf,
  setAttribute,
} from "./attributes.js";
import { chosen } from "./branches.js";
import { exact, type NumberConstant, summed, toInteger } from "./arithmetic.js";
import { Ended, raise, Raised } from "./errors.js";
import { type Evaluator, positional } from "./evaluator.js";
import { dictOf, enter, enterAll } from "./dicts.js";
import { importByName } from "./imports.js";
import { descriptorOf } from "./descriptors.js";
import { indexOf } from "./items.js";
import { counting, gathered, iteratorOf, iterValue, nextValue, valuesOf } from "./iteration.js";
import { comparison, isKnownTrue, lengthOf, operated, truth } from "./operators.js";
import { commonType, isSequence, itemsOf, knownItems, reducedLater, type Sequence } from "./lists.js";
import { calledLater, repeated } from "./scalars.js";
import { checkArguments, type Signature, takes } from "./signatures.js";
import { hasKeyFunction, keyBy, sorted } from "./sorting.js";
import { fixed, formatted, joined, reprOf, textOf } from "./text.js";
import {
  type Arguments,
  bool,
  bytes,
  byteUnit,
  type Builtin,
  type Descriptor,
  DictObject,
  float,
  int,
  isConstant,
  isNumber,
  isScalar,
  isSet,
  isType,
  type IteratorObject,
  ListObject,
  NONE,
  type Scalar,
  type ScalarType,
  str,
  tuple,
  type Tuple,
  typeName,
  type Value,
} from "./values.js";

/** `call` with the evaluator that runs the program. */
export type Call = (run: Evaluator, args: readonly Value[], at: Node, keywords: Arguments["keywords"]) => Value;

const name = (value: Value | undefined, at: Node): string =>
  value?.kind === "str" ? value.value : refuse("only a name known at compile time is supported here", at);

export const number = (what: string, value: Value | undefined, at: Node): Scalar =>
  value && isNumber(value)
    ? value
    : refuse(`${what} of a ${value ? typeName(value) : "missing value"} is not supported`, at);

const known = (value: Value | undefined, at: Node): Scalar & { readonly value: unknown } =>
  value && isConstant(value) ? value : refuse("only a value known at compile time is supported here", at);

/** `call`, or for an object the method that its class has for it. */
const orMethod =
  (name: string, call: Call): Call =>
  (run, args, at, keywords) =>
    (args[0] && run.special(args[0], `__${name}__`, args.slice(1), at)) ?? call(run, args, at, keywords);

const partOf = (value: Value, index: number): Value => (value as Tuple).items[index]!;

/** The first of the values that no other one precedes in the order of `operator`. */
const extreme = (name: string, operator: "<" | ">"): Signature<Call> =>
  takes(
    [1, Infinity],
    (run, args, at, keywords) => {
      const all = args.length === 1 ? gathered(run, args[0]!, at, hasKeyFunction(keywords)) : tuple(args);
      if (!knownItems(all) && !keywords.size) return reducedLater(run, name, all, at);
      const values = itemsOf(all, at);
      if (!values.length)
        return keywords.get("default") ?? raise("ValueError", `${name}() iterable argument is empty`, at);
      const keyOf = keyBy(run, keywords, at);
      const withKey = (value: Value): Value => tuple([keyOf(value), value]);
      const [first, ...others] = values;
      const found = others.reduce((best, value) => {
        const next = withKey(value);
        const holds = truth(run, comparison(run, operator, partOf(next, 0), partOf(best, 0), at), at);
        return chosen(
          run,
          holds,
          () => next,
          () => best,
          at,
        );
      }, withKey(first!));
      return partOf(found, 1);
    },
    "key",
    "default",
  );

const rounded: Call = (run, [value, digits], at) => {
  if (value?.kind === "dynamic" && isNumber(value)) {
    const places = digits && digits.kind !== "none" ? [number("round()", digits, at)] : [];
    const type = places.length ? (typeName(value) as ScalarType) : "int";
    return calledLater(run.residual, type, "round", [value, ...places]);
  }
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

/** Whether the evaluation cannot add its items: `sum` carries what each addition of floats loses. */
const hasLaterFloat = (values: Sequence): boolean =>
  commonType(knownItems(values)!) === "float" && knownItems(values)!.some(({ kind }) => kind === "dynamic");

const descriptor = (role: Descriptor["role"]): Signature<Call> =>
  takes(role === "property" ? [0, 4] : 1, (_, [callee = NONE, setter, deleter, doc]) => ({
    kind: "descriptor",
    role,
    callee,
    setter,
    deleter,
    doc,
  }));

const quantified = (stopsAt: boolean): Signature<Call> =>
  takes(1, (run, [values], at) => {
    const iterator = iteratorOf(run, values!, at);
    const rest = (): Value => {
      for (const value of valuesOf(iterator, at)) {
        const holds = truth(run, value, at);
        if (holds.kind === "bool" && holds.value !== stopsAt) continue;
        const stop = (): Value => bool(stopsAt);
        return chosen(run, holds, stopsAt ? stop : rest, stopsAt ? rest : stop, at);
      }
      return bool(!stopsAt);
    };
    return rest();
  });

/** What `make` makes of a value of each of `args`, until one of them has none left. */
function overAll(
  run: Evaluator,
  name: string,
  args: readonly Value[],
  at: Node,
  make: (values: readonly Value[], at: Node) => Value,
  isStrict = false,
): Value {
  const iterators = args.map((values) => iteratorOf(run, values, at));
  const next = (_: number, node: Node): Value | undefined => {
    if (!iterators.length) return undefined;
    const values: Value[] = [];
    for (const iterator of iterators) {
      const value = iterator.next(node);
      if (!value) {
        if (isStrict) requireEnd(iterators, values.length, node);
        return undefined;
      }
      values.push(value);
    }
    return make(values, node);
  };
  const all = iterators.flatMap(({ places }) => places ?? []);
  if (all.length < iterators.length) return counting(run, name, next);
  return counting(run, name, next, {
    isKnown: all.every(({ isKnown }) => isKnown),
    isOver: (place, node) => {
      const isOver = (from: number): Scalar =>
        from === all.length
          ? bool(false)
          : (chosen(
              run,
              all[from]!.isOver(place, node),
              () => bool(true),
              () => isOver(from + 1),
              node,
            ) as Scalar);
      return isOver(0);
    },
    item: (place, node) =>
      make(
        all.map(({ item }) => item(place, node)),
        node,
      ),
    take: (node) => all.forEach(({ take }) => take(node)),
  });
}

/** `zip(strict=True)` when the iterator with the number `ended` has no value any more. */
function requireEnd(iterators: readonly IteratorObject[], ended: number, at: Node): void {
  const before = ended > 1 ? `arguments 1-${ended}` : "argument 1";
  if (ended) raise("ValueError", `zip() argument ${ended + 1} is shorter than ${before}`, at);
  const longer = iterators.findIndex((iterator, index) => index > 0 && iterator.next(at));
  if (longer < 0) return;
  const others = longer > 1 ? `arguments 1-${longer}` : "argument 1";
  raise("ValueError", `zip() argument ${longer + 1} is longer than ${others}`, at);
}

const requireDigits = (text: string, at: Node): void => {
  if (/(?![0-9])\p{Nd}/u.test(text)) refuse("a number in digits other than 0 to 9 is not supported", at);
};

const textWith = (run: Evaluator, text: string, value: Value, at: Node): Scalar =>
  joined(run, [str(text), reprOf(run, value, at)]);

const FLOAT = /^[-+]?([0-9]+(_[0-9]+)*\.?([0-9]+(_[0-9]+)*)?|\.[0-9]+(_[0-9]+)*)(e[-+]?[0-9]+(_[0-9]+)*)?$/;

const setConstructor = (kind: "set" | "frozenset"): Signature<Call> =>
  takes([0, 1], (run, [values], at) => {
    if (kind === "frozenset" && values?.kind === "frozenset") return values;
    const set = new DictObject(kind);
    if (!values) return set;
    // An unhashable element leaves the rest of the iterator for the caller.
    const items = isSet(values) ? values.inOrder() : valuesOf(iteratorOf(run, values, at), at);
    for (const value of items) enter(set, value, NONE, at);
    return set;
  });

const BUILTINS: Readonly<Record<string, Signature<Call>>> = {
  print: takes(
    [0, Infinity],
    (run, args, at, keywords) => {
      const { residual, live } = run;
      const written = args.map((value) => textOf(run, value, at));
      const options = [...keywords].flatMap(([key, value]) => {
        if (key === "flush" || (value.kind === "none" && key !== "file")) return [];
        if ((key !== "sep" && key !== "end") || !isScalar(value))
          return refuse(`print with '${key}' is not supported`, at);
        return [{ name: key, value }];
      });
      if (live) {
        const option = (key: string, otherwise: string): string =>
          name(options.find((each) => each.name === key)?.value ?? str(otherwise), at);
        live.print(written.map((text) => name(text, at)).join(option("sep", " ")) + option("end", "\n"));
        return NONE;
      }
      const call = residual.make({
        kind: "call",
        callee: residual.name("print"),
        args: written.map((text) => residual.of(text)),
        keywords: options.map((option) => ({ name: option.name, value: residual.of(option.value) })),
      });
      residual.emit({ kind: "expression", value: call });
      return NONE;
    },
    "sep",
    "end",
    "file",
    "flush",
  ),
  len: takes(1, (run, [value], at) => lengthOf(run, value!, at)),
  range: takes([1, 3], (run, args, at) => {
    const bounds = args.map((value) => (value.kind === "bool" ? int(Number(value.value)) : indexOf(run, value, at)));
    const [start, stop, step] = bounds.length === 1 ? [int(0), bounds[0]!] : bounds;
    for (const bound of bounds)
      if (typeName(bound) !== "int")
        raise("TypeError", `'${typeName(bound)}' object cannot be interpreted as an integer`, at);
    if (step && isConstant(step) && !step.value) raise("ValueError", "range() arg 3 must not be zero", at);
    return { kind: "range", start: start as Scalar, stop: stop as Scalar, step: (step ?? int(1)) as Scalar };
  }),
  str: takes(
    [0, 3],
    (run, [value = str(""), ...args], at, keywords) => {
      if (!args.length && !keywords.size) return textOf(run, value, at);
      if (value.kind !== "bytes") return refuse("str with an encoding needs bytes here", at);
      return run.callMethod(value, "decode", args, at, keywords);
    },
    "encoding",
    "errors",
  ),
  chr: takes(1, (_, [value], at) =>
    value?.kind === "int"
      ? value.value >= 0 && value.value < 0x110000
        ? value.value >= 0xd800 && value.value < 0xe000
          ? refuse("half of a character is not supported", at)
          : str(String.fromCodePoint(value.value))
        : raise("ValueError", "chr() arg not in range(0x110000)", at)
      : refuse("only a number known at compile time is supported here", at),
  ),
  ord: takes(1, (_, [value], at) => {
    const letters = [...(value?.kind === "bytes" ? value.value : name(value, at))];
    if (letters.length !== 1)
      raise("TypeError", `ord() expected a character, but string of length ${letters.length} found`, at);
    return int(letters[0]!.codePointAt(0)!);
  }),
  repr: takes(1, (run, [value], at) => reprOf(run, value!, at)),
  int: takes(
    [0, 1],
    orMethod("int", (run, [value], at) => {
      if (value?.kind === "str") {
        requireDigits(value.value, at);
        if (!/^\s*[-+]?[0-9]+(_[0-9]+)*\s*$/.test(value.value))
          return run.raiseText("ValueError", textWith(run, "invalid literal for int() with base 10: ", value, at), at);
        return exact(Number(value.value.replaceAll("_", "")), at);
      }
      const given = number("int()", value, at);
      if (isConstant(given)) return toInteger(Number(given.value), Math.trunc, at);
      return typeName(given) === "int" ? given : calledLater(run.residual, "int", "int", [given]);
    }),
  ),
  float: takes(
    [0, 1],
    orMethod("float", (run, [value = int(0)], at) => {
      if (value.kind === "str") {
        requireDigits(value.value, at);
        const text = value.value.trim().toLowerCase();
        const [, sign, name] = /^([-+]?)(inf|infinity|nan)$/.exec(text) ?? [];
        const known = name && (name === "nan" ? NaN : sign === "-" ? -Infinity : Infinity);
        if (known === undefined && !FLOAT.test(text))
          return run.raiseText("ValueError", textWith(run, "could not convert string to float: ", value, at), at);
        return float((known as number | undefined) ?? Number(text.replaceAll("_", "")));
      }
      const given = number("float()", value, at);
      if (isConstant(given)) return float(Number(given.value));
      return typeName(given) === "float" ? given : calledLater(run.residual, "float", "float", [given]);
    }),
  ),
  bool: takes([0, 1], (run, [value = NONE], at) => truth(run, value, at)),
  abs: takes(
    1,
    orMethod("abs", (run, [value], at) => {
      const given = number("abs()", value, at);
      const isFloat = typeName(given) === "float";
      if (isConstant(given)) return (isFloat ? float : int)(Math.abs(Number(given.value)));
      if (typeName(given) === "bool")
        return refuse("abs() of a truth value known only at run time is not supported", at);
      return calledLater(run.residual, isFloat ? "float" : "int", "abs", [given]);
    }),
  ),
  min: extreme("min", "<"),
  max: extreme("max", ">"),
  sum: takes(
    [1, 2],
    (run, [given, start], at, keywords) => {
      const values = gathered(run, given!, at);
      if (!start && !keywords.size && (!knownItems(values) || hasLaterFloat(values)))
        return reducedLater(run, "sum", values, at);
      const all = [start ?? keywords.get("start") ?? int(0), ...itemsOf(values, at)];
      if (all[0]!.kind === "str") raise("TypeError", "sum() can't sum strings [use ''.join(seq) instead]", at);
      if (all.every((value) => isNumber(value) && isConstant(value))) return summed(all as NumberConstant[], at);
      if (all.some((value) => typeName(value) === "float"))
        refuse("sum() of floats known only at run time is not supported", at);
      return all.reduce((total, value) => operated(run, "+", total, value, at));
    },
    "start",
  ),
  any: quantified(true),
  all: quantified(false),
  list: takes([0, 1], (run, [values], at) => {
    if (values?.kind === "list") return run.callMethod(values, "copy", [], at);
    if (values?.kind === "iterator" && values.all) return values.all(at);
    return new ListObject(values ? run.iterate(values, at) : []);
  }),
  tuple: takes([0, 1], (run, [values], at) => tuple(values ? run.iterate(values, at) : [])),
  iter: takes(1, (run, [values], at) => iterValue(run, values!, at)),
  next: takes([1, 2], (run, [iterator, otherwise], at) => nextValue(run, iterator!, at, otherwise)),
  __import__: takes(1, importByName, "fromlist", "level"),
  sorted: takes(
    1,
    (run, [values], at, keywords) => sorted(run, gathered(run, values!, at, hasKeyFunction(keywords)), keywords, at),
    "key",
    "reverse",
  ),
  reversed: takes(1, (run, [values], at) => {
    if (!isSequence(values!) && values!.kind !== "range")
      return refuse(`reversed() of a ${typeName(values!)} is not supported`, at);
    // The items at that time, which a loop can have changed.
    const itemsAt = (node: Node) => (isSequence(values!) ? itemsOf(values, node) : run.iterate(values!, node));
    const { length } = itemsAt(at);
    return counting(run, "reversed", (index, node) => itemsAt(node)[length - 1 - index]);
  }),
  enumerate: takes(
    [1, 2],
    (run, [values, second], at, keywords) => {
      const start = second ?? keywords.get("start") ?? int(0);
      if (start.kind !== "int") return refuse("enumerate() from this number is not supported", at);
      const iterator = iteratorOf(run, values!, at);
      const { places } = iterator;
      const numbered = (index: Scalar, value: Value, node: Node): Value =>
        tuple([operated(run, "+", index, start, node), value]);
      return counting(
        run,
        "enumerate",
        (index, node) => {
          const value = iterator.next(node);
          return value && numbered(int(index), value, node);
        },
        places && { ...places, item: (place, node) => numbered(place, places.item(place, node), node) },
      );
    },
    "start",
  ),
  zip: takes(
    [0, Infinity],
    (run, args, at, keywords) =>
      overAll(run, "zip", args, at, tuple, isKnownTrue(run, keywords.get("strict") ?? bool(false), at)),
    "strict",
  ),
  map: takes([2, Infinity], (run, [callee, ...args], at) =>
    overAll(run, "map", args, at, (values, node) => run.call(callee!, positional(...values), node)),
  ),
  dict: takes(
    [0, 1],
    (run, [values], at, keywords) => {
      const dict = dictOf([]);
      if (values) enterAll(run, dict, values, at);
      for (const [key, value] of keywords) enter(dict, str(key), value, at);
      return dict;
    },
    "**",
  ),
  set: setConstructor("set"),
  frozenset: setConstructor("frozenset"),
  slice: takes([1, 3], (_, args) => {
    const [start = NONE, stop = NONE, step = NONE] = args.length === 1 ? [NONE, args[0]!] : args;
    return { kind: "slice", start, stop, step };
  }),
  isinstance: takes(2, (run, [value, type], at) => bool(isInstanceOf(run, value!, type!, at))),
  hasattr: takes(2, (run, [object, attribute], at) =>
    bool(attributeOrNone(run, object!, name(attribute, at), at) !== undefined),
  ),
  getattr: takes([2, 3], (run, [object, attribute, otherwise], at) =>
    otherwise
      ? (attributeOrNone(run, object!, name(attribute, at), at) ?? otherwise)
      : attributeOf(run, object!, name(attribute, at), at),
  ),
  setattr: takes(3, (run, [object, attribute, value], at) => {
    setAttribute(run, object!, name(attribute, at), value!, at);
    return NONE;
  }),
  delattr: takes(2, (run, [object, attribute], at) => {
    deleteAttribute(run, object!, name(attribute, at), at);
    return NONE;
  }),
  callable: takes(1, (_, [value]) =>
    bool(
      descriptorOf(value)?.role === "staticmethod" ||
        (value?.kind === "instance"
          ? value.type.find("__call__") !== undefined
          : ["function", "method", "builtin", "class"].includes(value!.kind)),
    ),
  ),
  type: takes(1, (run, [value], at) =>
    value?.kind === "instance"
      ? value.type
      : value?.kind === "class" && value.metaclass
        ? value.metaclass
        : (run.builtins.get(
            value!.kind === "class" || (value!.kind === "builtin" && isType(value!)) ? "type" : typeName(value!),
          ) ?? refuse(`type() of a ${typeName(value!)} is not supported`, at)),
  ),
  NoneType: takes(0, () => NONE),
  bytes: takes(
    [0, 3],
    (run, [source, ...args], at, keywords) => {
      if (args.length || keywords.size) {
        if (source?.kind !== "str" || (!args.length && !keywords.has("encoding")))
          return refuse("bytes with an encoding needs a string here", at);
        return run.callMethod(source, "encode", args, at, keywords);
      }
      if (!source) return bytes("");
      if (source.kind === "bytes") return source;
      if (source.kind === "str") return raise("TypeError", "string argument without an encoding", at);
      if (source.kind === "int" || source.kind === "bool") {
        if (Number(source.value) < 0) return raise("ValueError", "negative count", at);
        return bytes(repeated("\0", source.value, at));
      }
      const units = run.iterate(source, at).map((item) => {
        if (item.kind !== "int" && item.kind !== "bool") return refuse("bytes needs known integers here", at);
        return byteUnit(item.value, "bytes", at);
      });
      return bytes(units.join(""));
    },
    "encoding",
    "errors",
  ),
  bytearray: takes(0, (_, __, at) => refuse("bytearray() is not supported", at)),
  issubclass: takes(2, (run, [type, wanted], at) => bool(isSubclassOf(run, type!, wanted!, at))),
  divmod: takes(2, (run, [left, right], at) =>
    tuple([operated(run, "//", left!, right!, at), operated(run, "%", left!, right!, at)]),
  ),
  format: takes([1, 2], (run, [value, spec = str("")], at) => formatted(run, value!, name(spec, at), at)),
  property: descriptor("property"),
  classmethod: descriptor("classmethod"),
  staticmethod: descriptor("staticmethod"),
  round: takes([1, 2], orMethod("round", rounded), "ndigits"),
  super: takes(0, (_, __, at) => refuse("super() is only supported in a method", at)),
};

/** An `AttributeError` that the program raises for the name means that there is none. */
function attributeOrNone(run: Evaluator, object: Value, attribute: string, at: Node): Value | undefined {
  try {
    return attributeIfAny(run, object, attribute, at);
  } catch (error) {
    if (error instanceof Raised && error.exception === "AttributeError") return undefined;
    if (error instanceof Ended) refuse("an exception with a text known only at run time is not supported here", at);
    throw error;
  }
}

export const bind = (run: () => Evaluator, calls: Readonly<Record<string, Signature<Call>>>): [string, Value][] =>
  Object.entries(calls).map(([name, signature]) => {
    const call: Builtin["call"] = (args, at) => {
      checkArguments(name, signature, args, at);
      return signature.call(run(), args.values, at, args.keywords);
    };
    return [name, { kind: "builtin", name, call }];
  });

export const builtins = (run: () => Evaluator): Map<string, Value> => new Map(bind(run, BUILTINS));
