// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the calls of a module take, for the passes that predict or follow what a call receives. */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

const MAX_DISTANCE = 96;
/** An operand with whole statements in it, such as an object literal in another, is as long as the source makes it. */
const MAX_STATEMENT_DISTANCE = 4096;

/** How many operands a statement takes: an instruction that leaves nothing. */
function statementOperands(
  op: NeutralInstr,
  signature: (index: number) => FuncTypeDef | undefined,
  target: (op: NeutralInstr) => number | undefined,
): number | undefined {
  if (op.op === "local.set" || op.op === "global.set" || op.op === "drop") return 1;
  const id = op.op === "call" ? target(op) : undefined;
  const called = id === undefined ? undefined : signature(id);
  return called?.results.length === 0 ? called.params.length : undefined;
}

/**
 * The place of the instruction that leaves the operand `fromEnd` (1 for the last) of the instruction at `ops[at]`.
 * It walks backward over single-result expressions, with `statements` also over the straight-line statements between
 * them, and an unsupported producer has no answer. Nothing is evaluated here or moved across a call or branch.
 */
export function operandPlace(
  ops: readonly NeutralInstr[],
  at: number,
  fromEnd: number,
  signature: (index: number) => FuncTypeDef | undefined,
  target: (op: NeutralInstr) => number | undefined,
  statements = false,
): number | undefined {
  let remaining = fromEnd;
  for (let i = at - 1; i >= 0 && i >= at - (statements ? MAX_STATEMENT_DISTANCE : MAX_DISTANCE); i--) {
    const op = ops[i]!;
    const taken = statements ? statementOperands(op, signature, target) : undefined;
    if (taken !== undefined) {
      remaining += taken;
      continue;
    }
    if (remaining === 1) return i;
    switch (op.op) {
      case "local.get":
      case "global.get":
      case "i32.const":
      case "f64.const":
      case "i64.const":
      case "object.null":
        remaining--;
        break;
      case "record.get":
      case "local.tee":
      case "object.as":
      case "object.is":
      case "object.is_null":
      case "object.non_null":
      case "integer.box":
      case "i32.eqz":
      case "i32.trunc_sat_f64_s":
      case "f64.neg":
      case "f64.abs":
      case "f64.sqrt":
      case "f64.floor":
      case "f64.ceil":
      case "f64.trunc":
      case "f64.convert_i32_s":
      case "f64.convert_i32_u":
        break;
      case "sequence.get":
      case "i32.and":
      case "i32.or":
      case "i32.xor":
      case "i32.shl":
      case "i32.shr_s":
      case "i32.shr_u":
      case "i32.eq":
      case "i32.ne":
      case "i32.lt_s":
      case "i32.le_s":
      case "i32.gt_s":
      case "i32.ge_s":
      case "i32.add":
      case "i32.sub":
      case "i32.mul":
      case "f64.eq":
      case "f64.ne":
      case "f64.lt":
      case "f64.le":
      case "f64.gt":
      case "f64.ge":
      case "f64.min":
      case "f64.max":
      case "f64.add":
      case "f64.sub":
      case "f64.mul":
      case "f64.div":
        remaining++;
        break;
      case "if":
        if (op.blockType.kind !== "val") return;
        break;
      case "block":
        if (op.blockType.kind !== "val") return;
        remaining--;
        break;
      case "call": {
        const id = target(op);
        const called = id === undefined ? undefined : signature(id);
        if (called?.results.length !== 1) return;
        remaining += called.params.length - 1;
        break;
      }
      default:
        return;
    }
  }
}

export type CallOperands = ReturnType<typeof callOperands>;

export function callOperands(mod: PhysicalModuleStorage<NeutralInstr>) {
  const types = indexPhysicalTypes(mod.types).entries;
  const target = (op: NeutralInstr | undefined): number | undefined =>
    op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
  const signature = (index: number | undefined): FuncTypeDef | undefined => {
    const fn = index === undefined ? undefined : mod.functions[index];
    const type = fn && types[fn.typeIdx]?.definition;
    return type?.kind === "func" ? type : undefined;
  };

  const operand = (ops: readonly NeutralInstr[], at: number, fromEnd: number): number | undefined =>
    operandPlace(ops, at, fromEnd, signature, target);
  /** `operand` past the statements between the operands. */
  const statementOperand = (ops: readonly NeutralInstr[], at: number, fromEnd: number): number | undefined =>
    operandPlace(ops, at, fromEnd, signature, target, true);
  /** The place of the first operand of the call at `ops[at]`, which takes at least one. */
  const firstOperand = (ops: readonly NeutralInstr[], at: number): number | undefined =>
    operand(ops, at, signature(target(ops[at]))!.params.length);
  return { types, target, signature, operand, statementOperand, firstOperand };
}
