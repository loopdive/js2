// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `d.get(key)` and the other methods of dictionaries. */
import { refuseKeywords } from "./arguments.js";
import type { PythonBody, PythonValue } from "./body.js";
import { callCounterMethod, isMethodOfCounter } from "./counters.js";
import { defaultDictCalls } from "./default-dictionaries.js";
import { dictCalls, type DictValue, type ViewKind } from "./dictionaries.js";
import { updateDict } from "./dictionary-entries.js";
import { refuse } from "./diagnostics.js";
import { callGeneric } from "./generic.js";
import { DICTIONARIES_MODULE, internalCalls } from "./library.js";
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
  if (isMethodOfCounter(dict, name)) return callCounterMethod(body, object, dict, name, at);
  refuseKeywords(at);
  const { type } = dict;
  if (VIEWS.has(name)) {
    if (at.args.length) refuse(`${name}() takes no arguments`, at);
    return { type: type.view(name as ViewKind), id: dict.id };
  }
  if (!METHODS.has(name)) refuse(`the method '${name}' of ${type} is not supported`, at);
  const [key, more] = at.args;
  if (name === "update") {
    if (more) refuse(`update() takes at most 1 argument, not ${at.args.length}`, at);
    if (key) updateDict(body, dict, key);
    return undefined;
  }
  const generic = body.module.library(DICTIONARIES_MODULE)!.generic(name)!;
  const most = generic.definition.parameters.length - 1;
  if (at.args.length > most) refuse(`${name}() takes at most ${most} arguments, not ${at.args.length}`, at);
  return callGeneric(body, generic, { ...at, args: [object, ...at.args] }, (arg) => {
    if (arg === object) return dict;
    const what = `the argument of ${name}()`;
    if (arg === key) return body.partOf(arg, type, 0, what, name !== "setdefault");
    return name === "setdefault" ? body.partOf(arg, type, 1, what) : body.value(arg, type.value);
  });
}

/** What only the code of `dictionary-code.ts` can call. */
export const internalDictCall = internalCalls(DICTIONARIES_MODULE, { ...dictCalls, ...defaultDictCalls });
