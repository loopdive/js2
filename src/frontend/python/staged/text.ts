// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The texts of values: `str`, `repr`, f-strings and `%`. */
import { createdModuleRepr } from "./module-attributes.js";
import { typeText } from "./generics.js";
import { machineOf } from "./suspension.js";
import { escapedCode } from "../escapes.js";
import { refuse } from "../diagnostics.js";
import { aligned, complexText, decimalDigits, floatText, fixed, integerText, numericText } from "./numeric-text.js";
import { FORMATS_MODULE } from "../library.js";
import type { Node } from "../syntax.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import { elementsOf, elementsOfView } from "./iteration.js";
import { calledLater } from "./scalars.js";
import {
  type Builtin,
  type Arguments,
  type Dynamic,
  isConstant,
  isScalar,
  isType,
  type LaterComplex,
  type LaterList,
  ListObject,
  type Scalar,
  sliceParts,
  str,
  typeName,
  type Value,
} from "./values.js";

const printers = new WeakMap<Evaluator, Map<Builtin, Builtin>>();
/** Dispatch tables such as pprint's key their printers by the unbound method. */
export function builtinRepr(run: Evaluator, owner: Builtin): Builtin {
  let representations = printers.get(run);
  if (!representations) printers.set(run, (representations = new Map()));
  const known = representations.get(owner);
  if (known) return known;
  const method: Builtin = {
    kind: "builtin",
    name: "__repr__",
    call: ({ values, keywords }, at) => {
      if (values.length !== 1 || keywords.size) return raise("TypeError", "__repr__() takes one argument", at);
      const self = values[0]!;
      const plain = self.kind === "instance" ? (self.container ?? self.scalarValue ?? self.tupleValue ?? self) : self;
      if (
        typeName(plain) !== owner.name &&
        !(plain.kind === "dict" && ["OrderedDict", "defaultdict"].includes(owner.name))
      )
        return raise("TypeError", "descriptor '__repr__' requires a '" + owner.name + "' object", at);
      return reprOf(run, plain, at);
    },
  };
  representations.set(owner, method);
  return method;
}

const isText = (value: Value | undefined): value is Scalar =>
  value?.kind === "str" || (value?.kind === "dynamic" && value.type === "str");

export function textOf(run: Evaluator, value: Value, at: Node): Scalar {
  if (isText(value)) return value;
  if (isScalar(value) && !isConstant(value)) return laterText(run, value);
  if (value.kind === "class" || value.kind === "instance") {
    if (value.kind === "instance" && value.strValue && value.type.find("__str__") === run.object.find("__str__"))
      return value.strValue;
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

function complexLater({ residual }: Evaluator, z: LaterComplex, spec: string): Scalar {
  const values = [residual.of(z.real), residual.of(z.imag)];
  if (spec) values.push(residual.of(str(spec)));
  return residual.hold("str", residual.callIn(FORMATS_MODULE, spec ? "complex_format" : "complex_repr", values));
}

const displayingSets = new WeakSet<object>();

export function reprOf(run: Evaluator, value: Value, at: Node, setName?: string): Scalar {
  if (value.kind === "module") {
    const text = createdModuleRepr(run, value, at);
    if (text) return text;
  }
  if (value.kind === "instance" || value.kind === "iterator") {
    const machine = machineOf(value);
    if (machine || (value.kind === "instance" && value.type === run.object)) {
      const address = run.identities.id(value, at);
      const label =
        !machine || (value.kind === "iterator" && value.name !== "generator")
          ? ""
          : (machine.fn?.qualifiedName ?? "<genexpr>") + " ";
      if (address.kind === "int")
        return str("<" + typeName(value) + " object " + label + "at 0x" + address.value.toString(16) + ">");
    }
  }
  const several = (items: readonly Value[], open: string, close: string): Scalar =>
    joined(run, [
      str(open),
      ...items.flatMap((item, index) => (index ? [str(", "), reprOf(run, item, at)] : [reprOf(run, item, at)])),
      str(close),
    ]);
  switch (value.kind) {
    case "module": {
      if (value.origin === "absent") return refuse("unknown module " + value.name, at);
      const name = value.cells.get("__name__");
      const file = value.cells.get("__file__");
      const origin =
        file?.kind === "str"
          ? " from " + quoted(file.value)
          : value.origin === "library" && (value.fileName === "unknown location" || value.fileName === "sys")
            ? " (built-in)"
            : "";
      return str("<module " + quoted(name?.kind === "str" ? name.value : value.name) + origin + ">");
    }
    case "generic":
    case "annotation":
      return typeText(run, value, at);
    case "str":
      return str(quoted(value.value));
    case "bytes":
      return str("b" + quoted(value.value, true));
    case "bytearray":
      return str("bytearray(b" + quoted(value.value, true) + ")");
    case "later complex":
      return complexLater(run, value, "");
    case "complex":
      return str(complexText(value, "", at));
    case "split integer":
      return run.residual.hold(
        "str",
        run.residual.callIn(FORMATS_MODULE, "split_integer_text", [
          run.residual.of(value.hi),
          run.residual.of(value.lo),
        ]),
      );
    case "wide":
      return str(decimalDigits(value.value, run.digitLimit, at));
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
      const rendered = joined(run, [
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
      const factory = value.factory?.get("default_factory");
      return factory
        ? joined(run, [str("defaultdict("), reprOf(run, factory, at), str(", "), rendered, str(")")])
        : rendered;
    }
    case "function": {
      const address = run.identities.id(value, at);
      const name = value.properties.get("__qualname__") ?? str(value.qualifiedName);
      if (name.kind === "str" && address.kind === "int")
        return str("<function " + name.value + " at 0x" + address.value.toString(16) + ">");
      break;
    }
    case "method":
      if (value.callee.kind === "function") {
        const name = value.callee.properties.get("__qualname__") ?? str(value.callee.qualifiedName);
        if (name.kind === "str")
          return joined(run, [str("<bound method " + name.value + " of "), reprOf(run, value.self, at), str(">")]);
      }
      break;
    case "ellipsis":
      return str("Ellipsis");
    case "builtin":
      if (isType(value)) return str(`<class '${value.name}'>`);
      break;
    case "NotImplementedType":
      return str("NotImplemented");
    case "set":
    case "frozenset": {
      const name = setName ?? value.kind;
      if (!value.cells.size) return str(name + "()");
      if (displayingSets.has(value)) return str(name + "(...)");
      displayingSets.add(value);
      try {
        return !setName && value.kind === "set"
          ? several(elementsOf(value, at), "{", "}")
          : several(elementsOf(value, at), name + "({", "})");
      } finally {
        displayingSets.delete(value);
      }
    }
    case "view":
      return several([new ListObject(elementsOfView(value))], `${value.name}(`, ")");
    case "slice":
      return several(sliceParts(value), "slice(", ")");
    case "range": {
      const { start, stop, step } = value;
      return several(step.kind === "int" && step.value === 1 ? [start, stop] : [start, stop, step], "range(", ")");
    }
    case "dynamic":
      if (value.type === "int" || value.type === "float" || value.type === "bool") return laterText(run, value);
      if (value.type === "str") return calledLater(run.residual, "str", "repr", [value]);
      break;
    case "instance":
    case "class": {
      const own = run.special(value, "__repr__", [], at);
      if (isText(own)) return own;
      if (own) return raise("TypeError", `__repr__ returned non-string (type ${typeName(own)})`, at);
      if (value.kind === "instance") {
        if (value.scalarValue) return reprOf(run, value.scalarValue, at);
        if (!value.type.isFromLibrary && !run.live) {
          const module = value.type.cells.get("__module__");
          const name = value.type.cells.get("__qualname__") ?? str(value.type.qualifiedName);
          const id = run.identities.id(value, at);
          if (module?.kind === "str" && name.kind === "str" && id.kind === "int") {
            const prefix = module.value === "builtins" ? "" : module.value + ".";
            return str("<" + prefix + name.value + " object at 0x" + id.value.toString(16) + ">");
          }
        }
        break;
      }
      const module = value.find("__module__");
      if (run.builtins.get(value.name) === value || (module?.kind === "str" && module.value === "builtins"))
        return str("<class '" + value.name + "'>");
      if (module?.kind === "str") return str(`<class '${module.value}.${value.name}'>`);
      if (!value.isFromLibrary) return str(`<class '__main__.${value.name}'>`);
      break;
    }
  }
  const described = run.live?.describe(value);
  if (described !== undefined) return str(described);
  return refuse(`the text of a ${value.kind === "instance" ? value.type.name : value.kind} is not supported`, at);
}

const SHORT_ESCAPES: Readonly<Record<string, string>> = { "\n": "\\n", "\r": "\\r", "\t": "\\t" };

const escapeCodePoint = (char: string) => escapedCode(char.codePointAt(0)!);

export function asciiOf(run: Evaluator, value: Value, at: Node): Scalar {
  const repr = reprOf(run, value, at);
  if (repr.kind !== "str") return refuse("ascii() requires a known representation", at);
  return str(repr.value.replace(/\P{ASCII}/gu, escapeCodePoint));
}

export function quoted(text: string, asciiOnly = false): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  const escaped = [...text].map((char) => {
    if (char === "\\" || char === quote) return `\\${char}`;
    if (asciiOnly ? char >= " " && char <= "~" : char === " " || !/[\p{C}\p{Z}]/u.test(char)) return char;
    return SHORT_ESCAPES[char] ?? escapeCodePoint(char);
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
  if (own) return raise("TypeError", `__format__ must return a str, not ${typeName(own)}`, at);
  if (!spec) return textOf(run, value, at);
  if (value.kind === "instance" && value.scalarValue) value = value.scalarValue;
  if (value.kind === "wide" || value.kind === "int" || value.kind === "bool") {
    const rendered = integerText(BigInt(value.value), spec, at, run.digitLimit);
    if (rendered !== undefined) return str(rendered);
  }
  if (value.kind === "later complex") return complexLater(run, value, spec);
  if (value.kind === "complex") return str(complexText(value, spec, at));
  if (!isScalar(value)) return refuse(`a format of a ${typeName(value)} is not supported`, at);
  if (!isConstant(value)) return laterFormatted(run, value, spec);
  const [, fill = " ", align, sign = "", zero, width, separator, precision, type] =
    SPEC.exec(spec) ?? refuse(`the format '${spec}' is not supported`, at);
  if (Number(precision) > 1000 || Number(width) > 1000000) return refuse("numeric format is too large", at);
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
  return str(aligned(signed, size, fill, side));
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
  switch (type) {
    case "f":
    case "%":
      return grouped(fixed(type === "%" ? number * 100 : number, precision ?? 6)) + (type === "%" ? "%" : "");
    case "e":
    case "E":
    case "F":
    case "g":
    case "G":
      return grouped(numericText(number, type, precision ?? 6));
  }
  return refuse(`the format '${spec}' is not supported`, at);
}

const FIELD = /\{\{|\}\}|\{(\w*)(?:!([rs]))?(?::([^{}]*))?\}|[{}]/g;

/** `text.format(...)` with fields that are a name, a number or nothing. */
export function filled(
  run: Evaluator,
  text: string,
  { values, keywords }: Arguments,
  at: Node,
  field?: (name: string) => Value,
): Scalar {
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
      if (isNumber && field) return raise("ValueError", "Format string contains positional fields", at);
      if (isNumber && name && next) refuse("fields with and without a number are not supported together", at);
      const value = isNumber ? values[name ? Number(name) : next++] : field ? field(name) : keywords.get(name);
      if (!value && !isNumber) return run.raiseText("KeyError", str(quoted(name)), at, { args: [str(name)] });
      if (!value)
        return raise("IndexError", `Replacement index ${name || next - 1} out of range for positional args tuple`, at);
      const shown = conversion === "r" ? reprOf(run, value, at) : conversion === "s" ? textOf(run, value, at) : value;
      parts.push(formatted(run, shown, spec, at));
    }
  }
  return joined(run, [...parts, str(text.slice(end))]);
}
