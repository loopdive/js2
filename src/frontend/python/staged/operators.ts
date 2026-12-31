// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Truth, comparisons and operators between any two values. */
import { refuse } from "../diagnostics.js";
import type { ArithmeticOperator, ComparisonOperator, Node } from "../syntax.js";
import { ByteArray, isBuffer, snapshot } from "./buffers.js";
import { chosen } from "./branches.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { keyName, memberName } from "./dicts.js";
import { hasKey } from "./items.js";
import { knownLength } from "./iteration.js";
import { comparedLater, elementOf, isSequence, itemsOf, knownItems } from "./lists.js";
import { calculated, compared, repeated } from "./scalars.js";
import {
  bool,
  bytes,
  byteUnit,
  int,
  isConstant,
  isNumber,
  isSame,
  isScalar,
  isSet,
  isType,
  ListObject,
  type Range,
  type Scalar,
  tuple,
  typeName,
  type Value,
} from "./values.js";

/** The method of a class for each operator, between the underscores. */
export const SPECIAL: Readonly<Record<ArithmeticOperator, string>> = {
  "+": "add",
  "-": "sub",
  "*": "mul",
  "/": "truediv",
  "//": "floordiv",
  "%": "mod",
  "**": "pow",
  "@": "matmul",
  "|": "or",
  "^": "xor",
  "&": "and",
  "<<": "lshift",
  ">>": "rshift",
};
const COMPARISON: Readonly<Partial<Record<ComparisonOperator, readonly [string, string]>>> = {
  "==": ["__eq__", "__eq__"],
  "!=": ["__ne__", "__ne__"],
  "<": ["__lt__", "__gt__"],
  "<=": ["__le__", "__ge__"],
  ">": ["__gt__", "__lt__"],
  ">=": ["__ge__", "__le__"],
};

/** Of two truth values that only the run knows. */
function truthsCombined(run: Evaluator, operator: ArithmeticOperator, left: Scalar, right: Scalar, at: Node): Value {
  if (operator === "&")
    return chosen(
      run,
      left,
      () => right,
      () => left,
      at,
    );
  if (operator === "|")
    return chosen(
      run,
      left,
      () => left,
      () => right,
      at,
    );
  return compared(run.residual, "!=", left, right)!;
}

/** `sign` is how the program writes it, for messages. */
export function operated(
  run: Evaluator,
  operator: ArithmeticOperator,
  left: Value,
  right: Value,
  at: Node,
  sign = operator === "**" ? "** or pow()" : (operator as string),
): Value {
  if (
    "|&^".includes(operator) &&
    isScalar(left) &&
    isScalar(right) &&
    typeName(left) === "bool" &&
    typeName(right) === "bool"
  )
    if (!isConstant(left) || !isConstant(right)) return truthsCombined(run, operator, left, right, at);
  const scalar = calculated(run.residual, operator, left, right, at);
  if (scalar) return scalar;
  // `3 * "ab"` is `"ab" * 3`.
  if (
    operator === "*" &&
    (left.kind === "int" || left.kind === "bool") &&
    ["str", "bytes", "bytearray", "tuple", "list"].includes(right.kind)
  )
    return operated(run, operator, right, left, at, sign);
  if (operator === "|" && (isType(left) || isType(right)))
    return { kind: "annotation", name: "Union", union: [left, right] };
  if (left.kind === "bytes" || left.kind === "bytearray") {
    const make = (data: string) => (left.kind === "bytes" ? bytes(data) : new ByteArray(bytes(data)));
    if (operator === "+" && isBuffer(right)) {
      if (right.kind === "memoryview" && !right.check(at).contiguous)
        return raise("BufferError", "memoryview: underlying buffer is not C-contiguous", at);
      return make(left.value + snapshot(right, at).value);
    }
    if (operator === "*" && (right.kind === "int" || right.kind === "bool"))
      return make(repeated(left.value, right.value, at));
  }
  if (operator === "+" && left.kind === "tuple" && right.kind === "tuple")
    return { ...left, items: [...left.items, ...right.items] };
  if (operator === "+" && left.kind === "list" && right.kind === "list") {
    const sum = run.callMethod(left, "copy", [], at);
    run.callMethod(sum, "extend", [right], at);
    return sum;
  }
  if (operator === "*") {
    const [sequence, times] = isSequence(left) ? [left, right] : [right, left];
    if (isSequence(sequence) && (times.kind === "int" || times.kind === "bool")) {
      const items = Array.from({ length: Math.max(0, Number(times.value)) }, () => itemsOf(sequence, at)).flat();
      return sequence.kind === "tuple" ? tuple(items) : new ListObject(items);
    }
  }
  if (operator === "%" && typeName(left) === "str") return run.callMethod(left, "%", [right], at);
  const name = SPECIAL[operator];
  return (
    run.special(left, `__${name}__`, [right], at) ??
    run.special(right, `__r${name}__`, [left], at) ??
    withoutOperator(operator, sign, left, right, at)
  );
}

/** Python's own types whose operators are all here, but for those of two sets. */
const COMPLETE: ReadonlySet<Value["kind"]> = new Set<Value["kind"]>([
  "int",
  "float",
  "bool",
  "str",
  "list",
  "tuple",
  "none",
  "dict",
  "set",
  "frozenset",
]);
const areComplete = (left: Value, right: Value): boolean =>
  COMPLETE.has(left.kind) && COMPLETE.has(right.kind) && !(isSet(left) && isSet(right));

function withoutOperator(operator: ArithmeticOperator, sign: string, left: Value, right: Value, at: Node): never {
  const [one, other] = [typeName(left), typeName(right)];
  if (!areComplete(left, right) || !["+", "-", "/", "//", "**"].includes(operator))
    return refuse(`'${operator}' between ${one} and ${other} is not supported`, at);
  if (operator === "+" && ["str", "list", "tuple"].includes(one))
    return raise("TypeError", `can only concatenate ${one} (not "${other}") to ${one}`, at);
  return raise("TypeError", `unsupported operand type(s) for ${sign}: '${one}' and '${other}'`, at);
}

export function comparison(run: Evaluator, operator: ComparisonOperator, left: Value, right: Value, at: Node): Value {
  const isNegated = operator === "!=" || operator === "is not" || operator === "not in";
  if (operator === "is" || operator === "is not") return bool(isSame(left, right) !== isNegated);
  if (operator === "in" || operator === "not in") return negatedIf(run, isNegated, contains(run, right, left, at));
  if (isBuffer(left) && isBuffer(right)) {
    if (left.kind === "memoryview" || right.kind === "memoryview") {
      if (operator !== "==" && operator !== "!=")
        return raise(
          "TypeError",
          `'${operator}' not supported between instances of '${left.kind}' and '${right.kind}'`,
          at,
        );
      if (
        (left.kind === "memoryview" && left.state.has("released")) ||
        (right.kind === "memoryview" && right.state.has("released"))
      )
        return bool((left === right) !== isNegated);
    }
    return compared(run.residual, operator, snapshot(left, at), snapshot(right, at))!;
  }
  const scalar = compared(run.residual, operator, left, right);
  if (scalar) return scalar;
  const [own, reflected] = COMPARISON[operator]!;
  const special =
    run.special(left, own, [right], at) ??
    (operator === "!=" ? unequal(run, left, right, at) : undefined) ??
    run.special(right, reflected, [left], at);
  if (special) return special;
  if (operator !== "==" && operator !== "!=") {
    if (isSequence(left) && isSequence(right) && right.kind === left.kind) {
      const [one, two] = [knownItems(left), knownItems(right)];
      return one && two ? itemsCompared(run, operator, one, two, at) : comparedLater(run, operator, left, right, at);
    }
    const names = [typeName(left), typeName(right)];
    if (areComplete(left, right))
      return raise("TypeError", `'${operator}' not supported between instances of '${names.join("' and '")}'`, at);
    return refuse(`'${operator}' between ${names.join(" and ")} is not supported`, at);
  }
  return negatedIf(run, isNegated, equal(run, left, right, at));
}

/** Without a method for `!=`, Python negates the one for `==`. */
function unequal(run: Evaluator, left: Value, right: Value, at: Node): Value | undefined {
  const isEqual = run.special(left, "__eq__", [right], at);
  return isEqual && negation(run, truth(run, isEqual, at));
}

/** The first items that differ decide, or else the lengths. */
function itemsCompared(
  run: Evaluator,
  operator: ComparisonOperator,
  left: readonly Value[],
  right: readonly Value[],
  at: Node,
): Value {
  const differs = (item: Value, index: number): boolean => {
    const other = right[index];
    return !other || !isKnownTrue(run, isItem(run, item, other, at), at);
  };
  const index = left.findIndex(differs);
  if (index >= 0 && index < right.length) return comparison(run, operator, left[index]!, right[index]!, at);
  return comparison(run, operator, int(left.length), int(right.length), at);
}

/** The truth of `value` where the evaluation itself depends on it. */
export function isKnownTrue(run: Evaluator, value: Value, at: Node): boolean {
  const known = truth(run, value, at);
  return known.kind === "bool" ? known.value : refuse("this needs values that are known at compile time", at);
}

const negatedIf = (run: Evaluator, isNegated: boolean, value: Scalar): Scalar =>
  isNegated ? negation(run, value) : value;

/** Values that are equal to nothing but themselves. */
const BY_IDENTITY: ReadonlySet<Value["kind"]> = new Set<Value["kind"]>([
  "instance",
  "class",
  "function",
  "builtin",
  "module",
  "none",
  "ellipsis",
  "NotImplementedType",
  "iterator",
]);

/** `==` for values whose class says nothing about it. */
function equal(run: Evaluator, left: Value, right: Value, at: Node): Scalar {
  if (isSequence(left) && isSequence(right) && right.kind === left.kind) {
    const [one, two] = [knownItems(left), knownItems(right)];
    if (!one || !two) return comparedLater(run, "==", left, right, at);
    return one.length === two.length ? allEqual(run, one, two, at) : bool(false);
  }
  if ((left.kind === "dict" && right.kind === "dict") || (isSet(left) && isSet(right))) {
    const { cells } = right;
    if (left.cells.size !== cells.size || ![...left.cells.keys()].every((key) => cells.has(key))) return bool(false);
    const others = [...left.cells.keys()].map((key) => cells.get(key)!);
    return allEqual(run, [...left.cells.values()], others, at);
  }
  if (left.kind === "method" && right.kind === "method")
    return bool(isSame(left.self, right.self) && isSame(left.callee, right.callee));
  if (left.kind === "builtin" && right.kind === "builtin" && left.self)
    return bool(left.self === right.self && left.name === right.name);
  if (BY_IDENTITY.has(left.kind) || BY_IDENTITY.has(right.kind)) return bool(isSame(left, right));
  const isKnown = (value: Value): boolean =>
    isScalar(value) || isBuffer(value) || value.kind === "tuple" || value.kind === "list";
  if (isKnown(left) && isKnown(right) && typeName(left) !== typeName(right)) return bool(false);
  return refuse(`'==' of a ${typeName(left)} and a ${typeName(right)} is not supported`, at);
}

/** Whether `value` is this item: the same object is, also a NaN. */
export const isItem = (run: Evaluator, item: Value, value: Value, at: Node): Value =>
  item === value ? bool(true) : comparison(run, "==", item, value, at);

const allEqual = (run: Evaluator, left: readonly Value[], right: readonly Value[], at: Node): Scalar =>
  left.reduce<Scalar>((all, item, index) => {
    const isEqual = (): Scalar => truth(run, isItem(run, item, right[index]!, at), at);
    return chosen(run, all, isEqual, () => all, at) as Scalar;
  }, bool(true));

export function negation(run: Evaluator, value: Scalar): Scalar {
  if (value.kind === "bool") return bool(!value.value);
  const { residual } = run;
  return residual.hold("bool", residual.make({ kind: "not", operand: residual.of(value) }));
}

function contains(run: Evaluator, container: Value, value: Value, at: Node): Scalar {
  if (container.kind === "dict" || isSet(container)) {
    if (value.kind === "dynamic") return hasKey(run, container, value, at);
    return bool(container.cells.has(container.kind === "dict" ? keyName(value, at) : memberName(value, at)));
  }
  if (container.kind === "str" && value.kind === "str") return bool(container.value.includes(value.value));
  if (container.kind === "memoryview") {
    for (let i = 0; i < container.check(at).length; i++) {
      const current = int(container.source.value.charCodeAt(container.place(i)));
      if (isKnownTrue(run, isItem(run, current, value, at), at)) return bool(true);
    }
    return bool(false);
  }
  if (container.kind === "bytes" || container.kind === "bytearray") {
    if (isBuffer(value)) return bool(container.value.includes(snapshot(value, at).value));
    if (value.kind === "int" || value.kind === "bool")
      return bool(container.value.includes(byteUnit(value.value, "byte", at)));
  }
  const own = run.special(container, "__contains__", [value], at);
  if (own) return truth(run, own, at);
  if (isSequence(container) && isScalar(value) && elementOf(container) === typeName(value)) {
    const items = knownItems(container);
    if (!items || [value, ...items].some(({ kind }) => kind === "dynamic"))
      return comparedLater(run, "in", value, container, at);
  }
  if (!["tuple", "list", "view", "range"].includes(container.kind))
    return refuse(`'in' a ${typeName(container)} is not supported`, at);
  return bool(run.iterate(container, at).some((item) => isKnownTrue(run, isItem(run, item, value, at), at)));
}

/** The truth of `value`, of the type `bool`. */
export function truth(run: Evaluator, value: Value, at: Node): Scalar {
  if (value.kind === "NotImplementedType")
    return raise("TypeError", "NotImplemented should not be used in a boolean context", at);
  if (isScalar(value) && typeName(value) === "bool") return value;
  if (value.kind === "memoryview") return bool(value.check(at).length !== 0);
  if (isConstant(value) || value.kind === "bytes" || value.kind === "bytearray") return bool(Boolean(value.value));
  if (isNumber(value)) return compared(run.residual, "!=", value, int(0))!;
  if (isScalar(value)) return truth(run, lengthOf(run, value, at), at);
  if (value.kind === "none") return bool(false);
  if (value.kind === "instance") {
    const own = run.special(value, "__bool__", [], at) ?? run.special(value, "__len__", [], at);
    return own ? truth(run, own, at) : bool(true);
  }
  return ["tuple", "list", "dict", "set", "frozenset", "view", "range"].includes(value.kind)
    ? truth(run, lengthOf(run, value, at), at)
    : bool(true);
}

export function lengthOf(run: Evaluator, value: Value, at: Node): Scalar {
  switch (value.kind) {
    case "memoryview":
      return int(value.check(at).length);
    case "bytearray":
    case "bytes":
      return int(value.value.length);
    case "str":
      return int([...value.value].length);
    case "tuple":
      return int(value.items.length);
    case "list": {
      const { content } = value;
      if (content.kind === "tuple") return int(content.items.length);
      // It can be another one the next time.
      return run.residual.hold("int", run.residual.call("len", [run.residual.of(content)]));
    }
    case "dict":
    case "set":
    case "frozenset":
      return int(value.cells.size);
    case "view":
      return int(value.of.cells.size);
    case "range":
      return rangeLength(run, value, at);
    case "dynamic":
      if (value.type === "int" || value.type === "float" || value.type === "bool") break;
      return run.residual.once(`len(${value.name})`, () =>
        run.residual.hold("int", run.residual.call("len", [run.residual.of(value)])),
      );
    case "instance": {
      const own = run.special(value, "__len__", [], at);
      if (own && isScalar(own)) return own;
    }
  }
  return raise("TypeError", `object of type '${typeName(value)}' has no len()`, at);
}

function rangeLength(run: Evaluator, range: Range, at: Node): Scalar {
  const length = knownLength(range);
  if (length !== undefined) return int(length);
  const { start, stop, step } = range;
  if (step.kind !== "int" || step.value !== 1) return refuse("the length of this range is not supported", at);
  const difference = calculated(run.residual, "-", stop, start, at)!;
  return difference.kind === "int"
    ? int(Math.max(0, difference.value))
    : run.residual.hold("int", run.residual.call("max", [run.residual.of(difference), run.residual.of(int(0))]));
}
