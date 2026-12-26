// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Texts with values in a format, by the code of `format-code.ts`: f-strings, `str.format`, `%`. */
import type { PythonBody, PythonValue } from "./body.js";
import { textConstant } from "./constants.js";
import { joined } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { formatParts } from "./expressions.js";
import { FORMATS_MODULE } from "./library.js";
import { type Conversion, percentParts } from "./percent.js";
import type { Expression, ExpressionOf, Node } from "./syntax.js";
import { reprOf, textOf } from "./texts.js";
import { elementsOf, isTupleValue } from "./tuples.js";

/** Call the function `name` of `format-code.ts`. */
export const askFormats = (body: PythonBody, name: string, args: readonly PythonValue[], at: Node): PythonValue =>
  body.callLibrary(FORMATS_MODULE, name, args, at)!;

const text = (id: PythonValue["id"]): PythonValue => ({ type: "str", id });

/** The texts and values `parts` of an f-string as one text; `lower` gives the values. */
export function formattedText(
  body: PythonBody,
  parts: readonly Expression[],
  lower: (value: Expression) => PythonValue,
): PythonValue {
  return joined(
    body,
    parts.map((part) => {
      if (part.kind !== "formatted") return textOf(body, lower(part), part);
      const { conversion, spec } = part;
      const given = lower(part.value);
      if (conversion && conversion !== "r" && conversion !== "s")
        refuse(`the conversion '!${conversion}' is not supported`, part);
      const value = conversion ? text((conversion === "r" ? reprOf : textOf)(body, given, part)) : given;
      const inside = (spec as ExpressionOf<"format">).parts;
      if (!inside.length) return textOf(body, value, part);
      return askFormats(body, "format", [value, formattedText(body, inside, lower)], part).id;
    }),
  );
}

/** The call `at` of the method `format` of the text `template`. */
export function callFormat(body: PythonBody, template: string, at: ExpressionOf<"call">): PythonValue {
  // Python evaluates each argument once and before the first format.
  const values = new Map<Expression, PythonValue>();
  for (const arg of [...at.args, ...at.keywords.map(({ value }) => value)]) values.set(arg, body.value(arg));
  let next = 0;
  const argument = (field: string): Expression => {
    if (field && !/^\w+$/.test(field)) refuse(`the field '{${field}}' is not supported`, at);
    const named = at.keywords.find(({ name }) => name === field)?.value;
    const found = named ?? at.args[field ? Number(field) : next++];
    return found ?? refuse(`format() has no argument for the field '{${field}}'`, at);
  };
  const parts = formatParts(template, true, at.position, argument);
  return formattedText(body, parts, (value) => values.get(value) ?? body.value(value));
}

/** `template % value` */
export function percentFormatted(body: PythonBody, template: string, value: PythonValue, at: Node): PythonValue {
  const parts = percentParts(template, at);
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

function converted(body: PythonBody, { code, spec }: Conversion, value: PythonValue, at: Node): PythonValue["id"] {
  if (code === "a") refuse("the conversion '%a' is not supported", at);
  const given =
    code === "s"
      ? text(textOf(body, value, at))
      : code === "r"
        ? text(reprOf(body, value, at))
        : code === "c"
          ? askFormats(body, "_to_character", [value], at)
          : "diuoxX".includes(code)
            ? askFormats(body, "_to_int", [value, textConstant(body, code)], at)
            : askFormats(body, "_to_float", [value], at);
  return spec ? askFormats(body, "format", [given, textConstant(body, spec)], at).id : given.id;
}
