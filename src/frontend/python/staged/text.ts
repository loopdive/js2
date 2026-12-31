// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The texts of values: `str`, `repr`, f-strings and `%`. */
import { refuse } from "../diagnostics.js";
import { percentParts } from "../percent.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { elementsOf, elementsOfView } from "./iteration.js";
import { calledLater } from "./scalars.js";
import {
  type Arguments,
  type Dynamic,
  int,
  isConstant,
  isScalar,
  type LaterList,
  ListObject,
  type Scalar,
  str,
  typeName,
  type Value,
} from "./values.js";

const isText = (value: Value | undefined): value is Scalar =>
  value?.kind === "str" || (value?.kind === "dynamic" && value.type === "str");

/** The shortest text that reads as the same float, as Python writes it. */
export function floatText(value: number): string {
  if (Number.isNaN(value)) return "nan";
  if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
  if (Object.is(value, -0)) return "-0.0";
  const [digits, exponent] = value.toExponential().split("e") as [string, string];
  const power = Number(exponent);
  if (power < -4 || power >= 16) return `${digits}e${power < 0 ? "-" : "+"}${String(Math.abs(power)).padStart(2, "0")}`;
  const plain = /e/.test(String(value))
    ? value.toFixed(-power + digits.replace(/[-.]/g, "").length - 1)
    : String(value);
  return plain.includes(".") ? plain : `${plain}.0`;
}

export function textOf(run: Evaluator, value: Value, at: Node): Scalar {
  if (isText(value)) return value;
  if (isScalar(value) && !isConstant(value)) return laterText(run, value);
  if (value.kind === "instance") {
    const own = run.special(value, "__str__", [], at);
    if (isText(own)) return own;
    if (own) return raise("TypeError", `__str__ returned non-string (type ${typeName(own)})`, at);
  }
  return reprOf(run, value, at);
}

const laterText = (run: Evaluator, value: Dynamic): Scalar =>
  run.residual.once(`str(${value.name})`, () =>
    run.residual.hold("str", run.residual.call("str", [run.residual.of(value)])),
  );

export function reprOf(run: Evaluator, value: Value, at: Node): Scalar {
  const several = (items: readonly Value[], open: string, close: string): Scalar =>
    joined(run, [
      str(open),
      ...items.flatMap((item, index) => (index ? [str(", "), reprOf(run, item, at)] : [reprOf(run, item, at)])),
      str(close),
    ]);
  switch (value.kind) {
    case "str":
      return str(quoted(value.value));
    case "bytes":
      return str("b" + quoted(value.value, true));
    case "bytearray":
      return str("bytearray(b" + quoted(value.value, true) + ")");
    case "int":
      return str(String(value.value));
    case "float":
      return str(floatText(value.value));
    case "bool":
      return str(value.value ? "True" : "False");
    case "none":
      return str("None");
    case "tuple":
      if (value.shownAs) return several([new ListObject(value.items)], `${value.shownAs}(`, ")");
      return several(value.items, "(", value.items.length === 1 ? ",)" : ")");
    case "list":
      return value.known
        ? several(value.known, "[", "]")
        : run.residual.hold("str", run.residual.call("str", [run.residual.of(value.content as LaterList)]));
    case "dict": {
      const [open, close] = value.attributes ? ["OrderedDict(", ")"] : ["", ""];
      if (open && !value.cells.size) return str(open + close);
      return joined(run, [
        str(`${open}{`),
        ...value
          .entries()
          .flatMap(([key, item], index) => [
            str(index ? ", " : ""),
            reprOf(run, key, at),
            str(": "),
            reprOf(run, item, at),
          ]),
        str(`}${close}`),
      ]);
    }
    case "NotImplementedType":
      return str("NotImplemented");
    case "set":
      return value.cells.size ? several(elementsOf(value, at), "{", "}") : str("set()");
    case "frozenset":
      return value.cells.size ? several(elementsOf(value, at), "frozenset({", "})") : str("frozenset()");
    case "view":
      return several([new ListObject(elementsOfView(value))], `${value.name}(`, ")");
    case "range": {
      const { start, stop, step } = value;
      return several(step.kind === "int" && step.value === 1 ? [start, stop] : [start, stop, step], "range(", ")");
    }
    case "dynamic":
      if (value.type === "int" || value.type === "float" || value.type === "bool") return laterText(run, value);
      if (value.type === "str") return calledLater(run.residual, "str", "repr", [value]);
      break;
    case "class": {
      const module = value.find("__module__");
      if (module?.kind === "str") return str(`<class '${module.value}.${value.name}'>`);
      if (!value.isFromLibrary) return str(`<class '__main__.${value.name}'>`);
      break;
    }
    case "instance": {
      const own = run.special(value, "__repr__", [], at);
      if (isText(own)) return own;
      if (own) return raise("TypeError", `__repr__ returned non-string (type ${typeName(own)})`, at);
    }
  }
  const described = run.live?.describe(value);
  if (described !== undefined) return str(described);
  return refuse(`the text of a ${value.kind === "instance" ? value.type.name : value.kind} is not supported`, at);
}

const SHORT_ESCAPES: Readonly<Record<string, string>> = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };

function quoted(text: string, asciiOnly = false): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  const escaped = [...text].map((char) => {
    if (char === "\\" || char === quote) return `\\${char}`;
    if (asciiOnly ? char >= " " && char <= "~" : char === " " || !/[\p{C}\p{Z}]/u.test(char)) return char;
    const code = char.codePointAt(0)!;
    const [mark, size] = code < 0x100 ? ["x", 2] : code < 0x10000 ? ["u", 4] : ["U", 8];
    return SHORT_ESCAPES[char] ?? `\\${mark}${code.toString(16).padStart(size as number, "0")}`;
  });
  return quote + escaped.join("") + quote;
}

/** The texts one behind the other. */
export function joined(run: Evaluator, parts: readonly Scalar[]): Scalar {
  const merged: Scalar[] = [];
  for (const part of parts) {
    const last = merged.at(-1);
    if (last?.kind === "str" && part.kind === "str") merged[merged.length - 1] = str(last.value + part.value);
    else if (part.kind !== "str" || part.value) merged.push(part);
  }
  if (!merged.length) return str("");
  if (merged.length === 1) return merged[0]!;
  const { residual } = run;
  return residual.hold("str", residual.make({ kind: "format", parts: merged.map((part) => residual.of(part)) }));
}

const SPEC = /^(?:(.)?([<>^]))?([+ ])?(0)?(\d+)?([,_])?(?:\.(\d+))?([a-zA-Z%])?$/;

/** `format(value, spec)`. */
export function formatted(run: Evaluator, value: Value, spec: string, at: Node): Scalar {
  const own = run.special(value, "__format__", [str(spec)], at);
  if (isText(own)) return own;
  if (!spec) return textOf(run, value, at);
  if (!isScalar(value)) return refuse(`a format of a ${typeName(value)} is not supported`, at);
  if (!isConstant(value)) return laterFormatted(run, value, spec);
  const [, fill = " ", align, sign = "", zero, width, separator, precision, type] =
    SPEC.exec(spec) ?? refuse(`the format '${spec}' is not supported`, at);
  if (zero && separator) refuse("zeros with a separator are not supported", at);
  const body = formattedNow(
    value,
    { separator, type, precision: precision === undefined ? undefined : Number(precision) },
    spec,
    at,
  );
  const signed = typeof value.value === "number" && !body.startsWith("-") ? sign + body : body;
  const size = Number(width ?? 0);
  if (size && /[\ud800-\udfff]/.test(signed)) refuse("a width for a character beyond U+FFFF is not supported", at);
  if (zero && !align && value.kind === "str") return str(signed.padEnd(size, "0"));
  if (zero && !align)
    return str(signed.replace(/^([-+ ]?)(.*)$/, (_, first, rest) => first + rest.padStart(size - first.length, "0")));
  const side = align ?? (value.kind === "str" ? "<" : ">");
  if (side === "<") return str(signed.padEnd(size, fill));
  if (side === ">") return str(signed.padStart(size, fill));
  const before = Math.floor(Math.max(0, size - signed.length) / 2);
  return str((fill.repeat(before) + signed).padEnd(size, fill));
}

/** The program that is left does it (`formats.ts`). */
function laterFormatted({ residual }: Evaluator, value: Scalar, spec: string): Scalar {
  const parts = [residual.make({ kind: "str", value: spec })];
  const one = { value: residual.of(value), conversion: undefined, spec: residual.make({ kind: "format", parts }) };
  const formatted = residual.make({ kind: "formatted", ...one });
  return residual.hold("str", residual.make({ kind: "format", parts: [formatted] }));
}

interface Format {
  readonly separator: string | undefined;
  readonly type: string | undefined;
  readonly precision: number | undefined;
}

function formattedNow(
  value: Extract<Scalar, { value: unknown }>,
  { separator, type, precision }: Format,
  spec: string,
  at: Node,
): string {
  if (value.kind === "str" && (type === undefined || type === "s")) return value.value.slice(0, precision);
  if (value.kind === "str") return refuse(`the format '${spec}' is not supported for a str`, at);
  const number = Number(value.value);
  const grouped = (text: string): string =>
    separator ? text.replace(/^-?\d+/, (digits) => digits.replace(/\B(?=(\d{3})+$)/g, separator)) : text;
  if (type === undefined && precision === undefined && value.kind !== "float") return grouped(String(number));
  switch (type) {
    case "d":
      if (value.kind !== "float") return grouped(String(number));
      break;
    case "f":
    case "%":
      return grouped(fixed(type === "%" ? number * 100 : number, precision ?? 6)) + (type === "%" ? "%" : "");
    case "e":
      return exponential(number, precision ?? 6, at);
  }
  return refuse(`the format '${spec}' is not supported`, at);
}

/** 50 digits behind those of the result that lie in the middle between two results. */
const TIE = /50{49}$/;

function exponential(value: number, digits: number, at: Node): string {
  if (!Number.isFinite(value)) return floatText(value);
  if (digits > 50 || TIE.test(value.toExponential(digits + 50).replace(/e.*$/, "")))
    return refuse("this format of this number is not supported", at);
  return value.toExponential(digits).replace(/e([-+])(\d)$/, "e$10$2");
}

/** With the digits of the exact value, of which `toFixed` gives as many as it is asked for. */
export const fixed = (value: number, digits: number): string =>
  Number.isFinite(value) ? (Object.is(value, -0) ? "-" : "") + roundedHalfEven(value, digits) : floatText(value);

/** `toFixed` rounds a tie away from zero, Python to the even digit. */
function roundedHalfEven(value: number, digits: number): string {
  // From here on `toFixed` answers with an exponent.
  if (Math.abs(value) >= 1e21) return String(BigInt(value)) + (digits ? `.${"0".repeat(digits)}` : "");
  const rounded = value.toFixed(digits);
  if (digits > 50) return rounded;
  const exact = value.toFixed(Math.min(100, digits + 50));
  const tail = exact.slice(exact.length - 50);
  if (!TIE.test(tail)) return rounded;
  const shorter = exact.slice(0, exact.length - 50).replace(/\.$/, "");
  return /[02468]$/.test(shorter) ? shorter : rounded;
}

const FIELD = /\{\{|\}\}|\{(\w*)(?:!([rs]))?(?::([^{}]*))?\}|[{}]/g;

/** `text.format(...)` with fields that are a name, a number or nothing. */
export function filled(run: Evaluator, text: string, { values, keywords }: Arguments, at: Node): Scalar {
  const parts: Scalar[] = [];
  let [end, next] = [0, 0];
  for (const match of text.matchAll(FIELD)) {
    const [all, name, conversion, spec = ""] = match;
    parts.push(str(text.slice(end, match.index)));
    end = match.index + all.length;
    if (all === "{{" || all === "}}") parts.push(str(all[0]!));
    else if (name === undefined) refuse("this field in a text for format() is not supported", at);
    else {
      const isNumber = /^\d*$/.test(name);
      if (isNumber && name && next) refuse("fields with and without a number are not supported together", at);
      const value = isNumber ? values[name ? Number(name) : next++] : keywords.get(name);
      if (!value && !isNumber) return run.raiseText("KeyError", str(quoted(name)), at, { args: [str(name)] });
      if (!value)
        return raise("IndexError", `Replacement index ${name || next - 1} out of range for positional args tuple`, at);
      const shown = conversion === "r" ? reprOf(run, value, at) : conversion === "s" ? textOf(run, value, at) : value;
      parts.push(formatted(run, shown, spec, at));
    }
  }
  return joined(run, [...parts, str(text.slice(end))]);
}

/** `text % values` */
export function percentFormatted(run: Evaluator, text: string, value: Value, at: Node): Scalar {
  const values = value.kind === "tuple" ? [...value.items] : [value];
  const parts = percentParts(text, at).map((part) => {
    if (typeof part === "string") return str(part);
    const given = values.shift() ?? refuse("not enough arguments for format string", at);
    const { code, spec } = part;
    const isNumeral = code !== "s" && code !== "r";
    const next = (isNumeral && run.special(given, code === "d" ? "__int__" : "__float__", [], at)) || given;
    if (!isNumeral) return formatted(run, (code === "s" ? textOf : reprOf)(run, next, at), spec, at);
    const isInt = next.kind === "float" && spec.endsWith("d");
    return formatted(run, isInt ? int(Math.trunc(next.value)) : next, spec, at);
  });
  if (values.length) refuse("not all arguments converted during string formatting", at);
  return joined(run, parts);
}
