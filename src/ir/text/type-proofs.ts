// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9513) What the compiler knew of the types that each operation of the source works on, read off the final IR.

import { forEachNestedBuffer, type IrFunction, type IrInstr, type IrSiteId } from "../core/nodes.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { type TypeWork, typeWorkOf } from "./type-work.js";

/**
 * `proven`: no question about a type is left. `guessed`: a check at run time leads to code for one type, beside the
 * general code. `dynamic`: only the general code is there, which finds out what the value is each time.
 */
export type TypeProof = "proven" | "guessed" | "dynamic";

/** From the best to the worst: an operation is as good as the worst part of it, in every place that it was copied to. */
const PROOFS: readonly TypeProof[] = ["proven", "guessed", "dynamic"];

/** Several nodes of the source begin at the same place, so the end belongs to the name of one. */
export const operationKey = ({ line, column, end }: Pick<IrSiteId, "line" | "column" | "end">): string =>
  `${line}:${column}:${end}`;

export interface ProvenOperation {
  readonly file: string;
  readonly line: number;
  /** From 1. */
  readonly column: number;
  /** The offset in the text of the file where the operation ends. */
  readonly end: number;
  readonly proof: TypeProof;
}

interface Found {
  readonly site: IrSiteId;
  proof: TypeProof;
  /** Whether a part of it works for one type only. */
  isDirect: boolean;
}
type FoundByPlace = Map<string, Found>;

const PROOF_OF: Readonly<Record<TypeWork, TypeProof>> = {
  silent: "proven",
  direct: "proven",
  question: "guessed",
  general: "dynamic",
};

/**
 * `isOperation` says which places of the source count, `isSource` which functions are the program's own. An operation
 * that an optimization removed is not in the answer.
 */
export function provenOperations(
  functions: readonly IrFunction[],
  isOperation: (file: string, key: string) => boolean,
  isSource: (unitId: IrUnitId) => boolean,
): ProvenOperation[] {
  const callsSource = (instr: IrInstr): boolean =>
    instr.kind === "call" && instr.target.binding.kind === "unit" && isSource(instr.target.binding.unitId);

  const visit = (instrs: readonly IrInstr[], found: FoundByPlace): FoundByPlace => {
    for (const instr of instrs) {
      const { site } = instr;
      if (site?.end !== undefined && site.file !== undefined) {
        const key = operationKey(site);
        const work = typeWorkOf(instr, callsSource);
        if (isOperation(site.file, key))
          add(found, `${site.file}:${key}`, { site, proof: PROOF_OF[work], isDirect: work === "direct" });
      }
      if (instr.kind === "if" || instr.kind === "if.stmt")
        addArms(visit(instr.then, new Map()), visit(instr.else, new Map()), found);
      else forEachNestedBuffer(instr, (body) => void visit(body, found));
    }
    return found;
  };

  const found: FoundByPlace = new Map();
  for (const { blocks } of functions) for (const { instrs } of blocks) visit(instrs, found);
  return [...found.values()].map(({ site, proof }) => ({
    file: site.file!,
    line: site.line!,
    column: site.column! + 1,
    end: site.end!,
    proof,
  }));
}

/** The general code in one arm is what is left when a guess fails, if the other arm does the same for one type. */
function addArms(yes: FoundByPlace, no: FoundByPlace, found: FoundByPlace): void {
  for (const [arm, other] of [
    [yes, no],
    [no, yes],
  ] as const) {
    for (const [place, part] of arm) {
      const beside = other.get(place);
      const isGuess = part.proof === "dynamic" && beside?.isDirect && beside.proof !== "dynamic";
      add(found, place, isGuess ? { ...part, proof: "guessed" } : part);
    }
  }
}

function add(found: FoundByPlace, place: string, part: Found): void {
  const before = found.get(place);
  if (!before) {
    found.set(place, { ...part });
    return;
  }
  before.isDirect ||= part.isDirect;
  if (PROOFS.indexOf(part.proof) > PROOFS.indexOf(before.proof)) before.proof = part.proof;
}

/** How many operations have which proof; or how often they run, if each has a `count`. */
export function proofCounts(
  operations: Iterable<{ readonly proof: TypeProof; readonly count?: number }>,
): Record<TypeProof, number> {
  const counts = { proven: 0, guessed: 0, dynamic: 0 };
  for (const { proof, count = 1 } of operations) counts[proof] += count;
  return counts;
}
