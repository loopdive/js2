// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `text.split(",")` and the other methods of texts, by the code of `text-code.ts`. */
import type { PythonBody, PythonValue } from "./body.js";
import { comprehension, isGenerator } from "./comprehensions.js";
import { refuse } from "./diagnostics.js";
import { callGeneric } from "./generic.js";
import { lowerIterable } from "./iteration.js";
import { TEXTS_MODULE } from "./library.js";
import { isEmpty } from "./literals.js";
import type { Expression, ExpressionOf } from "./syntax.js";
import { listOf } from "./types.js";

/** The parameters that Python takes by name too. */
const BY_NAME: ReadonlySet<string | undefined> = new Set(["sep", "maxsplit", "keepends", "tabsize", "count"]);

/** The call `at` of the method `name` of `str`, the value of `object`. */
export function callTextMethod(
  body: PythonBody,
  object: Expression,
  text: PythonValue,
  name: string,
  at: ExpressionOf<"call">,
): PythonValue {
  const generic = body.module.library(TEXTS_MODULE)!.offered(name);
  if (!generic) return refuse(`the method '${name}' of str is not supported`, at);
  for (const keyword of at.keywords)
    if (!BY_NAME.has(keyword.name)) refuse(`${name}() takes no argument by the name '${keyword.name}'`, keyword.value);
  return callGeneric(body, generic, { ...at, args: [object, ...at.args] }, (arg) => {
    if (arg === object) return text;
    if (name !== "join") return body.value(arg);
    if (isGenerator(arg)) return comprehension(body, arg);
    return isEmpty(arg) ? body.valueAs(arg, listOf("str"), "the texts") : lowerIterable(body, arg);
  })!;
}
