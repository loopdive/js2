// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The texts of values: `str`, `repr`, f-strings and `%`. */
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import {
  type Arguments,
  type Dynamic,
  int,
  isConstant,
  isScalar,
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
      return several(value.items, "[", "]");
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
    case "dynamic":
      if (value.type === "int" || value.type === "float" || value.type === "bool" || value.type === "list[int]")
        return laterText(run, value);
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
    }
  }
  return refuse(`the text of a ${value.kind === "instance" ? value.type.name : value.kind} is not supported`, at);
}

const SHORT_ESCAPES: Readonly<Record<string, string>> = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };

function quoted(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  const escaped = [...text].map((char) => {
    if (char === "\\" || char === quote) return `\\${char}`;
    if (char === " " || !/[\p{C}\p{Z}]/u.test(char)) return char;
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
  const [, fill = " ", align, sign = "", zero, width, separator, precision, type] =
    SPEC.exec(spec) ?? refuse(`the format '${spec}' is not supported`, at);
  if (zero && separator) refuse("zeros with a separator are not supported", at);
  if (!isConstant(value)) {
    const format = {
      fill,
      align: zero && !align ? "=" : (align ?? ">"),
      sign: sign || "-",
      width,
      separator,
      precision,
    };
    return formattedLater(run, value, { ...format, fill: zero && !align ? "0" : fill, type }, spec, at);
  }
  const body = formattedNow(
    value,
    { separator, type, precision: precision === undefined ? undefined : Number(precision) },
    spec,
    at,
  );
  const signed = typeof value.value === "number" && !body.startsWith("-") ? sign + body : body;
  const size = Number(width ?? 0);
  if (zero && !align && value.kind === "str") return str(signed.padEnd(size, "0"));
  if (zero && !align)
    return str(signed.replace(/^([-+ ]?)(.*)$/, (_, first, rest) => first + rest.padStart(size - first.length, "0")));
  const side = align ?? (value.kind === "str" ? "<" : ">");
  if (side === "<") return str(signed.padEnd(size, fill));
  if (side === ">") return str(signed.padStart(size, fill));
  const before = Math.floor(Math.max(0, size - signed.length) / 2);
  return str((fill.repeat(before) + signed).padEnd(size, fill));
}

interface FullFormat extends Omit<Format, "precision"> {
  readonly fill: string;
  readonly align: string;
  readonly sign: string;
  readonly width: string | undefined;
  readonly precision: string | undefined;
}

/** The residual program formats the number. */
function formattedLater(run: Evaluator, value: Value, format: FullFormat, spec: string, at: Node): Scalar {
  const isInt = typeName(value) === "int";
  const type = format.type ?? (isInt ? "d" : "");
  const isSupported = isInt ? /^[defg%]$/.test(type) : typeName(value) === "float" && /^[efg%]$/.test(type);
  const digits = type === "d" ? 0 : Math.max(Number(format.precision ?? 6), type === "g" ? 1 : 0);
  const width = Number(format.width ?? 0);
  if (!isSupported || (type === "d" && format.precision) || digits > 50 || width > 500 || format.fill > "~")
    return refuse(`the format '${spec}' of a ${typeName(value)} known only at run time is not supported`, at);
  const { type: _, precision: __, ...rest } = format;
  const code = (letter: string | undefined): Value => int(letter ? letter.charCodeAt(0) : 0);
  const options = [code(type), int(digits), code(rest.sign), code(rest.separator), code(rest.align), code(rest.fill)];
  const args = { values: [value, ...options, int(width)], keywords: new Map() };
  return run.call(run.importModule("_formats", at).cells.get("number")!, args, at) as Scalar;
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
  const parts: Scalar[] = [];
  let end = 0;
  for (const match of text.matchAll(/%(?:%|([-+ 0]*)(\d*)(?:\.(\d+))?([a-zA-Z]))/g)) {
    parts.push(str(text.slice(end, match.index)));
    end = match.index + match[0].length;
    const [all, flags = "", width = "", precision, type] = match;
    if (all === "%%") {
      parts.push(str("%"));
      continue;
    }
    const given = values.shift() ?? refuse("not enough arguments for format string", at);
    const next = (type !== "s" && run.special(given, type === "d" ? "__int__" : "__float__", [], at)) || given;
    const spec = `${flags.includes("-") ? "<" : ""}${flags.replace("-", "")}${width}${precision ? `.${precision}` : ""}`;
    if (type === "s") {
      const place = width ? `${flags.includes("-") ? "<" : ">"}${width}` : "";
      parts.push(formatted(run, textOf(run, next, at), place + (precision ? `.${precision}` : ""), at));
    } else
      parts.push(
        formatted(
          run,
          next.kind === "float" && type === "d" ? int(Math.trunc(next.value)) : next,
          `${spec}${type}`,
          at,
        ),
      );
  }
  if (values.length) refuse("not all arguments converted during string formatting", at);
  return joined(run, [...parts, str(text.slice(end))]);
}
