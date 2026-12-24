// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { verifyIrIntrinsicSignature } from "../analysis/intrinsics.js";
import { irValueTypes } from "../analysis/value-types.js";
import {
  forEachInstrDeep,
  irVal,
  mapArray,
  mapNestedBuffers,
  type IrFunction,
  type IrInstr,
  type IrValueId,
} from "../nodes.js";
import { renameDirectOperands, renameTerminatorOperands } from "./inline-small.js";

const F64 = irVal({ kind: "f64" });

/**
 * The native number carrier stores either an exact signed i31 or the original
 * f64 (including -0). Its inverse can use the same SSA snapshot even across
 * effects. Never chase a mutable home or substitute a new read of its value.
 * (#8941) A boolean box gives back its ToNumber, 0 or 1.
 * Hygiene drops a box only when the last carrier consumer is gone.
 */
export function forwardBoxedNumbers(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const boxes = new Map<IrValueId, { readonly value: IrValueId; readonly boolean: boolean }>();
  const rename = new Map<IrValueId, IrValueId>();
  const converted = new Map<IrValueId, IrValueId>();
  let types: ReturnType<typeof irValueTypes> | undefined;
  const visit = (instr: IrInstr): void => {
    if (instr.result === null) return;
    // A narrowed use may copy a carrier into a fresh externref. A known
    // number box already is an externref, so this copy preserves its payload.
    if (instr.kind === "coerce.to_externref") {
      const box = boxes.get(instr.value);
      const type = instr.resultType;
      if (box !== undefined && type?.kind === "val" && type.val.kind === "externref" && !type.typeRef)
        boxes.set(instr.result, box);
      return;
    }
    if (
      instr.kind !== "intrinsic" ||
      !["js.number.box", "js.boolean.box", "js.number.unbox"].includes(instr.id) ||
      instr.provider ||
      verifyIrIntrinsicSignature(instr, (types ??= irValueTypes(fn))).length > 0
    )
      return;
    const input = instr.args[0]!;
    if (instr.id !== "js.number.unbox") {
      boxes.set(instr.result, { value: rename.get(input) ?? input, boolean: instr.id === "js.boolean.box" });
      return;
    }
    const box = boxes.get(input);
    if (box !== undefined) (box.boolean ? converted : rename).set(instr.result, box.value);
  };
  for (const block of fn.blocks) for (const root of block.instrs) forEachInstrDeep(root, visit);
  if (!rename.size && !converted.size) return fn;
  const rewrite = (buffer: readonly IrInstr[]): readonly IrInstr[] =>
    mapArray(buffer, (instr) => {
      const rand = instr.result === null ? undefined : converted.get(instr.result);
      if (rand === undefined) return mapNestedBuffers(renameDirectOperands(instr, rename), rewrite);
      const { result, site } = instr;
      return { kind: "unary", op: "f64.convert_i32_s", rand, result, resultType: F64, site };
    });
  return {
    ...fn,
    blocks: fn.blocks.map((block) => ({
      ...block,
      instrs: rewrite(block.instrs),
      terminator: renameTerminatorOperands(block.terminator, rename),
    })),
  };
}
