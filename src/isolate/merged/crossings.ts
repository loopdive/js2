// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9655) Where values go from one box to another: the arguments and the results of calls. */
import type * as TS from "typescript";
import { isIterator } from "../../ir/analysis/object-flow/box-audit.js";
import type { KnownTypes } from "../../ir/analysis/object-flow/known-types.js";
import { ARRAY, BOXES, type Known, OBJECT, objectsOf } from "../../ir/analysis/object-flow/known.js";
import type { AbstractObject } from "../../ir/analysis/object-flow/objects.js";
import { reachable } from "../../ir/analysis/object-flow/provenance.js";
import { ts } from "../../ts-api.js";

/** An expression whose value another box gets. */
export interface Crossing {
  readonly value: TS.Expression;
  /** The box that gets it. */
  readonly to: string;
  /** The value, with all that it holds. */
  readonly held: Known;
}

export function crossingsOf(expressions: readonly TS.Expression[], known: KnownTypes, boxOf: BoxOf): Crossing[] {
  return expressions.flatMap((call): Crossing[] => {
    if (!ts.isCallExpression(call) && !ts.isNewExpression(call)) return [];
    const from = boxOf(call);
    const others = new Set(boxesCalled(call, known, boxOf).filter((box) => box !== from));
    if (others.size === 0) return [];
    const crossing = (value: TS.Expression, to: string): Crossing => ({
      value,
      to,
      held: reachable(known.expression(value)),
    });
    const passed = (call.arguments ?? []).map((each) => (ts.isSpreadElement(each) ? each.expression : each));
    const result = ts.isCallExpression(call) ? [crossing(chainAround(call), from)] : [];
    return [...[...others].flatMap((to) => passed.map((each) => crossing(each, to))), ...result];
  });
}

export type BoxOf = (node: TS.Node) => string;

const boxesCalled = ({ expression }: TS.CallExpression | TS.NewExpression, known: KnownTypes, boxOf: BoxOf): string[] =>
  objectsOf(known.expression(expression)).flatMap(({ code, madeBy }) => (code && madeBy ? [boxOf(madeBy)] : []));

/** The whole of `f?.().list`: a copy of a part of it would run where the rest is left out. */
const chainAround = (node: TS.Expression): TS.Expression =>
  ts.isOptionalChain(node) && ts.isOptionalChain(node.parent) && node.parent.expression === node
    ? chainAround(node.parent)
    : node;

/** Whether one of the objects crosses, or a value that is not known and that one of the `boxes` had. */
export const carries = ({ held }: Crossing, objects: ReadonlySet<AbstractObject>, boxes: number): boolean =>
  objectsOf(held).some((each) => objects.has(each)) || ((held.open?.from ?? 0) & BOXES & boxes) !== 0;

/** What keeps the value from being copied, as far as the program shows it. */
export function notCopied({ held }: Crossing): string | undefined {
  for (const object of objectsOf(held)) {
    if (object.code) return "a function";
    if (isIterator(object)) return "an iterator";
    const isPlain = [...object.chain()].every((each) => each === object || each.isBuiltIn || !each.madeBy);
    if (!isPlain) return "an instance of a class";
    if (object.name !== OBJECT && object.name !== ARRAY && !object.isTypedArray)
      return `an object of the type ${object.name}`;
  }
  return undefined;
}
