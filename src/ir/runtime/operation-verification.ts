// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10053) Checks an instruction against the row of its operation, and against the rules that no row can say. */
import { fieldOf, rowOf, type DescribedInstr } from "../core/instruction-fields.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import { stringRepeatProblems } from "./string-repeat-verification.js";
import { describeKind } from "./value-kinds.js";
import { vectorProblems } from "./vector-verification.js";
import { memoryProblems } from "./verify-memory.js";

interface KnownValues {
  readonly typeOf: ReadonlyMap<IrValueId, IrType>;
  readonly definitions: ReadonlyMap<IrValueId, IrInstr>;
  readonly numSlots: number;
}

/** The lowering emits a bare `local.get` for each of these slots, so one the function lacks is invalid Wasm. */
export function slotProblems(instr: IrInstr, names: readonly string[], numSlots: number): string[] {
  const problems: string[] = [];
  for (const name of names) {
    const slot = fieldOf<number>(instr, name);
    if (!Number.isSafeInteger(slot) || slot < 0 || slot >= numSlots)
      problems.push(`${instr.kind} ${name} ${slot} out of bounds (function has ${numSlots} slots)`);
  }
  return problems;
}

const NONE: readonly string[] = [];

function ownProblems(instr: DescribedInstr, { typeOf, definitions }: KnownValues): readonly string[] {
  switch (instr.kind) {
    case "string.repeat":
      return stringRepeatProblems(instr, definitions);
    case "memory.load":
    case "memory.store":
      return memoryProblems(instr, typeOf);
    case "string.const":
    case "string.concat":
    case "string.eq":
    case "string.len":
    case "string.char_at":
    case "string.char_code_at":
    case "memory.bulk":
    case "memory.grow":
    case "forof.string":
      return NONE;
    default:
      return vectorProblems(instr, typeOf);
  }
}

/** Hands each problem to `report`. A type that is not known is none. */
export function checkDescribed(instr: DescribedInstr, known: KnownValues, report: (problem: string) => void): void {
  const { operands, result, slots } = rowOf(instr.kind);
  const check = (role: string, type: IrType | null | undefined, wanted: string): void => {
    if (type && describeKind(type) !== wanted)
      report(`${instr.kind} ${role} must be ${wanted}, got ${describeKind(type)}`);
  };
  for (const { name, type } of operands) if (type) check(name, known.typeOf.get(fieldOf<IrValueId>(instr, name)), type);
  if (result && instr.result !== null) check("resultType", instr.resultType, result);
  if (slots.length > 0) slotProblems(instr, slots, known.numSlots).forEach(report);
  ownProblems(instr, known).forEach(report);
}
