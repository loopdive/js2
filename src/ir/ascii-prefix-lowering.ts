// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { ts } from "../ts-api.js";
import { planAsciiPrefix, planAsciiWordEnd, type PrefixPlan } from "./analysis/ascii-prefix-loop.js";
import { irBool } from "./boolean-brand.js";
import type { IrFunctionBuilder } from "./builder.js";
import { irIntrinsicFuncRef } from "./callable-bindings.js";
import { asVal, forEachInstrDeep, irDynamic, irVal, type IrInstr, type IrType, type IrValueId } from "./nodes.js";
import type { ScopeBinding } from "./from-ast.js";

const IR_I32 = irVal({ kind: "i32" });
const IR_BOOL = irBool();

const EXTERNAL = irVal({ kind: "externref" });

function zero(b: IrFunctionBuilder): IrValueId {
  return b.emitConst({ kind: "i32", value: 0 }, IR_I32);
}

const ints = (b: IrFunctionBuilder, words: readonly number[]) =>
  words.map((value) => b.emitConst({ kind: "i32", value }, IR_I32));

function readCarrier(b: IrFunctionBuilder, binding: ScopeBinding | undefined): IrValueId | undefined {
  if (binding?.kind !== "local" && binding?.kind !== "slot") return;
  const type = binding.type;
  if (type.kind !== "dynamic" && type.kind !== "string" && asVal(type)?.kind !== "externref") return;
  const value = binding.kind === "local" ? binding.value : b.emitSlotRead(binding.slotIndex);
  return asVal(b.typeOf(value))?.kind === "externref" ? value : b.emitCoerceToExternref(value);
}

function emitWordExit(
  b: IrFunctionBuilder,
  stmt: ts.WhileStatement,
  plan: PrefixPlan,
  operands: { source: readonly IrValueId[]; consume: readonly IrValueId[] },
  scope: ReadonlyMap<string, ScopeBinding>,
  returns: IrType | null,
  clear: () => void,
): void {
  if (!returns || (returns.kind !== "dynamic" && returns.kind !== "string" && asVal(returns)?.kind !== "externref"))
    return;
  const tail = planAsciiWordEnd(stmt, plan);
  if (!tail) return;
  const word = readCarrier(b, scope.get(tail.word.text));
  const chunkStart = readCarrier(b, scope.get(tail.chunkStart.text));
  if (word === undefined || chunkStart === undefined) return;
  const result = b.emitCall(
    irIntrinsicFuncRef("js.object.scan-ascii-word"),
    [...operands.source, word, chunkStart, ...operands.consume, ...ints(b, tail.exit)],
    EXTERNAL,
  )!;
  const found = b.emitUnary("i32.eqz", b.emitRefIsNull(result), IR_BOOL);
  const finish = b.collectBodyInstrs(() => {
    clear();
    const carried = returns.kind === "val" ? result : b.emitBox(result, irDynamic());
    b.emitEarlyReturn(returns.kind === "string" ? b.emitDynStringCarrier(carried) : carried);
  });
  b.emitIfStmt({ cond: found, then: finish, else: [] });
}

/** Try a complete checked word, then the existing prefix and original loop on a miss. */
export function emitAsciiPrefixPlan(
  b: IrFunctionBuilder,
  stmt: ts.WhileStatement,
  scope: ReadonlyMap<string, ScopeBinding>,
  returns: IrType | null,
  body: readonly IrInstr[],
): void {
  const receiver = scope.get("this");
  if (receiver?.kind !== "local") return;
  const plan = planAsciiPrefix(stmt);
  if (
    !plan ||
    scope.has(plan.predicate) ||
    plan.passiveArguments.some((name) => {
      const binding = scope.get(name);
      return binding?.kind !== "local" && binding?.kind !== "slot";
    })
  )
    return;
  const flag = plan.lastFlag ? scope.get(plan.lastFlag) : undefined;
  if (plan.lastFlag && (flag?.kind !== "slot" || flag.type.kind !== "val" || flag.type.val.kind !== "i32")) return;
  let callsLexicalPredicate = false;
  for (const root of body) {
    forEachInstrDeep(root, (instruction) => {
      if (
        instruction.kind === "call" &&
        instruction.target.binding.kind === "unit" &&
        instruction.target.name === plan.predicate
      )
        callsLexicalPredicate = true;
    });
  }
  if (!callsLexicalPredicate) return;
  const clear = () => {
    if (flag?.kind === "slot") b.emitSlotWrite(flag.slotIndex, b.emitConst({ kind: "bool", value: false }, IR_BOOL));
  };
  const keys = [plan.position, plan.input, plan.forward, plan.forwardSource, plan.reader, plan.readerSource];
  const operands = {
    source: [
      b.emitCoerceToExternref(receiver.value),
      ...keys.map((key) => b.emitCoerceToExternref(b.emitStringConst(key))),
    ],
    consume: ints(b, plan.bitmap),
  };
  emitWordExit(b, stmt, plan, operands, scope, returns, clear);
  const count = b.emitCall(
    irIntrinsicFuncRef("js.object.advance-ascii-prefix"),
    [...operands.source, ...operands.consume],
    IR_I32,
  )!;
  if (flag?.kind === "slot") {
    const consumed = b.emitBinary("i32.ne", count, zero(b), IR_BOOL);
    b.emitIfStmt({ cond: consumed, then: b.collectBodyInstrs(clear), else: [] });
  }
}
