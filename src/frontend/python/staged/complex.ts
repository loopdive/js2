// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** complex(), complex.from_number(), and number protocols shared with struct. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { asPair, complexComparison, complexOperation } from "./complex-arithmetic.js";
import { calculated, negated } from "./scalars.js";
import { raise } from "./errors.js";
import { type Evaluator, positional } from "./evaluator.js";
import { deprecate } from "./standard/warnings.js";
import { numericMethod } from "./number-conversions.js";
import {
  Instance,
  type ClassObject,
  isComplex,
  isNumber,
  component,
  type PythonComplex,
  complex,
  float,
  str,
  tuple,
  type Complex,
  typeName,
  type Value,
} from "./values.js";
import { formatted } from "./text.js";
import { classWith } from "./objects.js";
import { takes } from "./signatures.js";
import type { Call } from "./builtins.js";

export function asComplex(run: Evaluator, value: Value, at: Node, allowComplex = true): PythonComplex | undefined {
  const pair = asPair(run, value, at);
  if (pair) return pair;
  if (allowComplex) {
    const result = run.special(value, "__complex__", [], at);
    if (result) {
      if (isComplex(result)) return result;
      if (result.kind === "instance" && result.complexValue) {
        deprecate(
          run,
          "__complex__ returned non-complex (type " +
            typeName(result) +
            ").  " +
            "The ability to return an instance of a strict subclass of complex " +
            "is deprecated, and may be removed in a future version of Python.",
          at,
        );
        return result.complexValue;
      }
      return raise("TypeError", "__complex__ returned non-complex (type " + typeName(result) + ")", at);
    }
  }
  if (value.kind === "instance" && value.complexValue) return value.complexValue;
  const real = numericMethod(run, value, "__float__", at) ?? numericMethod(run, value, "__index__", at);
  return real && asPair(run, real, at);
}

function parse(run: Evaluator, source: string, at: Node): Complex {
  const malformed = () => raise("ValueError", "complex() arg is a malformed string", at);
  if (/[^\x20-\x7e]/.test(source)) {
    const clean = run.call(run.textMethods().get("_decimal_text")!, positional(str(source)), at);
    if (clean.kind !== "str") return refuse("complex() needs known digits", at);
    source = clean.value;
  }
  let text = source.trim();
  if (text.startsWith("(") && text.endsWith(")")) text = text.slice(1, -1).trim();
  if (/(?<![0-9])_|_(?![0-9])/.test(text)) return malformed();
  text = text.replaceAll("_", "");
  const part = (s: string): number => {
    if (/^[+-]?inf(inity)?$/i.test(s)) return s[0] === "-" ? -Infinity : Infinity;
    if (/^[+-]?nan$/i.test(s)) {
      const bits = new DataView(new ArrayBuffer(8));
      bits.setUint32(0, s[0] === "-" ? 0xfff80000 : 0x7ff80000);
      return bits.getFloat64(0);
    }
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return malformed();
    return Number(s);
  };
  if (!/[jJ]$/.test(text)) return complex(part(text), 0);
  text = text.slice(0, -1);
  let split = 0;
  for (let i = 1; i < text.length; i++)
    if ("+-".includes(text[i]!) && !"eE".includes(text[i - 1]!)) {
      split = i;
      break;
    }
  let imag = text.slice(split);
  if (!imag || imag === "+" || imag === "-") imag += "1";
  return complex(split ? part(text.slice(0, split)) : 0, part(imag));
}

export const constructComplex: Call = (run, args, at, keywords) => {
  const error = (message: string) => raise("TypeError", message, at);
  const count = args.length + keywords.size;
  if (count > 2) return error("complex() takes at most 2 arguments (" + count + " given)");
  for (const key of keywords.keys()) {
    if (key !== "real" && key !== "imag") return error("complex() got an unexpected keyword argument '" + key + "'");
    if (args.length && key === "real") return error("argument for complex() given by name ('real') and position (1)");
  }
  if (args.length === 1 && !keywords.size) {
    const value = args[0]!;
    if (value.kind === "str") return parse(run, value.value, at);
    return (
      asComplex(run, value, at) ?? error("complex() argument must be a string or a number, not " + typeName(value))
    );
  }
  const first = args[0] ?? keywords.get("real") ?? float(0);
  const second = args[1] ?? keywords.get("imag");
  const diagnostic = (part: string, value: Value) =>
    "complex() argument '" + part + "' must be a real number, not " + typeName(value);
  // Only the first argument uses __complex__. A converted value contributes
  // its imaginary part even if the original object was not a complex subclass.
  const realProtocol = (v: Value) =>
    isNumber(v) ||
    v.kind === "wide" ||
    (v.kind === "instance" && (v.type.find("__float__") || v.type.find("__index__")));
  const fromComplex = !!payload(first) || (first.kind === "instance" && !!first.type.find("__complex__"));
  const a = asComplex(run, first, at) ?? error(diagnostic("real", first));
  if (second && !payload(second) && !realProtocol(second)) return error(diagnostic("imag", second));
  if (fromComplex && !realProtocol(first)) deprecate(run, diagnostic("real", first), at);
  if (!second) return a.kind === "complex" ? complex(a.real, a.imag) : a;
  const imaginary = payload(second);
  if (imaginary) deprecate(run, diagnostic("imag", second), at);
  const b = imaginary ?? asComplex(run, second, at, false) ?? error(diagnostic("imag", second));
  if (a.kind === "later complex" || b.kind === "later complex") {
    const x = component(a, "real"),
      y = component(b, "real");
    return {
      kind: "later complex",
      real: imaginary ? calculated(run.residual, "-", x, component(b, "imag"), at)! : x,
      imag: fromComplex ? calculated(run.residual, "+", component(a, "imag"), y, at)! : y,
    };
  }
  return complex(imaginary ? a.real - b.imag : a.real, fromComplex ? a.imag + b.real : b.real);
};

function payload(v: Value): PythonComplex | undefined {
  return isComplex(v) ? v : v.kind === "instance" ? v.complexValue : undefined;
}

export function complexClass(run: Evaluator): ClassObject {
  const base = classWith(run, "complex", {
    __new__: takes(
      [1, Infinity],
      (run, [type, ...args], at, kw) => {
        const value = constructComplex(run, args, at, kw);
        if (type === base.builtin) return value;
        if (type?.kind !== "class" || !type.order.includes(base) || !isComplex(value))
          return raise("TypeError", "complex.__new__() needs a complex subclass", at);
        return new Instance(type, undefined, undefined, value);
      },
      "**",
    ),
  });
  base.builtin = run.builtins.get("complex");
  return base;
}

const binary = new Map([
  ["__add__", "+"],
  ["__sub__", "-"],
  ["__mul__", "*"],
  ["__truediv__", "/"],
  ["__pow__", "**"],
]);
const comparisons = new Set(["__eq__", "__ne__", "__lt__", "__gt__", "__le__", "__ge__"]);
export function complexAttribute(run: Evaluator, object: Value, name: string): Value | undefined {
  const self = payload(object);
  if (self && (name === "real" || name === "imag")) return component(self, name);
  if (!self && name === "from_number")
    return {
      kind: "builtin",
      name,
      call: ({ values, keywords }, at) => {
        if (values.length !== 1 || keywords.size)
          return raise(
            "TypeError",
            "complex.from_number() takes exactly one argument (" + values.length + " given)",
            at,
          );
        const v = values[0]!;
        const z = asComplex(run, v, at) ?? raise("TypeError", "must be real number, not " + typeName(v), at);
        return object.kind === "class" ? new Instance(object, undefined, undefined, z) : z;
      },
    };
  if (self && name === "__format__")
    return {
      kind: "builtin",
      name,
      call: ({ values, keywords }, at) => {
        if (values.length !== 1 || keywords.size || values[0]?.kind !== "str")
          return raise("TypeError", "__format__ requires a string", at);
        return formatted(run, self, values[0].value, at);
      },
    };
  const compare = comparisons.has(name);
  const operation = binary.get(name);
  if (!operation && !compare && !["conjugate", "__complex__", "__getnewargs__"].includes(name)) return undefined;
  return {
    kind: "builtin",
    name,
    call: ({ values, keywords }, at) => {
      const z = self ?? (values[0] && payload(values[0]));
      if (!z || keywords.size || values.length !== Number(!self) + Number(compare || !!operation))
        return raise("TypeError", "invalid arguments for complex." + name, at);
      if (name === "conjugate")
        return z.kind === "complex" ? complex(z.real, -z.imag) : { ...z, imag: negated(run.residual, z.imag, at) };
      if (name === "__complex__") return z;
      if (name === "__getnewargs__") return tuple([component(z, "real"), component(z, "imag")]);
      const other = values[values.length - 1]!;
      const result = operation
        ? complexOperation(run, operation, z, other, at)
        : name === "__eq__" || name === "__ne__"
          ? complexComparison(run, z, other, name === "__ne__", at)
          : undefined;
      return result ?? run.builtins.get("NotImplemented")!;
    },
  };
}
