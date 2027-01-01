// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** `items.append(value)` and the other methods of lists, and `del items[place]`. */
import { plain } from "./mixed-members.js";
import { boundArguments, refuseKeywords } from "./arguments.js";
import type { ListValue, PythonBody, PythonValue } from "./body.js";
import { eachOf, isGenerator } from "./comprehensions.js";
import { append, elementAt, sliceBound } from "./containers.js";
import { refuse } from "./diagnostics.js";
import { callInstance, type GenericFunction } from "./generic.js";
import { lowerIterable, sort } from "./iteration.js";
import { LISTS_MODULE } from "./library.js";
import { isLiteral } from "./literals.js";
import { elementsIn } from "./long-tuples.js";
import { intConstant, MAX_INT } from "./numbers.js";
import type { Expression, ExpressionOf, Node } from "./syntax.js";
import { asLongTuple } from "./tuple-operations.js";
import { I32, irTypeOf } from "./types.js";

/** The call `at` of the method `name` of the list `list`, the value of `object`; undefined if it returns None. */
export function callListMethod(
  body: PythonBody,
  object: Expression,
  list: ListValue,
  name: string,
  at: ExpressionOf<"call">,
): PythonValue | undefined {
  if (name === "sort") {
    sort(body, object, list, at);
    return undefined;
  }
  refuseKeywords(at);
  const { type } = list;
  if (name === "append") {
    const [value, more] = at.args;
    if (!value || more) return refuse("append() takes one value", at);
    append(body, list, body.value(value, type.element), at);
    return undefined;
  }
  if (name === "extend") {
    const [more, another] = at.args;
    if (!more || another) return refuse("extend() takes one value", at);
    extend(body, list, more);
    return undefined;
  }
  if (name === "pop" && !at.args.length) return popLast(body, list);
  const lists = body.module.library(LISTS_MODULE)!;
  const generic = name === "pop" ? lists.generic("_pop") : lists.offered(name);
  if (!generic) return refuse(`the method '${name}' of ${type} is not supported`, at);
  return callForList(body, object, list, name, generic, at);
}

/** The call `at` of the method `name` of the tuple `tuple`, the value of `object`. */
export function callTupleMethod(
  body: PythonBody,
  object: Expression,
  tuple: PythonValue,
  name: string,
  at: ExpressionOf<"call">,
): PythonValue {
  if (name !== "index" && name !== "count") return refuse(`the method '${name}' of ${tuple.type} is not supported`, at);
  refuseKeywords(at);
  const generic = body.module.library(LISTS_MODULE)!.generic(name === "index" ? "_index_in_tuple" : name)!;
  return callForList(body, object, elementsIn(asLongTuple(body, tuple, at)!), name, generic, at)!;
}

function callForList(
  body: PythonBody,
  object: Expression,
  list: ListValue,
  name: string,
  generic: GenericFunction,
  at: ExpressionOf<"call">,
): PythonValue | undefined {
  // None is a value here, and none that decides which code a call gets.
  const args = boundArguments(name, generic.definition.parameters, { ...at, args: [object, ...at.args] }, (arg) => {
    if (arg === object) return list;
    const isElement = arg.kind === "none" || (name === "insert" && arg === at.args[1]);
    const value = body.value(arg, isElement ? list.type.element : undefined);
    return name === "pop" ? plain(body, value) : value;
  });
  return callInstance(body, generic, args, at);
}

function popLast(body: PythonBody, list: ListValue): PythonValue {
  const { builder } = body;
  const size = builder.emitVecLenI32(list.id);
  body.failIf(builder.emitUnary("i32.eqz", size, irTypeOf("bool")), "_empty_pop");
  const last = builder.emitBinary("i32.sub", size, builder.emitConst({ kind: "i32", value: 1 }, I32), I32);
  const element = elementAt(body, list, last);
  builder.emitVecSetLength(list.id, last);
  return element;
}

const runLists = (body: PythonBody, name: string, args: readonly PythonValue[], at: Node): unknown =>
  body.callLibrary(LISTS_MODULE, name, args, at);

/** `list += more` */
export function extend(body: PythonBody, list: ListValue, more: Expression): void {
  // As in Python, the list grows with each value, which the code for the next one can see.
  if (isGenerator(more)) {
    eachOf(body, more, list.type.element, (value) => append(body, list, value, more));
    return;
  }
  const values = isLiteral(body, more) ? body.value(more, list.type) : lowerIterable(body, more);
  runLists(body, "extend", [list, values], more);
}

/** `del list[index]` */
export function deleteFrom(body: PythonBody, list: ListValue, index: Expression): void {
  if (index.kind !== "slice") {
    runLists(body, "_delete", [list, body.valueAs(index, "int", "an index")], index);
    return;
  }
  if (index.step) refuse("a slice with a step is not supported", index);
  const bound = (value: Expression): PythonValue => sliceBound(body, body.value(value, "int"), value);
  const start = index.start ? bound(index.start) : intConstant(body, 0);
  const stop = index.stop ? bound(index.stop) : intConstant(body, MAX_INT);
  runLists(body, "_delete_part", [list, start, stop], index);
}
