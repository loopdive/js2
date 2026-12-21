// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { ts } from "../../ts-api.js";
import { planAsciiRadixLoop } from "../analysis/ascii-radix-loop.js";
import { irBool } from "../numeric/boolean-brand.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef } from "../callable-bindings.js";
import type { ScopeBinding } from "../from-ast.js";
import { asVal, irVal, type IrType, type IrValueId } from "../nodes.js";

const I32 = irVal({ kind: "i32" });
const F64 = irVal({ kind: "f64" });
const BOOL = irBool();

interface NumericDestination {
  readonly binding: Extract<ScopeBinding, { kind: "slot" | "local" }>;
  readonly type: IrType;
}

function numberDestination(binding: ScopeBinding | undefined, block: ts.Node): NumericDestination | undefined {
  const type =
    binding?.kind === "slot"
      ? (binding.asType ?? binding.type)
      : binding?.kind === "local" && binding.bodyVar === block && binding.type.kind === "boxed"
        ? binding.type.inner
        : undefined;
  if (!type || (binding?.kind !== "slot" && binding?.kind !== "local")) return;
  const scalar = asVal(type);
  if (type.kind === "dynamic" || scalar?.kind === "f64" || (scalar?.kind === "i32" && !scalar.boolean))
    return { binding, type };
}

function simpleValue(b: IrFunctionBuilder, binding: ScopeBinding | undefined): IrValueId | undefined {
  if (binding?.kind === "local") return binding.value;
  if (binding?.kind === "slot" && !binding.asType) return b.emitSlotRead(binding.slotIndex);
}

function storeNumber(b: IrFunctionBuilder, destination: NumericDestination, value: IrValueId): void {
  const { binding, type } = destination;
  if ((binding.kind === "slot" && binding.i32Storage) || asVal(type)?.kind === "i32")
    value = b.emitUnary("i32.trunc_sat_f64_s", value, I32);
  else if (type.kind === "dynamic") value = b.emitBox(value, type);
  if (binding.kind === "slot") b.emitSlotWrite(binding.slotIndex, value);
  else b.emitRefCellSet(binding.value, value);
}

/** Project only the initialized loop. The original loop follows every checked miss. */
export function emitAsciiRadixReduction(
  loop: ts.ForStatement,
  b: IrFunctionBuilder,
  scope: ReadonlyMap<string, ScopeBinding>,
  checker: ts.TypeChecker,
  ordinary: () => void,
): boolean {
  const plan = planAsciiRadixLoop(loop, checker);
  if (!plan) return false;
  const receiver = scope.get("this");
  const radix = scope.get(plan.radix);
  const length = scope.get(plan.length);
  const gate = plan.gate && scope.get(plan.gate);
  const total = numberDestination(scope.get(plan.total), loop.parent);
  const last = numberDestination(scope.get(plan.last), loop.parent);
  if (
    receiver?.kind !== "local" ||
    receiver.type.kind !== "dynamic" ||
    (radix?.kind !== "slot" && radix?.kind !== "local") ||
    radix.type.kind !== "dynamic" ||
    (length?.kind !== "slot" && length?.kind !== "local") ||
    length.type.kind !== "dynamic" ||
    (plan.gate && (!gate || (gate.kind !== "local" && gate.kind !== "slot"))) ||
    !total ||
    !last
  )
    return false;
  const radixValue = simpleValue(b, radix);
  const lengthValue = simpleValue(b, length);
  if (radixValue === undefined || lengthValue === undefined) return false;
  const constant = (value: number) => b.emitConst({ kind: "f64", value }, F64);
  const key = (name: string) => b.emitCoerceToExternref(b.emitStringConst(name));
  const result = b.emitCall(
    irIntrinsicFuncRef("js.object.try-ascii-radix-reduction"),
    [
      b.emitCoerceToExternref(receiver.value),
      key(plan.position),
      key(plan.input),
      b.emitCoerceToExternref(radixValue),
      b.emitCoerceToExternref(lengthValue),
      b.emitConst({ kind: "i32", value: plan.excluded }, I32),
    ],
    F64,
  )!;
  const accepted = b.emitBinary("f64.ge", result, constant(0), BOOL);
  b.emitIfStmt({
    cond: accepted,
    then: b.collectBodyInstrs(() => {
      const scale = constant(0x100000000);
      const code = b.emitUnary("f64.floor", b.emitBinary("f64.div", result, scale, F64), F64);
      const high = b.emitBinary("f64.mul", code, scale, F64);
      storeNumber(b, total, b.emitBinary("f64.sub", result, high, F64));
      storeNumber(b, last, code);
    }),
    else: b.collectBodyInstrs(ordinary),
  });
  return true;
}
