// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Call } from "./builtins.js";
import { raise } from "./errors.js";
import { operated } from "./operators.js";
import { compared } from "./scalars.js";
import { int, isNumber, str, tuple, typeName, type Value } from "./values.js";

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

  const first = owner(left),
    second = owner(right);
  // Only a new reflected implementation on a strict subclass gets priority.
  const reverse =
    second &&
    second !== first &&
    second.find("__rdivmod__") !== first?.find("__rdivmod__") &&
    (first ? second.order.includes(first) : b !== right && typeName(b) === typeName(left));
  const attempt = (reflected: boolean) => {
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
  };
  const result = reverse
    ? (attempt(true) ?? attempt(false))
    : (attempt(false) ?? (first !== second ? attempt(true) : undefined));
  return (
    result ??
    raise(
      "TypeError",
      "unsupported operand type(s) for divmod(): '" + typeName(left) + "' and '" + typeName(right) + "'",
      at,
    )
  );
};
