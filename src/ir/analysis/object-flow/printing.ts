// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9664) What `console.error("…", object)` prints: the fields of the object in the order in which it got them. The
// console calls none of the program's code for it, unless the object has methods that say how it becomes a text.
import type { ts } from "../../../ts-api.js";
import { ts as api } from "../../../ts-api.js";
import { CONSOLE_METHOD_NAMES } from "../../../shared/contracts/console-output.js";
import type { StartOrder } from "./constructor-fields.js";
import { isPrimitive, type Known, objectsOf, UNDEFINED } from "./known.js";
import type { Machine } from "./machine.js";
import type { AbstractObject } from "./objects.js";
import { fieldNames, isPlainLiteral } from "./sealed-layouts.js";

type PrintCall = ts.CallExpression & { readonly expression: ts.PropertyAccessExpression };

/** `console.error(…)`, whose callee is no other function than that of the language. */
export function isPrintCall(
  call: ts.Node,
  { valueAt, outside }: Pick<Machine, "valueAt"> & { readonly outside: Pick<Machine["outside"], "mayHaveStored"> },
): call is PrintCall {
  if (!api.isCallExpression(call) || !api.isPropertyAccessExpression(call.expression)) return false;
  const { expression: callee } = call;
  const { text: method } = callee.name;
  if (call.questionDotToken || callee.questionDotToken || !CONSOLE_METHOD_NAMES.has(method)) return false;
  const { types, open } = valueAt(callee);
  const isBuiltIn = [...types].every((type) => typeof type !== "string" && type.origin.at === `console.${method}`);
  return isBuiltIn && types.size > 0 && !open && !outside.mayHaveStored(method);
}

/** What the console finds in the values that it prints, and these. */
export function printedWith(values: Known): ReadonlySet<AbstractObject> {
  const found = new Set(objectsOf(values));
  for (const object of found) if (!object.isBuiltIn) for (const held of objectsOf(object.held())) found.add(held);
  return found;
}

/** The enumerable fields of an instance or of the object of a literal, in their order. */
export interface PrintedFields {
  readonly always: readonly string[];
  /** The one that a store adds later, if it comes to that. It never has the value then that the prototype gives. */
  readonly late: string | undefined;
}

/** What the console prints of the object, where every struct of its kind tells that. */
export function printedFields(object: AbstractObject): PrintedFields | undefined {
  const start = startOrderOf(object);
  const names = fieldNames(object)?.filter((name) => !name.startsWith("#"));
  if (!start || !names) return undefined;
  const [late, ...others] = names.filter((name) => !start.order.includes(name));
  if (others.length > 0 || (late !== undefined && !isSeenOnceStored(object, late))) return undefined;
  return { always: start.order.filter((name) => names.includes(name) && !start.hidden.has(name)), late };
}

/** Whether a slot that holds what the prototypes give says that the object does not have the field. */
function isSeenOnceStored(object: AbstractObject, name: string): boolean {
  const own = object.stored(name);
  const above = [...object.chain()].filter((each) => each !== object && each.offers(name));
  const inherited = above.length > 0 ? above.map((each) => each.stored(name)) : [UNDEFINED];
  const isApart = ({ types, open }: Known): boolean =>
    !open &&
    types.size > 0 &&
    [...types].every((type) => !own.types.has(type) && (!isPrimitive(type) || !above.length));
  return !own.open && inherited.every(isApart);
}

function startOrderOf(object: AbstractObject): StartOrder | undefined {
  const { at } = object.origin;
  if (typeof at !== "string" && isPlainLiteral(at))
    return {
      order: at.properties.map(({ name }) => (name as ts.Identifier | ts.StringLiteral).text),
      hidden: new Set(),
    };
  const [first, ...others] = [...object.starts.values()].map((start) => start());
  const isSame = others.every((other) => first && other && isSameOrder(first, other));
  return isSame ? first : undefined;
}

const isSameOrder = (one: StartOrder, other: StartOrder): boolean =>
  one.order.join() === other.order.join() && [...one.hidden].join() === [...other.hidden].join();

/** Whether a hole of the array is a missing element, and never undefined that was stored. */
export function keepsHolesApart(array: AbstractObject): boolean {
  const { types, open } = array.storedElements();
  return !open && !types.has("undefined");
}
