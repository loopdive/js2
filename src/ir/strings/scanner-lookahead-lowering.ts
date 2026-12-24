// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../../ts-api.js";
import { planScannerLookahead } from "../analysis/scanner-lookahead.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { speculativeReceiver, type SpeculativeHost } from "../functions/prepared-lane.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { irDynamic, irVal, type IrType, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";

const I32 = irVal({ kind: "i32" });
const F64 = irVal({ kind: "f64" });

/** Two character reads answered by one probe. The builder keeps the pair out of lifted and nested bodies. */
export interface ScannerLookahead {
  readonly builder: IrFunctionBuilder;
  readonly first: ts.Expression;
  readonly second: ts.Expression;
  readonly pair: IrValueId;
  readonly hit: IrValueId;
}

/** Probe both character reads at the function's entry. Each read keeps its ordinary lowering for a miss. */
export function emitScannerLookahead(
  stmts: readonly ts.Statement[],
  host: SpeculativeHost & { readonly builder: IrFunctionBuilder; readonly returnType: IrType | null },
): ScannerLookahead | undefined {
  const { builder: b, objectEnvironment, returnType, scope } = host;
  if (returnType?.kind !== "dynamic" || objectEnvironment) return;
  const receiver = speculativeReceiver(host);
  if (receiver === undefined) return;
  const plan = planScannerLookahead(stmts);
  if (!plan) return;
  const { first, second } = plan;
  const holdsDynamic = ({ name }: { name: string }) => {
    const binding = scope.get(name);
    return !binding || ("type" in binding && binding.type.kind === "dynamic");
  };
  if (!holdsDynamic(first) || !holdsDynamic(second)) return;
  const int = (value: number) => b.emitConst({ kind: "i32", value }, I32);
  const key = (name: string) => b.emitCoerceToExternref(b.emitStringConst(name));
  const pair = b.emitCall(
    irIntrinsicFuncRef("js.object.try-scanner-lookahead"),
    [b.emitCoerceToExternref(receiver), key(first.position), key(first.input), int(first.offset), int(second.offset)],
    I32,
  )!;
  const hit = b.emitBinary("i32.ne", pair, int(-1), irBool());
  return { builder: b, first: first.initializer, second: second.initializer, pair, hit };
}

/** The value of `expr` when it is one of the two probed reads: its half of the pair, or `ordinary` after a miss. */
export function readScannerLookahead(
  { builder: b, first, second, pair, hit }: ScannerLookahead,
  expr: ts.Expression,
  current: IrFunctionBuilder,
  ordinary: () => IrValueId,
): IrValueId | undefined {
  if (b !== current || (expr !== first && expr !== second)) return;
  const project = () => {
    const operand = b.emitConst({ kind: "i32", value: expr === first ? 0xffff : 16 }, I32);
    const value = b.emitBinary(expr === first ? "js.bitand" : "js.shr_u", pair, operand, I32);
    return b.emitBox(b.emitUnary("f64.convert_i32_s", value, F64), irDynamic(JS_TAG_IDS.NumberF64));
  };
  return b.emitIfElseValue(hit, project, ordinary, irDynamic());
}
