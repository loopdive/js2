// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9375) Track the actual value produced for one source token. Equal text in
// another expression, including a compiler-generated constant, is not evidence.

import type { IrConst } from "../core/nodes.js";
import type { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";

type Origin = { unit: IrFunctionBuilder["id"]["unitId"]; result: ReturnType<IrFunctionBuilder["emitStringConst"]> };
const tracked = new WeakMap<ts.Node, Origin[]>();

export function trackLiteral(token: ts.StringLiteral) {
  const values: Origin[] = [];
  tracked.set(token, values);
  return values;
}

export function emitLiteral(builder: IrFunctionBuilder, token: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral) {
  const result = builder.emitStringConst(token.text);
  tracked.get(token)?.push({ unit: builder.id.unitId, result });
  return result;
}

// A comparison can move into a nested buffer while lowering a closure.
// Follow the producer's actual constant, never a matching numeric value.
type Bound = { value?: IrConst; duplicate?: boolean };
const bounds = new WeakMap<ts.NumericLiteral, Bound>();
export function trackBound(token: ts.NumericLiteral) {
  const bound: Bound = {};
  bounds.set(token, bound);
  return bound;
}

export function numericLiteral(token: ts.NumericLiteral): IrConst {
  const value = { kind: "f64" as const, value: Number(token.text) };
  const bound = bounds.get(token);
  if (bound) {
    if (bound.value) bound.duplicate = true;
    bound.value = value;
  }
  return value;
}

const texts = new WeakMap<ts.Node, { retained?: boolean }>();
export function trackFunctionText(fn: ts.Node) {
  const seen: { retained?: boolean } = {};
  texts.set(fn, seen);
  return seen;
}

export function recordFunctionText(fn: ts.Node, text: string | null | undefined) {
  const seen = texts.get(fn);
  if (seen) seen.retained ||= text !== null;
  return text;
}
