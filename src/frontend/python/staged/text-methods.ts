// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Methods of a known text that run in Python (`standard/text-methods.ts`), and what this code asks of the host. */
import { BORDERS } from "../characters.js";
import { refuse } from "../diagnostics.js";
import type { Node } from "../syntax.js";
import { NUMBER_PARAMETERS, PLACE_PARAMETERS, TEXT_PARAMETERS } from "../text-arguments.js";
import { raise } from "./errors.js";
import type { Evaluator } from "./evaluator.js";
import {
  type Arguments,
  bool,
  type Builtin,
  Cells,
  float,
  type FunctionObject,
  int,
  isConstant,
  ModuleObject,
  type Scalar,
  str,
  typeName,
  type Value,
} from "./values.js";

const NAMED: Readonly<Record<string, readonly string[]>> = {
  expandtabs: ["tabsize"],
  replace: ["count"],
  rsplit: ["sep", "maxsplit"],
  split: ["sep", "maxsplit"],
  splitlines: ["keepends"],
};

/** These methods index by Python characters throughout, including supplementary code points. */
const CODE_POINTS = new Set([
  "splitlines",
  "partition",
  "rpartition",
  "strip",
  "rstrip",
  "lstrip",
  "translate",
  "count",
  "find",
  "rfind",
  "index",
  "rindex",
  "startswith",
  "endswith",
  "removeprefix",
  "removesuffix",
  "replace",
]);
const HALF = /[\ud800-\udfff]/;

export function textMethod(run: Evaluator, self: Scalar, name: string): Builtin | undefined {
  if (name.startsWith("_")) return undefined;
  const method = run.textMethods().get(name);
  if (method?.kind !== "function") return undefined;
  const call = ({ values, keywords }: Arguments, at: Node): Value => {
    for (const keyword of keywords.keys())
      if (!NAMED[name]?.includes(keyword)) refuse(`${name}() with '${keyword}' is not supported`, at);
    const named = ({ name: parameter }: FunctionObject["parameters"][number], index: number) =>
      [parameter, [self, ...values][index] ?? keywords.get(parameter)] as const;
    for (const [parameter, value] of method.parameters.map(named)) {
      if (!value || parameter === "table") continue;
      requireType(name, parameter, value, at);
      requireWhole(value, at, CODE_POINTS.has(name));
    }
    return run.call(method, { values: [self, ...values], keywords }, at);
  };
  return { kind: "builtin", name, call };
}

function requireType(method: string, parameter: string, value: Value, at: Node): void {
  const type = typeName(value);
  const isInt = type === "int" || type === "bool";
  if (PLACE_PARAMETERS.has(parameter) && !isInt && value.kind !== "none")
    raise("TypeError", "slice indices must be integers or None or have an __index__ method", at);
  if (NUMBER_PARAMETERS.has(parameter) && !isInt)
    raise("TypeError", `'${type}' object cannot be interpreted as an integer`, at);
  const [message, none] = TEXT_PARAMETERS[method]?.[parameter] ?? [];
  if (!message || type === "str") return;
  if (value.kind === "none" ? message.includes("None") : value.kind === "tuple" && message.includes("a tuple of str"))
    return;
  raise("TypeError", message.replace("?", value.kind === "none" ? none! : type), at);
}

/** Only what is known now, in characters that are one each. */
function requireWhole(value: Value, at: Node, unicode: boolean): void {
  if (value.kind === "tuple") {
    for (const item of value.items)
      if (typeName(item) === "str") requireWhole(item, at, unicode);
      else refuse(`a ${typeName(item)} among the texts is not supported`, at);
  } else if (value.kind !== "none" && !isConstant(value)) {
    refuse("only a text known at compile time is supported here", at);
  } else if (value.kind === "str" && !unicode && HALF.test(value.value)) {
    refuse("this method with a character beyond U+FFFF is not supported", at);
  }
}

/** Python offsets count code points. A low or high surrogate alone must
 * never match the middle of a supplementary character. */
function search(text: string, part: string, start: number, last = false): number {
  if (!HALF.test(text)) return last ? text.lastIndexOf(part, start) : text.indexOf(part, start);
  const chars = [...text],
    needle = [...part];
  for (let i = last ? Math.min(chars.length, start) : start; i >= 0 && i <= chars.length; i += last ? -1 : 1)
    if (needle.every((c, j) => chars[i + j] === c)) return i;
  return -1;
}

type Part = string | number;

/** What the typed frontend has in `runtime-calls.ts`. */
const PARTS: Readonly<Record<string, (...args: never[]) => Part | boolean | Scalar>> = {
  _index_of: (text: string, part: string, start: number) => search(text, part, start),
  _last_index_of: (text: string, part: string, start: number) => search(text, part, start, true),
  _lower: (text: string) => text.toLowerCase(),
  _number_of: (text: string) => float(Number(text)),
  _with_sign: (value: number, sign: number) =>
    float(sign < 0 || Object.is(sign, -0) ? -Math.abs(value) : Math.abs(value)),
  _repeat: (text: string, count: number) => text.repeat(count),
  _starts_with: (text: string, part: string, place: number) =>
    HALF.test(text) ? search(text, part, place) === place : text.startsWith(part, place),
  _upper: (text: string) => text.toUpperCase(),
  _alpha: () => BORDERS.alpha,
  _decimal: () => BORDERS.decimal,
  _digit: () => BORDERS.digit,
  _lower_alone: () => BORDERS.lower,
  _numeric: () => BORDERS.numeric,
  _printable: () => BORDERS.printable,
  _upper_alone: () => BORDERS.upper,
};

const scalar = (part: Part | boolean | Scalar): Scalar =>
  typeof part === "object"
    ? part
    : typeof part === "string"
      ? str(part)
      : typeof part === "boolean"
        ? bool(part)
        : int(part);

export function textPartsModule(): ModuleObject {
  // A scan such as splitlines must not expand the same source once per character.
  let previous: string | undefined, chars: string[] | undefined;
  function characters(text: string) {
    if (previous !== text) {
      previous = text;
      chars = HALF.test(text) ? [...text] : undefined;
    }
    return chars;
  }
  const parts: typeof PARTS = {
    ...PARTS,
    _code_at: (text: string, place: number) => characters(text)?.[place]?.codePointAt(0) ?? text.charCodeAt(place),
    _part_of: (text: string, start: number, stop: number) =>
      characters(text)?.slice(start, stop).join("") ?? text.slice(start, stop),
  };
  const calls = Object.entries(parts).map(([name, make]): Builtin => {
    const call = ({ values }: Arguments) =>
      scalar(make(...(values.map((value) => (value as { readonly value: Part }).value) as never[])));
    return { kind: "builtin", name, call };
  });
  const questions: readonly Builtin[] = [
    { kind: "builtin", name: "_type_name", call: ({ values: [value] }) => str(typeName(value!)) },
    {
      kind: "builtin",
      name: "_unsupported",
      call: ({ values: [what] }, at) => refuse(`${(what as { readonly value: string }).value} is not supported`, at),
    },
  ];
  return new ModuleObject(
    "_text_parts",
    new Cells([...calls, ...questions].map((each) => [each.name, each])),
    "library",
  );
}
