// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8537) The body of a callback in place of its call (`functions/in-place-callback.ts`). */
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { Slot } from "../classes/proven-array-slots.js";
import {
  type InPlaceCall,
  inPlaceCall,
  type InPlaceFunction,
  type InPlaceResolver,
  type InPlaceResult,
} from "../functions/in-place-callback.js";
import { irVal, type IrType, type IrValueId } from "../nodes.js";
import { coerceIrNumeric } from "../numeric/numeric-slot-coercion.js";

const I32: IrType = irVal({ kind: "i32" });
const F64: IrType = irVal({ kind: "f64" });

/** The slice of from-ast's lowering context this module reads and changes. */
export interface InPlaceContext<C> {
  readonly builder: IrFunctionBuilder;
  /** Where a `return` goes with its value, `cx` being the context at the statement. Absent: out of the function. */
  readonly returnTarget?: (value: ts.Expression | undefined, cx: C) => void;
}

export interface InPlaceHost<C> {
  readonly lowerExpr: (expression: ts.Expression, cx: C, expected: IrType) => IrValueId;
  /** The truth of an expression, as an i32. */
  readonly lowerCondition: (expression: ts.Expression, cx: C) => IrValueId;
  /** The dynamic value of an expression. */
  readonly lowerValue: (expression: ts.Expression, cx: C) => IrValueId;
  readonly lowerDiscarded: (expression: ts.Expression, cx: C) => void;
  readonly lowerBody: (body: ts.Block, cx: C) => void;
  /** The context of the callback's body, whose parameters are the `values`. */
  readonly enter: (call: InPlaceCall, values: readonly IrValueId[], cx: C) => C;
}

/** Where the answer of a body with statements stays until its end. */
function answerSlot(b: IrFunctionBuilder, returns: Exclude<InPlaceResult, "nothing"> | "number"): Slot {
  if (typeof returns === "function") return returns();
  const isTruth = returns === "truth";
  const index = b.declareSlot("__answer", { kind: isTruth ? "i32" : "f64" });
  // A callback that ends without a value answers `undefined`, which is not true.
  if (isTruth) b.emitSlotWrite(index, b.emitConst({ kind: "i32", value: 0 }, I32));
  return { read: () => b.emitSlotRead(index), write: (value) => b.emitSlotWrite(index, value) };
}

/** Runs the callback of `call` on `values`, and answers what the method reads of its result. */
export function lowerInPlaceCallback<C extends InPlaceContext<C>>(
  call: InPlaceCall,
  values: readonly IrValueId[],
  cx: C,
  host: InPlaceHost<C>,
  returns: "number" | InPlaceResult = call.shape.returns,
): IrValueId | null {
  const { builder: b } = cx;
  const inner = host.enter(call, values, cx);
  const answer = (value: ts.Expression, at: C): IrValueId | null => {
    if (returns === "truth") return host.lowerCondition(value, at);
    if (typeof returns === "function") return host.lowerValue(value, at);
    if (returns === "number") return lowerProvenNumber(value, at, host);
    host.lowerDiscarded(value, at);
    return null;
  };
  const { body } = call.callback;
  if (!ts.isBlock(body)) return answer(body, inner);

  const label = b.freshLoopLabel();
  const slot = returns === "nothing" ? undefined : answerSlot(b, returns);
  const returnTarget = (value: ts.Expression | undefined, at: C): void => {
    const answered = value === undefined ? null : answer(value, at);
    if (answered !== null) slot!.write(answered);
    b.emitBrLabel(label, "break");
  };
  b.emitLabeledBlock({ label, body: b.collectBodyInstrs(() => host.lowerBody(body, { ...inner, returnTarget })) });
  return slot?.read() ?? null;
}

/** (#10780) What runs the function literal `fn` in place of its calls, if it may. */
export function inPlaceFunction<C extends InPlaceContext<C> & { readonly resolver?: InPlaceResolver }>(
  fn: ts.Expression,
  cx: C,
  host: InPlaceHost<C>,
): InPlaceFunction | undefined {
  const call = cx.resolver?.numberVectors?.isInPlace(fn) ? inPlaceCall(fn) : undefined;
  return call && ((given, returns) => lowerInPlaceCallback(call, given, cx, host, returns));
}

/** The f64 of an expression that the proof of a number vector says is a number. */
export function lowerProvenNumber<C extends InPlaceContext<C>>(
  expression: ts.Expression,
  cx: C,
  { lowerExpr }: Pick<InPlaceHost<C>, "lowerExpr">,
): IrValueId {
  const value = lowerExpr(expression, cx, F64);
  return coerceIrNumeric(cx.builder, value, F64, true) ?? value;
}
