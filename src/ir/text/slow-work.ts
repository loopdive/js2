// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9184) The work at run time that proven types would avoid: what the final IR calls it, and what a reader is told.

import { IR_CLOSURE_METHOD_PREFIX } from "../core/closure-invocation-callables.js";
import type { IrInstr } from "../core/nodes.js";

export interface Work {
  readonly text: string;
  /**
   * Nanoseconds that it takes about: measured 2026-12-25 in loops over four kinds of values (Node 22, wasm-opt -O3),
   * and rounded. It only ranks one kind of work against another.
   */
  readonly cost: number;
  /** The operands whose unproven types cause it. For none, it is a box, which whoever takes it causes. */
  readonly causes: readonly number[];
  /** What the work answers: the value of a property that the program names, or of any key. */
  readonly reads?: "property" | "element";
  /** (#9355) What to write instead, where `params`, parameters that the function never changes, cause it. */
  readonly fix?: (params: readonly string[], isInLoop: boolean) => string | undefined;
}

const convert = (params: readonly string[]): string => {
  const [names, calls] = [params.map((name) => `\`${name}\``), params.map((name) => `Number(${name})`)];
  return `if ${names.join(" and ")} can only be a number, use ${calls.join(" and ")}`;
};
const readOnce = ([name]: readonly string[], isInLoop: boolean): string | undefined =>
  isInLoop ? `if the loop does not change this property of \`${name}\`, read it once before the loop` : undefined;
const callByName = ([name]: readonly string[]): string =>
  `if \`${name}\` is always the same function, call that by its own name`;

const COMPARES: Work = {
  text: "compares values of unknown type",
  cost: 6,
  causes: [0, 1],
};
const SET: Work = { text: "stores a property by name", cost: 6, causes: [0] };
/** By the name of the called function or intrinsic. A name that ends in `*` stands for all that begin so. */
const WORK: ReadonlyMap<string, Work> = new Map(
  Object.entries({
    "js.object.get": {
      text: "looks up a property by name",
      cost: 3,
      causes: [0],
      reads: "property",
      fix: readOnce,
    },
    "js.object.get-index": {
      text: "looks up an element of an unknown object",
      cost: 6,
      causes: [0],
      reads: "element",
    },
    "js.object.set": SET,
    "js.object.set-primitive": SET,
    "js.object.set-index": {
      text: "stores an element of an unknown object",
      cost: 6,
      causes: [0],
    },
    "js.object.has": {
      text: "searches a property by name",
      cost: 10,
      causes: [0],
    },
    "js.object.has-index": {
      text: "searches an element of an unknown object",
      cost: 10,
      causes: [0],
    },
    "js.object.delete": {
      text: "deletes a property by name",
      cost: 10,
      causes: [0],
    },
    "js.object.delete-index": {
      text: "deletes an element of an unknown object",
      cost: 10,
      causes: [0],
    },
    "js.object.for-in-keys": {
      text: "lists the property names of an unknown object",
      cost: 50,
      causes: [0],
    },
    "js.value.strict_eq": COMPARES,
    "js.number.box": { text: "puts a number in a box", cost: 5, causes: [] },
    [`${IR_CLOSURE_METHOD_PREFIX}*`]: {
      text: "calls a function that is not known",
      cost: 5,
      causes: [1],
      fix: callByName,
    },
    "__member_get*": {
      text: "looks up a key of unknown type",
      cost: 10,
      causes: [0, 1],
      reads: "element",
    },
    "__member_set*": {
      text: "stores under a key of unknown type",
      cost: 10,
      causes: [0, 1],
    },
    "__construct*": {
      text: "constructs with a function that is not known",
      cost: 10,
      causes: [0],
    },
    __iterable_list: {
      text: "iterates over an unknown object",
      cost: 150,
      causes: [0],
    },
    __dynamic_add: {
      text: "finds out whether + adds or joins text",
      cost: 10,
      causes: [0, 1],
      fix: convert,
    },
    "__numeric_*": {
      text: "calculates with values of unknown type",
      cost: 10,
      causes: [0, 1],
      fix: convert,
    },
    "__compare_*": { ...COMPARES, fix: convert },
    __loose_equals: COMPARES,
    __to_number_slow: {
      text: "tests whether a value is a number",
      cost: 1,
      causes: [0],
    },
    "__to_primitive_*": {
      text: "turns an unknown value into a number or text",
      cost: 5,
      causes: [0],
    },
  } satisfies Record<string, Work>),
);
const WORK_BY_PREFIX = [...WORK]
  .filter(([name]) => name.endsWith("*"))
  .map(([name, work]) => [name.slice(0, -1), work] as const);

/** The work of an instruction that proven types would avoid. A call of a function of the source has none, whatever its name. */
export function workOf(instr: IrInstr): Work | undefined {
  if (instr.kind !== "call" && instr.kind !== "intrinsic") return undefined;
  const name = instr.kind === "call" ? instr.target.name : instr.id;
  return WORK.get(name) ?? WORK_BY_PREFIX.find(([prefix]) => name.startsWith(prefix))?.[1];
}
