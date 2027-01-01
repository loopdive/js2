// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Call } from "./builtins.js";
import { raise } from "./errors.js";
import { operated } from "./operators.js";
import { compared } from "./scalars.js";
import { int, isComplex, isNumber, str, tuple, typeName, type Value } from "./values.js";
import type { Node } from "../syntax.js";
import type { Evaluator } from "./evaluator.js";
import { modularPower } from "./wide-integers.js";

/** Only a new reflected implementation on a strict subclass gets priority.
 * A declined method is never invoked again, even if the other side declines too. */
function slots(left: Value, right: Value, reflected: string, attempt: (reverse: boolean) => Value | undefined) {
  const first = owner(left),
    second = owner(right);
  if (first === second) return attempt(false);
  const base = payload(right);
  const reverse =
    second &&
    second.find(reflected) !== first?.find(reflected) &&
    (first ? second.order.includes(first) : base !== right && typeName(base) === typeName(left));
  return reverse ? (attempt(true) ?? attempt(false)) : (attempt(false) ?? attempt(true));
}

export function powerModulo(run: Evaluator, left: Value, right: Value, modulus: Value, at: Node): Value {
  const a = payload(left),
    b = payload(right),
    m = payload(modulus);
  const numbers = () => (numeric(a) && numeric(b) && numeric(m) ? modularPower(a, b, m, at) : undefined);
  const result = slots(left, right, "__rpow__", (reflected) => {
    const value = reflected
      ? run.special(right, "__rpow__", [left, modulus], at)
      : run.special(left, "__pow__", [right, modulus], at);
    if (value) return value.kind === "NotImplementedType" ? undefined : value;
    if (isComplex(a) || isComplex(b) || isComplex(m)) return raise("ValueError", "complex modulo", at);
    return numbers();
  });
  return (
    result ??
    raise(
      "TypeError",
      "unsupported operand type(s) for ** or pow(): '" +
        typeName(left) +
        "', '" +
        typeName(right) +
        "', '" +
        typeName(modulus) +
        "'",
      at,
    )
  );
}

const owner = (v: Value) => (v.kind === "instance" ? v.type : v.kind === "class" ? v.metaclass : undefined);
const payload = (v: Value) => (v.kind === "instance" ? (v.scalarValue ?? v) : v);
const numeric = (v: Value) => v.kind === "wide" || v.kind === "split integer" || isNumber(v);

/** Only the built-in numeric slots decompose divmod into floor division and remainder. */
export const divmod: Call = (run, args, at, keywords) => {
  if (keywords.size) return raise("TypeError", "divmod() takes no keyword arguments", at);
  if (args.length !== 2) return raise("TypeError", "divmod expected 2 arguments, got " + args.length, at);
  const left = args[0]!,
    right = args[1]!;
  const a = payload(left),
    b = payload(right);
  const numbers = () => {
    if (b.kind === "dynamic")
      run.assert(compared(run.residual, "!=", b, int(0))!, "ZeroDivisionError", str("division by zero"), at);
    else if (b.kind === "wide" ? !b.value : isNumber(b) && Number(b.value) === 0)
      return raise("ZeroDivisionError", "division by zero", at);
    return tuple([operated(run, "//", a, b, at), operated(run, "%", a, b, at)]);
  };
  if (a === left && b === right && numeric(a) && numeric(b)) return numbers();

  const result = slots(left, right, "__rdivmod__", (reflected) => {
    const result = reflected
      ? run.special(right, "__rdivmod__", [left], at)
      : run.special(left, "__divmod__", [right], at);
    if (result) return result.kind === "NotImplementedType" ? undefined : result;
    // int declines a float operand so the float slot gets its turn.
    if (
      numeric(a) &&
      numeric(b) &&
      (typeName(reflected ? b : a) === "float" || typeName(reflected ? a : b) !== "float")
    )
      return numbers();
    return undefined;
  });
  return (
    result ??
    raise(
      "TypeError",
      "unsupported operand type(s) for divmod(): '" + typeName(left) + "' and '" + typeName(right) + "'",
      at,
    )
  );
};
