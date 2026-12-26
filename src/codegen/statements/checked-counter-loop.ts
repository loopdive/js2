// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The legacy lowering of a `for` loop in two copies; `ir/control-flow/checked-counter-loop.ts` has the rule (#3760). */
import { counterCheckOf, type NameKind } from "../../ir/analysis/counter-loop-copies.js";
import { MAX_CHECKED_BOUND } from "../../ir/analysis/counter-bounds.js";
import { NOTHING_CHECKED, type CheckedBounds } from "../../ir/analysis/loop-counter.js";
import type { Instr } from "../../ir/types.js";
import type { ts } from "../../ts-api.js";
import { popBody, pushBody } from "../context/bodies.js";
import { getLocalType } from "../context/locals.js";
import type { CodegenContext, FunctionContext } from "../context/types.js";
import { getArrTypeIdxFromVec } from "../registry/types.js";
import { compileExpression } from "../shared.js";
import { shiftLoopDepths } from "./shared.js";

const NUMBERS: ReadonlySet<string> = new Set(["i8", "i16", "i32", "f32", "f64"]);

/** Emits `stmt` with `compile` in two copies when checking its bound gains it an int32 counter; else emits nothing. */
export function compileCheckedCounterLoop(
  ctx: CodegenContext,
  fctx: FunctionContext,
  stmt: ts.ForStatement,
  compile: (ctx: CodegenContext, fctx: FunctionContext, stmt: ts.ForStatement) => void,
): boolean {
  const check = fctx.checkedBounds ? undefined : counterCheckOf(stmt, (name) => kindOfName(ctx, fctx, name));
  if (!check) return false;
  const compileChecked = (checked: CheckedBounds): void => {
    fctx.checkedBounds = checked;
    compile(ctx, fctx, stmt);
    fctx.checkedBounds = undefined;
  };
  if (check.bounds.length === 0) {
    compileChecked(check.checked);
    return true;
  }

  check.bounds.forEach(({ name, length }, position) => {
    const type = compileExpression(ctx, fctx, length ?? name, { kind: "f64" });
    if (type?.kind === "i32") fctx.body.push({ op: "f64.convert_i32_u" }); // a `length`
    fctx.body.push({ op: "f64.abs" }, { op: "f64.const", value: MAX_CHECKED_BOUND }, { op: "f64.le" });
    if (position > 0) fctx.body.push({ op: "i32.and" });
  });
  const copy = (checked: CheckedBounds): Instr[] => {
    const outer = pushBody(fctx);
    shiftLoopDepths(fctx, 1);
    compileChecked(checked);
    shiftLoopDepths(fctx, -1);
    const body = fctx.body;
    popBody(fctx, outer);
    return body;
  };
  const then = copy(check.checked);
  fctx.savedBodies.push(then); // an import added while the other copy is emitted shifts its indices too
  const otherwise = copy(NOTHING_CHECKED);
  fctx.savedBodies.pop();
  fctx.body.push({ op: "if", blockType: { kind: "empty" }, then, else: otherwise });
  return true;
}

function kindOfName(ctx: CodegenContext, fctx: FunctionContext, { text }: ts.Identifier): NameKind {
  const index = fctx.boxedCaptures?.has(text) ? undefined : fctx.localMap.get(text);
  const type = index === undefined ? undefined : getLocalType(fctx, index);
  if (type?.kind === "f64") return "number";
  if (type?.kind === "i32") return "scalar";
  if (type?.kind !== "ref" && type?.kind !== "ref_null") return undefined;
  if (type.typeIdx === ctx.anyStrTypeIdx || type.typeIdx === ctx.nativeStrTypeIdx) return "short";
  const elements = ctx.mod.types[getArrTypeIdxFromVec(ctx, type.typeIdx)];
  return elements?.kind === "array" && NUMBERS.has(elements.element.kind) ? "numbers" : undefined;
}
