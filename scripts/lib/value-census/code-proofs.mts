// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the finished code of a compile does at each operation that needs a type. The reading is that of the
// performance report (`provenOperations`, #9513), with two adjustments that go when the report makes them itself
// (#10772): a body that the compiler derived from a function of the program is a function of the program, and an arm
// that only throws or fills a cache is no general code of an operation that has other code.
import { fillsCache, forEachBodyInstruction } from "../../../src/ir/core/node-questions.ts";
import { type IrFunction, type IrInstr, mapNestedBuffers } from "../../../src/ir/core/nodes.ts";
import type { PreparedIrProgram } from "../../../src/ir/program/prepared-contracts.ts";
import { provenOperations, type TypeProof } from "../../../src/ir/text/type-proofs.ts";
import { isLiftedBodyRole, isVersionRole } from "../../../src/shared/contracts/identity-values.ts";

/** `removed`: no instruction of the finished code belongs to the operation. */
export type CodeProof = TypeProof | "removed";

export interface CodeProofs {
  /** As the report counts today. */
  readonly reported: CodeProof;
  /** With both adjustments. */
  readonly code: CodeProof;
}

const endsInThrow = (arm: readonly IrInstr[]): boolean => {
  const last = arm.at(-1);
  if (!last) return false;
  if (last.kind === "throw") return true;
  return (last.kind === "if" || last.kind === "if.stmt") && endsInThrow(last.then) && endsInThrow(last.else);
};

/** The buffer without the arms that end in a throw, and without the arm that fills a cache beside an empty one. */
function withoutRareArms(buffer: readonly IrInstr[]): readonly IrInstr[] {
  return buffer.map((instr) => {
    if (instr.kind !== "if" && instr.kind !== "if.stmt") return mapNestedBuffers(instr, withoutRareArms);
    const isRare = (arm: readonly IrInstr[], other: readonly IrInstr[]): boolean =>
      arm.length > 0 && (endsInThrow(arm) || (fillsCache(instr) && other.length === 0));
    return {
      ...instr,
      then: isRare(instr.then, instr.else) ? [] : withoutRareArms(instr.then),
      else: isRare(instr.else, instr.then) ? [] : withoutRareArms(instr.else),
    };
  });
}

/** The key of a place in both readings: the file, then the key of `keyOfOperation`. */
export const placeKey = (file: string, operationKey: string): string => `${file}:${operationKey}`;

/** A helper that the compiler adds has the role of a lifted body too, and no place in a source. */
function hasPlace(fn: IrFunction): boolean {
  let found = false;
  forEachBodyInstruction(fn, ({ site }) => {
    found ||= site?.file !== undefined;
  });
  return found;
}

/** The proofs by `placeKey`, for the places that `isOperation` names. */
export function codeProofs(
  { ir, inventory, derivedUnits }: PreparedIrProgram,
  isOperation: (file: string, operationKey: string) => boolean,
): (place: string) => CodeProofs {
  const written = new Set<string>(inventory.allUnits.map(({ id }) => id));
  const placed = new Set<string>(ir.functions.filter(hasPlace).map(({ unitId }) => unitId));
  const own = new Set<string>(written);
  for (const { id, role } of derivedUnits)
    if ((isLiftedBodyRole(role) || isVersionRole(role)) && placed.has(id)) own.add(id);
  const read = (functions: PreparedIrProgram["ir"]["functions"], units: ReadonlySet<string>) =>
    new Map(
      provenOperations(functions, isOperation, (unit) => units.has(unit)).map(
        ({ file, line, column, end, proof }) => [placeKey(file, `${line}:${column - 1}:${end}`), proof] as const,
      ),
    );
  const reported = read(ir.functions, written);
  const withoutRare = ir.functions.map((fn) => ({
    ...fn,
    blocks: fn.blocks.map((block) => ({ ...block, instrs: withoutRareArms(block.instrs) })),
  }));
  const adjusted = read(withoutRare, own);
  return (place) => {
    const before = reported.get(place) ?? "removed";
    return { reported: before, code: adjusted.get(place) ?? before };
  };
}
