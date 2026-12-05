// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { planAsciiSwitch } from "./analysis/ascii-prefix-loop.js";
import { irBool } from "./boolean-brand.js";
import type { IrFunctionBuilder } from "./builder.js";
import { irIntrinsicFuncRef } from "./callable-bindings.js";
import { irVal, type IrValueId } from "./nodes.js";

const IR_I32 = irVal({ kind: "i32" });
const IR_BOOL = irBool();

/** A proved exit bypasses the original condition after the runtime publishes the cursor. */
export function lowerAsciiSwitchPlan(
  b: IrFunctionBuilder,
  receiver: IrValueId,
  plan: NonNullable<ReturnType<typeof planAsciiSwitch>>,
  original: () => IrValueId,
): IrValueId {
  const { trivia } = plan;
  const keys = [plan.position, plan.input];
  if (trivia)
    keys.push(
      trivia.options,
      trivia.locations,
      trivia.callback,
      trivia.lineMethod,
      trivia.lineSource,
      trivia.blockMethod,
      trivia.blockSource,
    );
  const exit = b.emitCall(
    irIntrinsicFuncRef(trivia ? "js.object.scan-proven-trivia" : "js.object.ascii-switch-exit"),
    [
      b.emitCoerceToExternref(receiver),
      ...keys.map((value) => b.emitCoerceToExternref(b.emitStringConst(value))),
      ...[...plan.consume, ...plan.exit].map((value) => b.emitConst({ kind: "i32", value }, IR_I32)),
    ],
    IR_I32,
  )!;
  const known = b.emitBinary("i32.ne", exit, b.emitConst({ kind: "i32", value: 0 }, IR_I32), IR_BOOL);
  return b.emitIfElseValue(known, () => b.emitConst({ kind: "bool", value: false }, IR_BOOL), original, IR_BOOL);
}
