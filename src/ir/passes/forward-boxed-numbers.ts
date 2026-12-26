// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { verifyIrIntrinsicSignature } from "../analysis/intrinsics.js";
import { irValueTypes } from "../analysis/value-types.js";
import { irVal, mapArray, mapNestedBuffers, type IrFunction, type IrInstr, type IrValueId } from "../nodes.js";
import { forEachBodyInstruction, isPlainCarrier } from "../core/node-questions.js";
import { renameDirectOperands, renameTerminatorOperands } from "./inline-small.js";

const F64 = irVal({ kind: "f64" });

/** What a carrier was made from. */
interface Boxed {
  readonly value: IrValueId;
  readonly kind: "number" | "boolean" | "string";
}

/**
 * The native number carrier stores either an exact signed i31 or the original
 * f64 (including -0). Its inverse can use the same SSA snapshot even across
 * effects. Never chase a mutable home or substitute a new read of its value.
 * (#8941) A boolean box gives back its ToNumber, 0 or 1. (#9133) The carrier of
 * a string is the string.
 * Hygiene drops a box only when the last carrier consumer is gone.
 */
export function forwardBoxedNumbers(fn: IrFunction): IrFunction {
  if (fn.asyncPlan) return fn;
  const boxes = new Map<IrValueId, Boxed>();
  const rename = new Map<IrValueId, IrValueId>();
  const converted = new Map<IrValueId, IrValueId>();
  let types: ReturnType<typeof irValueTypes> | undefined;
  const typesOf = () => (types ??= irValueTypes(fn));
  const box = (carrier: IrValueId, value: IrValueId, kind: Boxed["kind"]): void => {
    boxes.set(carrier, { value: rename.get(value) ?? value, kind });
  };
  const visit = (instr: IrInstr): void => {
    if (instr.result === null) return;
    // A narrowed use may copy a carrier into a fresh externref. A known
    // number box already is an externref, so this copy preserves its payload.
    if (instr.kind === "coerce.to_externref") {
      if (!isPlainCarrier(instr.resultType)) return;
      const boxed = boxes.get(instr.value);
      if (boxed) {
        boxes.set(instr.result, boxed);
        // Keep the original SSA carrier visible to the later box-sinking pass.
        // A copy in front of a guard would otherwise pin its box on both paths.
        if (boxed.kind === "number" && isPlainCarrier(typesOf().get(instr.value)))
          rename.set(instr.result, rename.get(instr.value) ?? instr.value);
      } else if (typesOf().get(instr.value)?.kind === "string") box(instr.result, instr.value, "string");
      return;
    }
    if (
      instr.kind !== "intrinsic" ||
      !["js.number.box", "js.boolean.box", "js.number.unbox", "js.value.as_string"].includes(instr.id) ||
      instr.provider ||
      verifyIrIntrinsicSignature(instr, typesOf()).length > 0
    )
      return;
    const input = instr.args[0]!;
    if (instr.id === "js.number.box" || instr.id === "js.boolean.box") {
      box(instr.result, input, instr.id === "js.number.box" ? "number" : "boolean");
      return;
    }
    const boxed = boxes.get(input);
    if (!boxed || (boxed.kind === "string") !== (instr.id === "js.value.as_string")) return;
    (boxed.kind === "boolean" ? converted : rename).set(instr.result, boxed.value);
  };
  forEachBodyInstruction(fn, visit);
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
