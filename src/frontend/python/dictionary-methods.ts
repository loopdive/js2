// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `d.get(key)` and the other methods of dictionaries. */
import { refuseKeywords } from "./arguments.js";
import type { PythonBody, PythonValue } from "./body.js";
import type { DictValue, ViewKind } from "./dictionaries.js";
import { refuse } from "./diagnostics.js";
import { callGeneric } from "./generic.js";
import { DICTIONARIES_MODULE } from "./library.js";
import type { Expression, ExpressionOf } from "./syntax.js";

const METHODS: ReadonlySet<string> = new Set(["get", "pop", "popitem", "setdefault", "update", "copy", "clear"]);
const VIEWS: ReadonlySet<string> = new Set<ViewKind>(["keys", "values", "items"]);

/** The call `at` of the method `name` of `dict`, the value of `object`. */
export function callDictMethod(
  body: PythonBody,
  object: Expression,
  dict: DictValue,
  name: string,
  at: ExpressionOf<"call">,
): PythonValue | undefined {
  refuseKeywords(at);
  const { type } = dict;
  if (VIEWS.has(name)) {
    if (at.args.length) refuse(`${name}() takes no arguments`, at);
    return { type: type.view(name as ViewKind), id: dict.id };
  }
  if (!METHODS.has(name)) refuse(`the method '${name}' of ${type} is not supported`, at);
  const [key, standard] = at.args;
  const generic = body.module.library(DICTIONARIES_MODULE)!.generic(name)!;
  const most = generic.definition.parameters.length - 1;
  if (at.args.length > most) refuse(`${name}() takes at most ${most} arguments, not ${at.args.length}`, at);
  return callGeneric(body, generic, { ...at, args: [object, ...at.args] }, (arg) => {
    if (arg === object) return dict;
    if (name === "update")
      return arg === key ? body.valueAs(arg, type, "the argument of update()") : body.value(arg, type);
    if (arg === standard && name !== "setdefault") return body.value(arg, type.value);
    return body.partOf(arg, type, arg === key ? 0 : 1, `the argument of ${name}()`);
  });
}
