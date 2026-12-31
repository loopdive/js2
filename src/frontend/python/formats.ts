// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Texts with values in a format, by the code of `format-code.ts`: f-strings, `str.format`, `%`. */
import { checked, isInstanceValue } from "./instances.js";
import { plain } from "./mixed-members.js";
import type { PythonBody, PythonValue } from "./body.js";
import { textConstant } from "./constants.js";
import { joined } from "./containers.js";
import { derived } from "./derived.js";
import { refuse } from "./diagnostics.js";
import { formatParts } from "./expressions.js";
import { FORMATS_MODULE } from "./library.js";
import { isLongTuple, isAnyTuple } from "./long-tuples.js";
import { type Conversion, percentParts } from "./percent.js";
import type { Expression, ExpressionOf, Node } from "./syntax.js";
import { isOptional } from "./optionals.js";
import { isInteger } from "./objects/integer-values.js";
import { reprOf, textOf } from "./texts.js";
import { elementsOf, isTupleValue } from "./tuples.js";
import { OBJECT, type ValueType } from "./types.js";
import { isUnion } from "./unions.js";

/** Call the function `name` of `format-code.ts`. */
export const askFormats = (body: PythonBody, name: string, args: readonly PythonValue[], at: Node): PythonValue =>
  body.callLibrary(FORMATS_MODULE, name, args, at)!;

const text = (id: PythonValue["id"]): PythonValue => ({ type: "str", id });

/** `value`, unless it is an object: that can have characters in its text which a `str` of a known type cannot. */
const typed = (value: PythonValue, at: Node): PythonValue =>
  value.type === OBJECT ? refuse("a format of an object is not supported", at) : value;

/** The texts and values `parts` of an f-string as one text; `lower` gives the values. */
export function formattedText(
  body: PythonBody,
  parts: readonly Expression[],
  lower: (value: Expression) => PythonValue,
): PythonValue {
  return joined(
    body,
    parts.map((part) => {
      if (part.kind !== "formatted") return textOf(body, typed(lower(part), part), part);
      const { conversion } = part;
      const given = typed(lower(part.value), part);
      if (conversion && conversion !== "r" && conversion !== "s")
        refuse(`the conversion '!${conversion}' is not supported`, part);
      const value = conversion ? text((conversion === "r" ? reprOf : textOf)(body, given, part)) : given;
      const inside = insideOf(part);
      if (!inside.length) return textOf(body, value, part);
      return askFormats(body, "format", [formatted(body, value, part), formattedText(body, inside, lower)], part).id;
    }),
  );
}

/** What the format of `value` is about: for the member of an enum its text, or the value that `format` shows for it. */
function formatted(body: PythonBody, value: PythonValue, at: Node): PythonValue {
  const kind = isInstanceValue(value) && value.type.definition.enumeration;
  if (!kind) return value;
  if (kind.showsValue) return plain(body, value);
  return text(textOf(body, checked(body, value, "_none_not_expected", `${value.type}`), at));
}

/** The values that the format of `part` has inside. */
const insideOf = (part: Expression): readonly Expression[] =>
  part.kind === "formatted" ? (part.spec as ExpressionOf<"format">).parts : [];

/** The call `at` of the method `format` of the text `template`. */
export function callFormat(body: PythonBody, template: string, at: ExpressionOf<"call">): PythonValue {
  // Python evaluates each argument once and before the first format.
  const values = new Map<Expression, PythonValue>();
  for (const arg of [...at.args, ...at.keywords.map(({ value }) => value)]) values.set(arg, body.value(arg));
  let next = 0;
  let hasNumbers = false;
  const argument = (field: string): Expression => {
    if (field && !/^\w+$/.test(field)) refuse(`the field '{${field}}' is not supported`, at);
    const named = at.keywords.find(({ name }) => name === field)?.value;
    if (named) return named;
    hasNumbers ||= !!field;
    const found = at.args[field ? Number(field) : next++];
    if (hasNumbers && next) refuse("a format with '{}' beside '{0}' is not supported", at);
    return found ?? refuse(`format() has no argument for the field '{${field}}'`, at);
  };
  const parts = derived(at, () => formatParts(template, true, at.position, argument));
  if (parts.some((part) => insideOf(part).some((each) => insideOf(each).length)))
    refuse("a format inside of the format of a format is not supported", at);
  return formattedText(body, parts, (value) => values.get(value) ?? body.value(value));
}

/** Whether only the run knows if a value of `type` is a tuple. */
const canBeTuple = (type: ValueType): boolean =>
  isOptional(type) ? isAnyTuple(type.element) || canBeTuple(type.element) : isUnion(type) && type.arms.some(isAnyTuple);

/** `template % value` */
export function percentFormatted(body: PythonBody, template: string, value: PythonValue, at: Node): PythonValue {
  const parts = percentParts(template, at);
  if (isLongTuple(value.type)) refuse(`'%' with a ${value.type} is not supported`, at);
  if (canBeTuple(value.type)) refuse("'%' with a value that can be a tuple or another one is not supported", at);
  const values = isTupleValue(value) ? value.type.elements.map((_, index) => elementsOf(body, value)(index)) : [value];
  if (parts.filter((part) => typeof part !== "string").length !== values.length)
    refuse("'%' needs one value for each conversion in the text", at);
  return joined(
    body,
    parts.map((part) =>
      typeof part === "string" ? textConstant(body, part).id : converted(body, part, values.shift()!, at),
    ),
  );
}

type Given = (body: PythonBody, value: PythonValue, code: string, at: Node) => PythonValue;
const intFor: Given = (body, value, code, at) =>
  isInteger(value) ? value : askFormats(body, "_int_for", [plain(body, value), textConstant(body, code)], at);
const floatFor: Given = (body, value, _, at) => askFormats(body, "_float_for", [plain(body, value)], at);

/** What the conversion with this letter makes of a value first; the others take a `float`. */
const GIVEN: Readonly<Record<string, Given>> = {
  s: (body, value, _, at) => text(textOf(body, value, at)),
  r: (body, value, _, at) => text(reprOf(body, value, at)),
  c: (body, value, _, at) => askFormats(body, "_character_for", [value], at),
  ...Object.fromEntries([..."diuoxX"].map((code) => [code, intFor])),
};

function converted(body: PythonBody, { code, spec }: Conversion, value: PythonValue, at: Node): PythonValue["id"] {
  if (code === "a") refuse("the conversion '%a' is not supported", at);
  const given = (GIVEN[code] ?? floatFor)(body, typed(value, at), code, at);
  return spec ? askFormats(body, "format", [given, textConstant(body, spec)], at).id : given.id;
}
