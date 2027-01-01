// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9513) What the compiler knew of the types that each operation of the source works on, read off the final IR.

import { fillsCache } from "../core/node-questions.js";
import { forEachNestedBuffer, type IrFunction, type IrInstr, type IrSiteId, type IrValueId } from "../core/nodes.js";
import { failingCode } from "../passes/failing-code.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { type TypeWork, typeWorkOf } from "./type-work.js";

/**
 * `proven`: no question about a type is left. `guessed`: a check at run time leads to code for one type, beside the
 * general code or without it. `dynamic`: the general code finds out what the value is each time.
 */
export type TypeProof = "proven" | "guessed" | "dynamic";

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

/** What one buffer does for one operation, a condition named by its value. */
interface Part {
  readonly site: IrSiteId;
  asks: boolean;
  /** Whether general code runs whatever a check says. */
  isGeneral: boolean;
  isDirect: boolean;
  /** The conditions under which only general code runs, and those under which only code for one type does. */
  readonly general: Set<IrValueId>;
  readonly direct: Set<IrValueId>;
}
type PartByPlace = Map<string, Part>;

/** What code does for each operation: as a rule, and in the arms of a condition that throw or fill a cache. */
interface Code {
  readonly usual: PartByPlace;
  readonly rare: PartByPlace;
}
const noCode = (): Code => ({ usual: new Map(), rare: new Map() });

/**
 * An optimization can split `if (c) fast else general` into two with the same condition, so the two sides are matched
 * by it. Of several copies and parts of an operation, the worst counts.
 */
function proofOf({ isGeneral, general, direct, asks }: Part): TypeProof {
  if (isGeneral || [...general].some((condition) => !direct.has(condition))) return "dynamic";
  return general.size > 0 || asks ? "guessed" : "proven";
}

/**
 * `isOperation` says which places of the source count, `own` has the program's own functions. An operation that an
 * optimization removed is not in the answer.
 *
 * An arm that throws, or that makes what a global keeps from then on, is no slower way of an operation: it counts only for
 * one that no other code does.
 */
export function provenOperations(
  functions: readonly IrFunction[],
  isOperation: (file: string, key: string) => boolean,
  own: ReadonlySet<IrUnitId>,
): ProvenOperation[] {
  const all = noCode();
  for (const fn of functions) {
    // The conditions of one function mean nothing in another.
    const { usual, rare } = codeOf(fn, isOperation, own);
    settleAll(all.usual, usual);
    settleAll(all.rare, rare);
  }
  for (const [place, part] of all.rare) {
    const usual = partAt(all.usual, place, part.site);
    if (!usual.isDirect) settleInto(usual, part);
  }
  return [...all.usual.values()].map((part) => ({
    file: part.site.file!,
    line: part.site.line!,
    column: part.site.column! + 1,
    end: part.site.end!,
    proof: proofOf(part),
  }));
}

function codeOf(fn: IrFunction, isOperation: (file: string, key: string) => boolean, own: ReadonlySet<IrUnitId>): Code {
  const callsOwn = (instr: IrInstr): boolean =>
    instr.kind === "call" && instr.target.binding.kind === "unit" && own.has(instr.target.binding.unitId);
  const failing = failingCode(fn);
  const code = noCode();

  const visit = (instrs: readonly IrInstr[], parts: PartByPlace, isRare: boolean): PartByPlace => {
    for (const instr of instrs) {
      const { site } = instr;
      if (site?.end !== undefined && site.file !== undefined) {
        const key = operationKey(site);
        if (isOperation(site.file, key))
          addWork(partAt(parts, `${site.file}:${key}`, site), typeWorkOf(instr, callsOwn));
      }
      if (instr.kind === "if" || instr.kind === "if.stmt") {
        const arm = (body: readonly IrInstr[]): PartByPlace => {
          const getsRare = !isRare && (fillsCache(instr) || failing.has(body[0]!));
          if (!getsRare) return visit(body, new Map(), isRare);
          visit(body, code.rare, true);
          return new Map();
        };
        addArms(instr.cond, [arm(instr.then), arm(instr.else)], parts);
      } else forEachNestedBuffer(instr, (body) => void visit(body, parts, isRare));
    }
    return parts;
  };
  for (const { instrs } of fn.blocks) visit(instrs, code.usual, false);
  return code;
}

function partAt(parts: PartByPlace, place: string, site: IrSiteId): Part {
  let part = parts.get(place);
  if (!part) {
    part = { site, asks: false, isGeneral: false, isDirect: false, general: new Set(), direct: new Set() };
    parts.set(place, part);
  }
  return part;
}

function addWork(part: Part, work: TypeWork): void {
  part.isGeneral ||= work === "general";
  part.isDirect ||= work === "direct";
  part.asks ||= work === "question";
}

/** `part` as something finished: no code outside of it completes a guess in it. */
function settleInto(whole: Part, part: Part): void {
  const proof = proofOf(part);
  whole.isGeneral ||= proof === "dynamic";
  whole.asks ||= proof === "guessed";
  whole.isDirect ||= part.isDirect;
}

function settleAll(whole: PartByPlace, parts: PartByPlace): void {
  for (const [place, part] of parts) settleInto(partAt(whole, place, part.site), part);
}

function addArms(condition: IrValueId, arms: readonly [PartByPlace, PartByPlace], parts: PartByPlace): void {
  for (const [arm, other] of [arms, [arms[1], arms[0]] as const]) {
    for (const [place, part] of arm) {
      const whole = partAt(parts, place, part.site);
      const beside = other.get(place);
      if (proofOf(part) !== "dynamic") {
        settleInto(whole, part);
        if (part.isDirect) whole.direct.add(condition);
      } else if (beside && proofOf(beside) === "dynamic") whole.isGeneral = true;
      else whole.general.add(condition);
    }
  }
}

/** How many operations have which proof; or how often they run, if each has a `count`. */
export function proofCounts(
  operations: Iterable<{ readonly proof: TypeProof; readonly count?: number }>,
): Record<TypeProof, number> {
  const counts = { proven: 0, guessed: 0, dynamic: 0 };
  for (const { proof, count = 1 } of operations) counts[proof] += count;
  return counts;
}
