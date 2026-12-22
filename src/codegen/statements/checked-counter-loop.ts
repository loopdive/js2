// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The legacy lowering of a `for` loop in two copies; `ir/control-flow/checked-counter-loop.ts` has the rule (#3760). */
import { GENERAL_COPY, MAX_DENSE_LENGTH, type CheckedBounds } from "../../ir/analysis/loop-counter.js";
import { checkableBounds } from "../../ir/control-flow/checked-counter-loop.js";
import type { Instr } from "../../ir/types.js";
import type { ts } from "../../ts-api.js";
import { popBody, pushBody } from "../context/bodies.js";
import { getLocalType } from "../context/locals.js";
import type { CodegenContext, FunctionContext } from "../context/types.js";
import { shiftLoopDepths } from "./shared.js";

/** Emits `stmt` with `compile` in two copies when checking its bound gains it an int32 counter; else emits nothing. */
export function compileCheckedCounterLoop(
  ctx: CodegenContext,
  fctx: FunctionContext,
  stmt: ts.ForStatement,
  compile: (ctx: CodegenContext, fctx: FunctionContext, stmt: ts.ForStatement) => void,
): boolean {
  const known = fctx.checkedBounds;
  const bounds = checkableBounds(stmt, known, ({ text }) => {
    const index = fctx.boxedCaptures?.has(text) ? undefined : fctx.localMap.get(text);
    return index !== undefined && getLocalType(fctx, index)?.kind === "f64" ? index : undefined;
  });
  if (!bounds) return false;

  bounds.values.forEach((index, position) => {
    fctx.body.push({ op: "local.get", index }, { op: "f64.abs" }, { op: "f64.const", value: MAX_DENSE_LENGTH });
    fctx.body.push({ op: "f64.le" });
    if (position > 0) fctx.body.push({ op: "i32.and" });
  });
  const copy = (checked: CheckedBounds): Instr[] => {
    const outer = pushBody(fctx);
    shiftLoopDepths(fctx, 1);
    fctx.checkedBounds = checked;
    compile(ctx, fctx, stmt);
    fctx.checkedBounds = known;
    shiftLoopDepths(fctx, -1);
    const body = fctx.body;
    popBody(fctx, outer);
    return body;
  };
  const then = copy(bounds.checked);
  fctx.savedBodies.push(then); // an import added while the other copy is emitted shifts its indices too
  const otherwise = copy(GENERAL_COPY);
  fctx.savedBodies.pop();
  fctx.body.push({ op: "if", blockType: { kind: "empty" }, then, else: otherwise });
  return true;
}
