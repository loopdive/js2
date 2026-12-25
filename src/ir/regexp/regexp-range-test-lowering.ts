// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { RegExpLineTerminatorRangePlan } from "../analysis/regexp-line-terminator-range.js";
import { irBool } from "../numeric/boolean-brand.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

const i32 = irVal({ kind: "i32" });

export function lowerRegExpLineTerminatorRange(
  b: IrFunctionBuilder,
  plan: RegExpLineTerminatorRangePlan,
  regexp: IrValueId,
  callee: IrValueId,
  receiver: IrValueId,
  ordinary: () => IrValueId,
): IrValueId {
  if (forcesMiss()) return ordinary();
  const keys = plan.keys.map((key) => b.emitStringConst(key));
  return regexpBooleanProbe(
    b,
    "js.object.try-regexp-line-terminator-range",
    [regexp, callee, receiver, ...keys],
    ordinary,
  );
}

export function regexpBooleanProbe(
  b: IrFunctionBuilder,
  operation: "js.object.try-regexp-line-terminator-range" | "js.object.try-regexp-test",
  args: readonly IrValueId[],
  ordinary: () => IrValueId,
): IrValueId {
  const result = b.emitCall(
    irIntrinsicFuncRef(operation),
    args.map((value) => b.emitCoerceToExternref(value)),
    i32,
  )!;
  const zero = b.emitConst({ kind: "i32", value: 0 }, i32);
  const missed = b.emitBinary("i32.lt_s", result, zero, irBool());
  return b.emitIfElseValue(
    missed,
    ordinary,
    () => b.emitBox(b.emitBinary("i32.ne", result, zero, irBool()), irDynamic(JS_TAG_IDS.Boolean)),
    irDynamic(),
  );
}
