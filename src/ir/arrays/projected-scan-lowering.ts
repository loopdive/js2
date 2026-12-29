// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10347) Read a precomputed count only at exact numeric indices. */
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { ts } from "../../ts-api.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import type { LowerCtx } from "../lowering/ast-context.js";
import { type IrValueId, asVal, irVal, irDynamic } from "../nodes.js";
import { emitIsExactIndex } from "./array-element-lowering.js";
import type { NumberBufferLoweringHost } from "./number-buffer-lowering.js";
import { I32, i32 } from "./place-loops.js";

export function lowerProjectedScan(
  call: ts.CallExpression,
  cx: LowerCtx,
  hostOf: (cx: LowerCtx) => NumberBufferLoweringHost,
  ordinary: (call: ts.CallExpression, cx: LowerCtx) => IrValueId | null,
): IrValueId | undefined {
  if (cx.sourceMap || cx.objectEnvironment) return;
  const scan = cx.resolver?.numberVectors?.scanOf(call);
  if (!scan || forcesMiss()) return;
  const { row, column, length } = scan;
  const host = hostOf(cx);
  const b = host.builder;
  host.checkInitialized(row.expression);
  const expression = row.argumentExpression;
  const value = host.lowerValue(expression);
  const f64 = irVal({ kind: "f64" });
  // An index on the carrier must not be coerced by the guard.
  const key =
    b.typeOf(value).kind === "dynamic"
      ? b.emitIfElseValue(
          b.emitTagTest(value, JS_TAG_IDS.NumberF64),
          () => b.emitUnbox(value, JS_TAG_IDS.NumberF64),
          () => b.emitConst({ kind: "f64", value: NaN }, f64),
          f64,
        )
      : value;
  const word = asVal(b.typeOf(key))?.kind === "i32";
  const index = word ? key : b.emitUnary("i32.trunc_sat_f64_s", key, I32);
  const bounded = b.emitBinary("i32.lt_u", index, i32(b, length), I32);
  const cond = word ? bounded : b.emitBinary("i32.and", bounded, emitIsExactIndex(index, key, b), I32);
  let miss!: IrValueId;
  const slow = b.collectBodyInstrs(() => {
    miss = ordinary(call, { ...cx, evaluatedKey: { expression, value } })!;
  });
  const resultType = b.typeOf(miss);
  let hit!: IrValueId;
  const fast = b.collectBodyInstrs(() => {
    const number =
      typeof column === "number" ? b.emitConst({ kind: "f64", value: column }, f64) : b.emitBufferGet(column, index);
    hit =
      resultType.kind === "dynamic"
        ? b.emitBox(number, resultType)
        : asVal(resultType)?.kind === "i32"
          ? b.emitUnary("i32.trunc_sat_f64_s", number, resultType)
          : number;
  });
  return b.emitIfElse({
    cond,
    then: fast,
    thenValue: hit,
    else: slow,
    elseValue: miss,
    resultType,
  });
}

/** After the ordinary store succeeds, replace the previous contribution.
 * RHS evaluation (including nested calls or throws) is already complete. */
export function storeWithScan(
  cell: ts.ElementAccessExpression,
  rhs: ts.Expression,
  cx: LowerCtx,
  store: (cell: ts.ElementAccessExpression, rhs: ts.Expression, cx: LowerCtx) => IrValueId,
  box: (value: IrValueId, rhs: ts.Expression, cx: LowerCtx) => IrValueId,
): IrValueId {
  const stored = store(cell, rhs, cx);
  const change = cx.resolver?.numberVectors?.scanWrite(cell);
  if (!change) return stored;
  const { column, flags, texts, index, bit } = change;
  const b = cx.builder,
    value = box(stored, rhs, cx);
  let hit = i32(b, 0);
  for (const text of texts) {
    const literal = b.emitBox(b.emitStringConst(text), irDynamic());
    const matches = b.emitDynEq(value, literal, { loose: false, negate: false });
    hit = b.emitBinary("i32.or", hit, matches, I32);
  }
  const row = i32(b, index),
    at = i32(b, bit);
  const delta = b.emitBinary("i32.sub", hit, b.emitBufferGet(flags, at), I32);
  const number = irVal({ kind: "f64" });
  const next = b.emitBinary(
    "f64.add",
    b.emitBufferGet(column, row),
    b.emitUnary("f64.convert_i32_s", delta, number),
    number,
  );
  b.emitBufferSet(flags, at, hit);
  b.emitBufferSet(column, row, next);
  return stored;
}
