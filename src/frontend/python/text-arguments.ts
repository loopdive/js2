// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the methods of texts take: the types of their arguments, and what they raise for an argument of another type. */
import { askAny, hasAny } from "./any.js";
import type { PythonBody, PythonValue } from "./body.js";
import { textConstant } from "./constants.js";
import { refuse } from "./diagnostics.js";
import { isAnyTuple } from "./long-tuples.js";
import { plain, plainOrNone } from "./mixed-members.js";
import { numberOf } from "./numbers.js";
import { isOptional } from "./optionals.js";
import type { Node } from "./syntax.js";
import { partsOf, type ValueType } from "./types.js";
import { adapted, isUnion } from "./unions.js";

/** The message for a value that is no text, with "?" for its type, and the name of None in it. */
type Message = readonly [message: string, none: "None" | "NoneType"];

const first = (name: string): Message => [`${name}() argument 1 must be str, not ?`, "None"];
const affix = (name: string): Message => [`${name} first arg must be str or a tuple of str, not ?`, "NoneType"];
const only = (name: string): Message => [`${name}() argument must be str, not ?`, "None"];
const characters = (name: string): Message => [`${name} arg must be None or str`, "None"];
const FILL: Message = ["The fill character must be a unicode character, not ?", "NoneType"];
const SEPARATOR: Message = ["must be str or None, not ?", "None"];
const PART: Message = ["must be str, not ?", "NoneType"];

/** The parameters for texts, by method. */
export const TEXT_PARAMETERS: Readonly<Record<string, Readonly<Record<string, Message>>>> = {
  center: { fill: FILL },
  count: { part: first("count") },
  endswith: { suffix: affix("endswith") },
  find: { part: first("find") },
  index: { part: first("index") },
  ljust: { fill: FILL },
  lstrip: { characters: characters("lstrip") },
  partition: { sep: PART },
  removeprefix: { prefix: only("removeprefix") },
  removesuffix: { suffix: only("removesuffix") },
  replace: { old: first("replace"), new: ["replace() argument 2 must be str, not ?", "None"] },
  rfind: { part: first("rfind") },
  rindex: { part: first("rindex") },
  rjust: { fill: FILL },
  rpartition: { sep: PART },
  rsplit: { sep: SEPARATOR },
  rstrip: { characters: characters("rstrip") },
  split: { sep: SEPARATOR },
  startswith: { prefix: affix("startswith") },
  strip: { characters: characters("strip") },
};
export const PLACE_PARAMETERS: ReadonlySet<string> = new Set(["start", "stop"]);
export const NUMBER_PARAMETERS: ReadonlySet<string> = new Set(["count", "maxsplit", "tabsize", "width"]);

const isTexts = (type: ValueType): boolean => isAnyTuple(type) && partsOf(type).every((each) => each === "str");

/** `value` as the argument `parameter` of the method `name`; the code raises an exception for a value of another type. */
export function textArgument(
  body: PythonBody,
  name: string,
  parameter: string,
  value: PythonValue,
  at: Node,
): PythonValue {
  const message = TEXT_PARAMETERS[name]?.[parameter];
  if (message) {
    // The message says what else the parameter takes.
    const canBeNone = message[0].includes("None");
    if (isTexts(value.type) && message[0].includes("a tuple of str")) return value;
    const ask = canBeNone ? "_text_or_none_for" : "_text_for";
    return argument(body, value, "str", canBeNone, [ask, ...message], at);
  }
  if (PLACE_PARAMETERS.has(parameter)) return argument(body, value, "int", true, ["_place_or_none_for"], at);
  return NUMBER_PARAMETERS.has(parameter) ? argument(body, value, "int", false, ["_int_for"], at) : value;
}

function argument(
  body: PythonBody,
  given: PythonValue,
  wanted: "str" | "int",
  canBeNone: boolean,
  [ask, ...texts]: readonly [string, ...string[]],
  at: Node,
): PythonValue {
  const inside = canBeNone ? plainOrNone(body, given) : plain(body, given);
  const value = wanted === "int" ? numberOf(body, inside) : inside;
  const { type } = value;
  if (type === wanted || (canBeNone && isOptional(type) && type.element === wanted)) return value;
  const open = isOptional(type) || isUnion(type) ? adapted(body, value, body.module.any) : value;
  if (!hasAny(open))
    return refuse(`a value of type ${type} where a method of str takes a value of type ${wanted} is not supported`, at);
  return askAny(body, ask, [open, ...texts.map((text) => textConstant(body, text))], at);
}
