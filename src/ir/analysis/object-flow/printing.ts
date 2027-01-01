// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9664) What `console.error("…", object)` prints: the fields of the object in the order in which it got them. The
// console calls none of the program's code for it, unless the object has methods that say how it becomes a text.
import type { ts } from "../../../ts-api.js";
import { ts as api } from "../../../ts-api.js";
import { CONSOLE_METHOD_NAMES } from "../../../shared/contracts/console-output.js";
import type { BuiltIns } from "./built-ins.js";
import { type Known, objectsOf } from "./known.js";
import type { Machine } from "./machine.js";
import { type AbstractObject, isPrivate } from "./objects.js";
import { onlyBuiltIn } from "./only-built-in.js";
import { fieldNames, hasHolder } from "./sealed-layouts.js";
import { isSeenOnceStored, lateNames, startOrderOf } from "./start-order.js";

type PrintCall = ts.CallExpression & { readonly expression: ts.PropertyAccessExpression };

/** (#10806) Whose methods the console calls while it prints: the program's in their place would get what is printed. */
const PRINTERS = ["Array", "JSON", "Array.prototype", "Function.prototype", "Object.prototype", "String.prototype"];

/** `console.error(…)`, whose callee is no other function than that of the language. */
export function isPrintCall(
  call: ts.Node,
  {
    valueAt,
    outside,
  }: Pick<Machine, "valueAt"> & { readonly outside: Pick<Machine["outside"], "keepsBuiltIns" | "leaves"> },
  builtIns: Pick<BuiltIns, "keepsMethods">,
): call is PrintCall {
  if (!api.isCallExpression(call) || !api.isPropertyAccessExpression(call.expression)) return false;
  const { expression: callee } = call;
  const { text: method } = callee.name;
  if (call.questionDotToken || callee.questionDotToken || !CONSOLE_METHOD_NAMES.has(method)) return false;
  if (!outside.keepsBuiltIns || onlyBuiltIn(valueAt(callee)) !== `console.${method}`) return false;
  return (
    objectsOf(valueAt(callee.expression)).every((console) => outside.leaves(console, method)) &&
    PRINTERS.every((path) => builtIns.keepsMethods(path)) &&
    builtIns.keepsMethods("%Iterator%.prototype", ["next"])
  );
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
  /** (#10886) Whether another object can have more of them (`indexed-instances.ts`). */
  readonly hasHolder: boolean;
}

/** What the console prints of the object, where every struct of its kind tells that. */
export function printedFields(object: AbstractObject): PrintedFields | undefined {
  const start = startOrderOf(object);
  const names = fieldNames(object);
  if (!start || !names) return undefined;
  const [late, ...others] = lateNames(object, names)!;
  if (others.length > 0 || (late !== undefined && !isSeenOnceStored(object, late))) return undefined;
  const always = start.order.filter((name) => !isPrivate(name) && names.includes(name) && !start.hidden.has(name));
  return { always, late, hasHolder: hasHolder(object) };
}
