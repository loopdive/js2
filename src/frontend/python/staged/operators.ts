// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Truth, comparisons and operators between any two values. */
import { isSetOperation, setOperation, setPayload } from "./sets.js";
import { exactRange, rangeKey } from "./ranges.js";
import { lettersOf, MAX_SSIZE } from "./indices.js";
import { SPECIAL } from "./special-names.js";
import { refuse } from "../diagnostics.js";
import type { ArithmeticOperator, ComparisonOperator, Node } from "../syntax.js";
import { percentFormatted } from "./percent.js";
import { binaryResult, containsByte, repeatBytes } from "./byte-methods.js";
import { isBuffer, MemoryView, snapshot } from "./buffers.js";
import { splitCalculation, splitComparison } from "./split-integers.js";
import { asFloat, wideOperation } from "./wide-integers.js";
import { chosen } from "./branches.js";
import { complexComparison, complexOperation } from "./complex-arithmetic.js";
import { raise } from "./errors.js";
import { recursionError } from "./exceptions.js";
import { type Evaluator, isStackOverflow } from "./evaluator.js";
import { allKeysIn, namesIn, enter, lookupName, memberName } from "./dicts.js";
import { hasKey } from "./items.js";
import { knownLength, iteratorOf, MAX_PASSES } from "./iteration.js";
import { comparedLater, elementOf, isSequence, itemsOf, knownItems } from "./lists.js";
import { calculated, compared } from "./scalars.js";
import {
  bool,
  DictObject,
  int,
  isComplex,
  isConstant,
  isNumber,
  isSame,
  isScalar,
  isSet,
  isType,
  ListObject,
  type Builtin,
  type Range,
  type Scalar,
  sliceParts,
  str,
  tuple,
  typeName,
  type Value,
} from "./values.js";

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
  if (isSetOperation(operator)) {
    if (left.kind === "instance" && left.container && !left.type.find("__" + SPECIAL[operator] + "__"))
      left = setPayload(left);
    if (right.kind === "instance" && right.container && !right.type.find("__r" + SPECIAL[operator] + "__"))
      right = setPayload(right);
  }
  if (left.kind === "instance" && left.scalarValue && !left.type.find("__" + SPECIAL[operator] + "__"))
    left = left.scalarValue;
  if (right.kind === "instance" && right.scalarValue && !right.type.find("__r" + SPECIAL[operator] + "__"))
    right = right.scalarValue;
  if (
    isComplex(left) ||
    isComplex(right) ||
    (operator === "**" &&
      (left.kind === "int" || left.kind === "float" || left.kind === "wide") &&
      left.value < 0 &&
      Number.isFinite(Number(left.value)) &&
      right.kind === "float" &&
      Number.isFinite(right.value) &&
      !Number.isInteger(right.value))
  ) {
    const value = complexOperation(run, operator, left, right, at);
    if (value) return value;
  }
  if (left.kind === "split integer" || right.kind === "split integer")
    return splitCalculation(run.residual, operator, left, right, at);
  if (left.kind === "wide" && right.kind === "float") left = asFloat(left.value, at);
  if (right.kind === "wide" && left.kind === "float") right = asFloat(right.value, at);
  if ((left.kind === "wide" && right.kind === "dynamic") || (right.kind === "wide" && left.kind === "dynamic"))
    return refuse("wide integer arithmetic needs known operands", at);
  const scalar = wideOperation(operator, left, right, at) ?? calculated(run.residual, operator, left, right, at);
  if (scalar) return scalar;
  // `3 * "ab"` is `"ab" * 3`.
  if (
    operator === "*" &&
    (left.kind === "int" || left.kind === "bool") &&
    ["str", "tuple", "list"].includes(right.kind)
  )
    return operated(run, operator, right, left, at, sign);
  if (isSet(left) && isSet(right) && isSetOperation(operator)) return setOperation(run, left, operator, [right], at);
  if (operator === "|" && left.kind === "dict" && right.kind === "dict") {
    const result = new DictObject(left.kind);
    for (const group of [left, right]) for (const [key, value] of group.entries()) enter(result, key, value, at, run);
    return result;
  }
  if (operator === "|" && (left.kind === "generic" || right.kind === "generic" || isType(left) || isType(right)))
    return { kind: "annotation", name: "Union", union: [left, right] };
  if (left.kind === "bytes" || left.kind === "bytearray") {
    const make = (data: string) => binaryResult(left, data);
    if (operator === "%") {
      const output = percentFormatted(run, left.value, right, at, true);
      return output.kind === "str" ? make(output.value) : refuse("bytes formatting needs known values", at);
    }
    if (operator === "+" && isBuffer(right)) {
      if (right.kind === "memoryview" && !right.check(at).contiguous)
        return raise("BufferError", "memoryview: underlying buffer is not C-contiguous", at);
      return make(left.value + snapshot(right, at).value);
    }
    if (operator === "+" && COMPLETE.has(right.kind))
      return raise("TypeError", `can't concat ${typeName(right)} to ${left.kind}`, at);
  }
  if (operator === "+" && left.kind === "str" && (right.kind === "bytes" || right.kind === "bytearray"))
    return raise("TypeError", 'can only concatenate str (not "' + right.kind + '") to str', at);
  if (operator === "+" && left.kind === "tuple" && right.kind === "tuple")
    return { ...left, items: [...left.items, ...right.items] };
  if (operator === "+" && left.kind === "list" && right.kind === "list") {
    const sum = run.callMethod(left, "copy", [], at);
    run.callMethod(sum, "extend", [right], at);
    return sum;
  }
  if (operator === "*") {
    if (left.kind === "bytes" || left.kind === "bytearray") {
      const custom = run.special(right, "__rmul__", [left], at);
      if (custom && custom !== run.builtins.get("NotImplemented")) return custom;
      return repeatBytes(run, left, right, at);
    }
    if (right.kind === "bytes" || right.kind === "bytearray") {
      const custom = run.special(left, "__mul__", [right], at);
      if (custom && custom !== run.builtins.get("NotImplemented")) return custom;
      return repeatBytes(run, right, left, at);
    }
    const [sequence, times] = isSequence(left) ? [left, right] : [right, left];
    if (isSequence(sequence) && (times.kind === "int" || times.kind === "bool")) {
      const items = Array.from({ length: Math.max(0, Number(times.value)) }, () => itemsOf(sequence, at)).flat();
      return sequence.kind === "tuple" ? tuple(items) : new ListObject(items);
    }
  }
  if (operator === "%" && typeName(left) === "str") return run.callMethod(left, "%", [right], at);
  const forward = "__" + SPECIAL[operator] + "__";
  const reflected = "__r" + SPECIAL[operator] + "__";
  const a = left.kind === "instance" ? left.type : left.kind === "class" ? left.metaclass : undefined;
  const b = right.kind === "instance" ? right.type : right.kind === "class" ? right.metaclass : undefined;
  const reverse = a && b && a !== b && b.order.includes(a) && b.find(reflected) !== a.find(reflected);
  const attempt = (self: Value, slot: string, other: Value) => {
    const value = run.special(self, slot, [other], at);
    return value?.kind === "NotImplementedType" ? undefined : value;
  };
  if (reverse) {
    const result = attempt(right, reflected, left);
    if (result) return result;
  }
  const result = attempt(left, forward, right) ?? (!reverse && a !== b ? attempt(right, reflected, left) : undefined);
  if (result) return result;
  if ((a || b) && (a || knownOrdering(left)) && (b || knownOrdering(right)))
    return raise(
      "TypeError",
      "unsupported operand type(s) for " + sign + ": '" + typeName(left) + "' and '" + typeName(right) + "'",
      at,
    );
  return withoutOperator(operator, sign, left, right, at);
}

/** Python's own types whose operators are all here, but for those of two sets. */
const COMPLETE: ReadonlySet<Value["kind"]> = new Set<Value["kind"]>([
  "int",
  "float",
  "complex",
  "later complex",
  "bool",
  "str",
  "list",
  "tuple",
  "none",
  "dict",
  "set",
  "frozenset",
  "range",
  "slice",
]);
const areComplete = (left: Value, right: Value): boolean =>
  COMPLETE.has(left.kind) && COMPLETE.has(right.kind) && !(isSet(left) && isSet(right));

/** Once both rich comparisons decline, ordinary Python classes have no further ordering slot. */
function knownOrdering(value: Value): boolean {
  return (
    COMPLETE.has(value.kind) ||
    value.kind === "wide" ||
    value.kind === "function" ||
    value.kind === "iterator" ||
    (value.kind === "instance" && !value.type.isFromLibrary && !value.type.order.some((base) => base.builtin))
  );
}

function withoutOperator(operator: ArithmeticOperator, sign: string, left: Value, right: Value, at: Node): never {
  const [one, other] = [typeName(left), typeName(right)];
  const mixedSet =
    isSetOperation(operator) && (isSet(left) || isSet(right)) && knownOrdering(left) && knownOrdering(right);
  if (
    !mixedSet &&
    (!areComplete(left, right) ||
      (left.kind !== "none" &&
        right.kind !== "none" &&
        !isComplex(left) &&
        !isComplex(right) &&
        !["+", "-", "/", "//", "**"].includes(operator)))
  )
    return refuse(`'${operator}' between ${one} and ${other} is not supported`, at);
  if (operator === "+" && ["str", "list", "tuple"].includes(one))
    return raise("TypeError", `can only concatenate ${one} (not "${other}") to ${one}`, at);
  return raise("TypeError", `unsupported operand type(s) for ${sign}: '${one}' and '${other}'`, at);
}

function scalarOperand(run: Evaluator, value: Value, method: string): Value {
  if (value.kind !== "instance" || !value.scalarValue) return value;
  const found = value.type.find(method);
  return found && found !== run.object.find(method) ? value : value.scalarValue;
}

export function comparison(run: Evaluator, operator: ComparisonOperator, left: Value, right: Value, at: Node): Value {
  const isNegated = operator === "!=" || operator === "is not" || operator === "not in";
  if (operator === "is" || operator === "is not") return bool(isSame(left, right) !== isNegated);
  if (operator === "in" || operator === "not in") return negatedIf(run, isNegated, contains(run, right, left, at));
  if (left.kind === "slice" && right.kind === "slice")
    return comparison(run, operator, tuple(sliceParts(left)), tuple(sliceParts(right)), at);
  if (left.kind === "cell" && right.kind === "cell") {
    const seen = new Set<Value>();
    while (left.kind === "cell" && right.kind === "cell") {
      if (seen.has(left)) return recursionError(run, at, "maximum recursion depth exceeded in comparison");
      seen.add(left);
      const a: Value | undefined = left.bindings.get(left.key),
        b: Value | undefined = right.bindings.get(right.key);
      if (!a || !b) return comparison(run, operator, int(a ? 1 : 0), int(b ? 1 : 0), at);
      left = a;
      right = b;
    }
    return comparison(run, operator, left, right, at);
  }
  // object provides ordering descriptors for introspection, but a scalar
  // subclass still inherits its numeric comparison unless it overrides it.
  const [own, reflected] = COMPARISON[operator]!;
  left = scalarOperand(run, left, own);
  right = scalarOperand(run, right, reflected);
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
      const a = left.kind === "memoryview" ? left : new MemoryView(left);
      const b = right.kind === "memoryview" ? right : new MemoryView(right);
      if (a.shape.length !== b.shape.length || a.shape.some((n, i) => n !== b.shape[i])) return bool(isNegated);
      if (a.code !== b.code || "efd?".includes(a.code)) {
        for (let i = 0; i < a.count; i++)
          if (!isKnownTrue(run, isItem(run, a.item(i, at), b.item(i, at), at), at)) return bool(isNegated);
        return bool(!isNegated);
      }
    }
    return compared(run.residual, operator, snapshot(left, at), snapshot(right, at))!;
  }
  if (operator === "==" || operator === "!=") {
    const same = isComplex(left)
      ? complexComparison(run, left, right, isNegated, at)
      : isComplex(right)
        ? complexComparison(run, right, left, isNegated, at)
        : undefined;
    if (same) return same;
  }
  if (left.kind === "split integer" || right.kind === "split integer")
    return splitComparison(run.residual, operator, left, right, at);
  const scalar = compared(run.residual, operator, left, right);
  if (scalar) return scalar;
  const trySide = (a: Value, method: string, b: Value) => {
    const result = run.special(a, method, [b], at) ?? (operator === "!=" ? unequal(run, a, b, at) : undefined);
    return result?.kind === "NotImplementedType" ? undefined : result;
  };
  const reverse =
    right.kind === "instance" &&
    left.kind === "instance" &&
    right.type !== left.type &&
    right.type.order.includes(left.type);
  const special = reverse
    ? (trySide(right, reflected, left) ?? trySide(left, own, right))
    : (trySide(left, own, right) ?? trySide(right, reflected, left));
  if (special) return special;
  if (operator !== "==" && operator !== "!=") {
    left = setPayload(left);
    right = setPayload(right);
    if (isSet(left) && isSet(right)) {
      const [a, b] = operator.startsWith("<") ? [left, right] : [right, left];
      return bool((operator.length === 2 || a.cells.size < b.cells.size) && allKeysIn(run, a, b, at));
    }
    if (isSequence(left) && isSequence(right) && right.kind === left.kind) {
      const [one, two] = [knownItems(left), knownItems(right)];
      return one && two ? itemsCompared(run, operator, one, two, at) : comparedLater(run, operator, left, right, at);
    }
    const names = [typeName(left), typeName(right)];
    if (knownOrdering(left) && knownOrdering(right))
      return raise("TypeError", `'${operator}' not supported between instances of '${names.join("' and '")}'`, at);
    return refuse(`'${operator}' between ${names.join(" and ")} is not supported`, at);
  }
  return negatedIf(run, isNegated, equal(run, left, right, at));
}

/** Without a method for `!=`, Python negates the one for `==`. */
function unequal(run: Evaluator, left: Value, right: Value, at: Node): Value | undefined {
  const isEqual = run.special(left, "__eq__", [right], at);
  return isEqual?.kind === "NotImplementedType" ? isEqual : isEqual && negation(run, truth(run, isEqual, at));
}

/** Explicit calls use the left operand alone. The comparison operator can also try the reflected method. */
export function objectComparison(run: Evaluator, name: "__eq__" | "__ne__"): Builtin {
  return {
    kind: "builtin",
    name,
    call: ({ values, keywords }, at) => {
      if (values.length !== 2 || keywords.size) return raise("TypeError", name + "() takes two arguments", at);
      const [left, right] = values;
      if (name === "__ne__") {
        const result = unequal(run, left!, right!, at);
        if (result) return result;
      }
      return isSame(left!, right!) ? bool(name === "__eq__") : run.builtins.get("NotImplemented")!;
    },
  };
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
  if (index >= 0 && index < right.length) return compareItems(run, operator, left[index]!, right[index]!, at);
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
  if (left.kind === "generic" || right.kind === "generic") {
    if (
      left.kind !== "generic" ||
      right.kind !== "generic" ||
      left.unpacked !== right.unpacked ||
      left.args.length !== right.args.length
    )
      return bool(false);
    return allEqual(run, [left.origin, ...left.args], [right.origin, ...right.args], at);
  }
  if (left.kind === "annotation" || right.kind === "annotation") {
    if (
      left.kind === "annotation" &&
      right.kind === "annotation" &&
      left.union &&
      right.union &&
      left.union.length === right.union.length
    )
      return allEqual(run, left.union, right.union, at);
    return bool(left === right);
  }
  if (left.kind === "code" && left === right) return bool(true);
  if (left.kind === "range" && right.kind === "range") return bool(isSame(rangeKey(left, at), rangeKey(right, at)));
  if (isSequence(left) && isSequence(right) && right.kind === left.kind) {
    const [one, two] = [knownItems(left), knownItems(right)];
    if (!one || !two) return comparedLater(run, "==", left, right, at);
    return one.length === two.length ? allEqual(run, one, two, at) : bool(false);
  }
  if ((left.kind === "dict" && right.kind === "dict") || (isSet(left) && isSet(right))) {
    const { cells } = right;
    if (left.cells.size !== cells.size) return bool(false);
    const others: Value[] = [];
    for (const key of namesIn(run, left, right, at)) {
      const value = cells.get(key);
      if (!value) return bool(false);
      others.push(value);
    }
    return allEqual(run, [...left.cells.values()], others, at);
  }
  if (left.kind === "method" && right.kind === "method")
    return bool(isSame(left.self, right.self) && isSame(left.callee, right.callee));
  if (left.kind === "builtin" && right.kind === "builtin" && left.self)
    return bool(left.self === right.self && left.name === right.name);
  if (BY_IDENTITY.has(left.kind) || BY_IDENTITY.has(right.kind)) return bool(isSame(left, right));
  const isKnown = (value: Value): boolean =>
    isScalar(value) || value.kind === "wide" || isBuffer(value) || value.kind === "tuple" || value.kind === "list";
  if ((areComplete(left, right) || (isKnown(left) && isKnown(right))) && typeName(left) !== typeName(right))
    return bool(false);
  return refuse(`'==' of a ${typeName(left)} and a ${typeName(right)} is not supported`, at);
}

/** Nested builtin containers recurse without entering a Python function.
 * Do not assume a repeated pair is a cycle: __eq__ may mutate either side. */
function compareItems(run: Evaluator, op: ComparisonOperator, left: Value, right: Value, at: Node): Value {
  try {
    return comparison(run, op, left, right, at);
  } catch (error) {
    if (isStackOverflow(error) && (left.kind === "dict" || isSequence(left)))
      return recursionError(run, at, "maximum recursion depth exceeded in comparison");
    throw error;
  }
}

/** Whether `value` is this item: the same object is, also a NaN. */
export const isItem = (run: Evaluator, item: Value, value: Value, at: Node): Value =>
  item === value ? bool(true) : compareItems(run, "==", item, value, at);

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
  if (container.kind === "instance" && container.sequenceValue && !container.type.find("__contains__"))
    container = container.sequenceValue;
  if (container.kind === "str" && value.kind === "instance" && value.strValue) value = value.strValue;
  if (
    container.kind === "none" ||
    container.kind === "builtin" ||
    container.kind === "wide" ||
    (isScalar(container) && typeName(container) !== "str") ||
    isComplex(container)
  ) {
    const name =
      container.kind === "builtin" ? (isType(container) ? "type" : "builtin_function_or_method") : typeName(container);
    return raise("TypeError", "argument of type '" + name + "' is not a container or iterable", at);
  }
  if (container.kind === "dict" || isSet(container)) {
    if (value.kind === "dynamic") return hasKey(run, container, value, at);
    return bool(
      container.cells.has(
        container.kind === "dict" ? lookupName(run, container, value, at) : memberName(run, container, value, at),
      ),
    );
  }
  if (container.kind === "str" && value.kind === "str") return bool(container.value.includes(value.value));
  if (container.kind === "str" && value.kind !== "dynamic")
    return raise("TypeError", `'in <string>' requires string as left operand, not ${typeName(value)}`, at);
  if (container.kind === "memoryview") {
    if (!container.check(at).shape.length)
      return raise("TypeError", "argument of type 'memoryview' is not a container or iterable", at);
    container.iterable(at);
    for (let i = 0; i < container.length; i++) {
      const current = container.item(i, at);
      if (isKnownTrue(run, isItem(run, current, value, at), at)) return bool(true);
    }
    return bool(false);
  }
  if (container.kind === "bytes" || container.kind === "bytearray") return containsByte(run, container, value, at);
  const own = run.special(container, "__contains__", [value], at);
  if (own) return truth(run, own, at);
  if (isSequence(container) && isScalar(value) && elementOf(container) === typeName(value)) {
    const items = knownItems(container);
    if (!items || [value, ...items].some(({ kind }) => kind === "dynamic"))
      return comparedLater(run, "in", value, container, at);
  }
  if (container.kind === "iterator" || container.kind === "instance" || container.kind === "class") {
    const it = iteratorOf(run, container, at);
    for (let i = 0; i < MAX_PASSES; i++) {
      const item = it.next(at);
      if (!item) return bool(false);
      if (isKnownTrue(run, isItem(run, item, value, at), at)) return bool(true);
    }
    return refuse("membership scan exceeds the iteration limit", at);
  }
  if (container.kind === "range") return bool(searchRange(run, container, value, "contains", at) >= 0n);
  if (!["tuple", "list", "view"].includes(container.kind))
    return refuse(`'in' a ${typeName(container)} is not supported`, at);
  return bool(run.iterate(container, at).some((item) => isKnownTrue(run, isItem(run, item, value, at), at)));
}

/** Only exact integers bypass equality callbacks. A non-integer can equal multiple elements. */
export function searchRange(
  run: Evaluator,
  range: Range,
  value: Value,
  mode: "index" | "contains" | "count",
  at: Node,
): bigint {
  let matches = 0n;
  const integral = value.kind === "int" || value.kind === "wide" || value.kind === "bool";
  if (integral) {
    const r = exactRange(range) ?? refuse("search of a range with dynamic bounds is not supported", at);
    const offset = BigInt(value.value) - r.first;
    const i = offset / r.by;
    if (offset % r.by === 0n && i >= 0n && i < r.count) return mode === "count" ? 1n : i;
  } else {
    const it = iteratorOf(run, range, at);
    for (let i = 0; ; i++) {
      const item = it.next(at);
      if (!item) break;
      if (i >= MAX_PASSES) refuse("range search exceeds the iteration limit", at);
      if (!isKnownTrue(run, isItem(run, item, value, at), at)) continue;
      if (mode !== "count") return BigInt(i);
      matches++;
    }
  }
  if (mode === "index")
    return raise(
      "ValueError",
      integral ? "range.index(x): x not in range" : "sequence.index(x): x not in sequence",
      at,
    );
  return mode === "count" ? matches : -1n;
}

/** The truth of `value`, of the type `bool`. */
export function truth(run: Evaluator, value: Value, at: Node): Scalar {
  if (value.kind === "NotImplementedType")
    return raise("TypeError", "NotImplemented should not be used in a boolean context", at);
  if (isScalar(value) && typeName(value) === "bool") return value;
  if (isComplex(value)) return complexComparison(run, value, int(0), true, at)!;
  if (value.kind === "range") {
    const n = knownLength(value);
    if (n !== undefined) return bool(n > 0);
  }
  if (value.kind === "memoryview") return bool(value.size(at) !== 0);
  if (value.kind === "split integer") return splitComparison(run.residual, "!=", value, int(0), at);
  if (value.kind === "wide" || isConstant(value) || value.kind === "bytes" || value.kind === "bytearray")
    return bool(Boolean(value.value));
  if (isNumber(value)) return compared(run.residual, "!=", value, int(0))!;
  if (isScalar(value)) return truth(run, lengthOf(run, value, at), at);
  if (value.kind === "none") return bool(false);
  if (value.kind === "instance" || value.kind === "class") {
    const own = run.special(value, "__bool__", [], at) ?? run.special(value, "__len__", [], at);
    if (own) return truth(run, own, at);
    return value.kind === "instance" && value.scalarValue ? truth(run, value.scalarValue, at) : bool(true);
  }
  return ["tuple", "list", "dict", "set", "frozenset", "view", "range"].includes(value.kind)
    ? truth(run, lengthOf(run, value, at), at)
    : bool(true);
}

export function lengthOf(run: Evaluator, value: Value, at: Node): Scalar {
  switch (value.kind) {
    case "memoryview":
      return int(value.size(at));
    case "bytearray":
    case "bytes":
      return int(value.value.length);
    case "str":
      return int(lettersOf(value).length);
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
    case "class":
    case "instance": {
      const own = run.special(value, "__len__", [], at);
      if (own && isScalar(own)) return own;
      if (!own && value.kind === "instance" && value.sequenceValue) return lengthOf(run, value.sequenceValue, at);
    }
  }
  const message = str(`object of type '${typeName(value)}' has no len()`);
  return run.raiseText("TypeError", message, at, { args: [message] });
}

function rangeLength(run: Evaluator, range: Range, at: Node): Scalar {
  const length = knownLength(range);
  if (length !== undefined)
    return typeof length === "bigint" || length > MAX_SSIZE
      ? raise("OverflowError", "Python int too large to convert to C ssize_t", at)
      : int(length);
  const { start, stop, step } = range;
  if (start.kind === "wide" || stop.kind === "wide") return refuse("a residual range requires scalar bounds", at);
  if (step.kind !== "int" || step.value !== 1) return refuse("the length of this range is not supported", at);
  const difference = calculated(run.residual, "-", stop, start, at)!;
  return difference.kind === "int"
    ? int(Math.max(0, difference.value))
    : run.residual.hold("int", run.residual.call("max", [run.residual.of(difference), run.residual.of(int(0))]));
}
