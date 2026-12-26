// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Constant folding for the middle-end IR — part of Phase 3a (#1167a).
//
// Three classes of rewrites:
//
//   1. `binary(const, const)` / `unary(const)` → `const <computed>`.
//      The instruction keeps its result IrValueId; only the `kind` +
//      operands are replaced with `{ kind: "const", value: <computed> }`.
//      Downstream uses of the result ID keep working with no rename.
//
//   2. `br_if(const cond, A, B)` → `br(A)` or `br(B)`.
//      A constant condition collapses the branch to an unconditional `br`.
//      The dead side becomes unreachable — `deadCode` removes it next.
//
//   3. `if(const cond, A, B)` → the instructions of `A` or of `B`, where the
//      caller asks for it (#8891). The value of the arm takes the place of
//      the result. In the arms of an `if` its condition is as good as a
//      constant (#9139).
//
// The pass walks block.instrs linearly, building up a value-id → IrConst
// map as it goes. Use-def information is NOT persistent — we rebuild the
// const-def map every call (see `lower.ts:293-326` `collectIrUses` /
// `collectTerminatorUses` for the same pattern).
//
// What an operator answers is in `analysis/operator-results.ts`. What a call or
// a global answers needs the whole program: `fold-program-constants.ts` passes
// it in.
//
// `raw.wasm` is opaque — CF never rewrites it and never reads through it.

import {
  forEachInstrDeep,
  directUses,
  type IrBlock,
  type IrConst,
  type IrFunction,
  type IrInstr,
  type IrInstrIf,
  type IrInstrIfStmt,
  type IrInstrStringConcat,
  type IrInstrStringConst,
  type IrTerminator,
  type IrValueId,
  flatMapArray,
  mapArray,
  mapNestedBuffers,
} from "../nodes.js";
import { useCountsOf } from "../analysis/function-uses.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { foldNumberFunction, foldOperator, truthOf } from "../analysis/operator-results.js";
import { isBranch } from "../core/node-questions.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { renameInstrOperands, renameTerminatorOperands } from "./inline-small.js";

/** What becomes of an `if` whose condition is constant. */
export type DecidedBranches = "keep" | "take-arm";

/** What an instruction answers that only the whole program can tell. */
export type ProgramAnswers = (
  instr: IrInstr,
  constantOf: (value: IrValueId) => IrConst | undefined,
) => IrConst | undefined;

/**
 * Folds instructions of constants and branches on them. Returns the same reference when no changes are made.
 *
 * The ordinary pipeline keeps a decided `if`: its emitter gives a string that an `if` answers the type of the call's
 * parameter, and one without the `if` its own, which `stack-balance.ts` then has to repair.
 */
export function constantFold(
  fn: IrFunction,
  registry?: AllocSiteRegistry,
  decidedBranches: DecidedBranches = "keep",
  answers?: ProgramAnswers,
): IrFunction {
  const constDefs = new Map<IrValueId, IrConst>();
  const stringDefs = new Map<IrValueId, IrInstrStringConst>();
  // The values recorded and not yet left behind, in walk order: a buffer drops its own when the walk leaves it.
  const recorded: IrValueId[] = [];
  const record = (instr: IrInstr): void => {
    if (instr.result === null || constDefs.has(instr.result) || stringDefs.has(instr.result)) return;
    if (instr.kind === "const") constDefs.set(instr.result, instr.value);
    // The text of a message is not the function's own, see `functionStage`.
    else if (instr.kind === "string.const" && !instr.message) stringDefs.set(instr.result, instr);
    else return;
    recorded.push(instr.result);
  };
  // Every top-level constant is seen from the start, in every block: inter-block constant references are valid in
  // Phase 2+ IR.
  for (const block of fn.blocks) for (const instr of block.instrs) record(instr);

  // The result of each `if` that is gone → the value of the arm it takes.
  const taken = new Map<IrValueId, IrValueId>();
  /** The conditions whose arms the walk is in, and which arm it is. */
  const decided = new Map<IrValueId, boolean>();

  let useCounts: ReadonlyMap<IrValueId, number> | undefined;
  /**
   * Whether nothing behind a branch reads what `arm` defines, where the branch itself reads `result`. Code that only
   * `arm` leads to may do that, as long as the other arm leaves (#9053).
   */
  const isClosed = (arm: readonly IrInstr[], result: IrValueId | undefined): boolean => {
    useCounts ??= useCountsOf(fn);
    const defined: IrValueId[] = [];
    const inside = new Map<IrValueId, number>();
    const count = (value: IrValueId): unknown => inside.set(value, (inside.get(value) ?? 0) + 1);
    if (result !== undefined) count(result);
    for (const root of arm)
      forEachInstrDeep(root, (instr) => {
        if (instr.result !== null) defined.push(instr.result);
        directUses(instr).forEach(count);
      });
    return defined.every((value) => (inside.get(value) ?? 0) >= (useCounts!.get(value) ?? 0));
  };

  // Fold one instr, recording the constant it is or becomes, and recursively folding inside its nested buffers (#1925).
  const foldInstr = (instr: IrInstr): IrInstr | readonly IrInstr[] => {
    const folded = tryFoldInstr(instr, constDefs, stringDefs, answers);
    if (folded !== instr && instr.alloc !== undefined && folded.alloc === undefined) retireAllocsIn(instr, registry);
    record(folded);
    if (decidedBranches === "keep" || !isBranch(folded)) return mapNestedBuffers(folded, foldBuffer);
    const branch = decidedBranch(folded, decided.get(folded.cond) ?? truthOf(constDefs.get(folded.cond)));
    if (!branch || !isClosed(branch.dropped, branch.droppedValue)) return foldArms(folded);
    for (const dropped of branch.dropped) retireAllocsIn(dropped, registry);
    const arm = flatMapArray(branch.arm, foldInstr);
    if (branch.value !== undefined) taken.set(folded.result!, taken.get(branch.value) ?? branch.value);
    return arm;
  };

  // Fold a buffer in order. A const defined inside is visible to the later instrs of the buffer and of its nested
  // buffers, but must NOT leak to siblings after it: a `const` inside a loop/if body does not dominate the code that
  // follows. Undoing the buffer's own records costs what it defines, where a copy of the enclosing scope per buffer
  // cost every constant of the function.
  const foldBuffer = (buffer: readonly IrInstr[]): readonly IrInstr[] => {
    const enclosing = recorded.length;
    const folded = flatMapArray(buffer, foldInstr);
    while (recorded.length > enclosing) {
      const value = recorded.pop()!;
      constDefs.delete(value);
      stringDefs.delete(value);
    }
    return folded;
  };

  const foldArms = (branch: IrInstrIf | IrInstrIfStmt): IrInstr => {
    const outside = decided.get(branch.cond);
    const folded = mapNestedBuffers(branch, (arm) => {
      decided.set(branch.cond, arm === branch.then);
      return foldBuffer(arm);
    });
    if (outside === undefined) decided.delete(branch.cond);
    else decided.set(branch.cond, outside);
    return folded;
  };

  const blocks = mapArray(fn.blocks, (block): IrBlock => {
    const instrs = flatMapArray(block.instrs, foldInstr);
    const terminator = tryFoldTerminator(block.terminator, constDefs);
    return instrs === block.instrs && terminator === block.terminator ? block : { ...block, instrs, terminator };
  });
  if (blocks === fn.blocks) return fn;
  if (taken.size === 0) return { ...fn, blocks };
  const renamed = blocks.map((block) => ({
    ...block,
    instrs: block.instrs.map((instr) => renameInstrOperands(instr, taken)),
    terminator: renameTerminatorOperands(block.terminator, taken),
  }));
  return { ...fn, blocks: renamed };
}

// ---------------------------------------------------------------------------
// Instruction folding
// ---------------------------------------------------------------------------

function tryFoldInstr(
  instr: IrInstr,
  constDefs: ReadonlyMap<IrValueId, IrConst>,
  stringDefs: ReadonlyMap<IrValueId, IrInstrStringConst>,
  answers: ProgramAnswers | undefined,
): IrInstr {
  const constantOf = (operand: IrValueId) => constDefs.get(operand);
  const value =
    instr.kind === "binary" || instr.kind === "unary"
      ? foldOperator(instr, constantOf)
      : ((instr.kind === "intrinsic" || instr.kind === "call" ? foldNumberFunction(instr, constantOf) : null) ??
        answers?.(instr, constantOf));
  if (value) return { kind: "const", value, result: instr.result, resultType: instr.resultType, site: instr.site };
  if (instr.kind === "string.concat") return tryFoldStringConcat(instr, stringDefs);
  return instr;
}

function tryFoldStringConcat(
  instr: IrInstrStringConcat,
  stringDefs: ReadonlyMap<IrValueId, IrInstrStringConst>,
): IrInstr {
  const lhs = stringDefs.get(instr.lhs);
  const rhs = stringDefs.get(instr.rhs);
  if (!lhs || !rhs) return instr;
  return {
    kind: "string.const",
    value: lhs.value + rhs.value,
    result: instr.result,
    resultType: instr.resultType,
    ...(instr.site === undefined ? {} : { site: instr.site }),
    // A concat and its value-preserving literal replacement are both string
    // allocations. Keep the stable allocation identity so registry hygiene
    // and later ownership passes observe one continuous site.
    ...(instr.alloc === undefined ? {} : { alloc: instr.alloc }),
  };
}

// ---------------------------------------------------------------------------
// Branch and terminator folding
// ---------------------------------------------------------------------------

const JUMPS: ReadonlySet<IrInstr["kind"]> = new Set(["br.label", "early.return", "throw"]);

/** The arm that `branch` always takes, with its value, unless it jumps away from what follows the branch. */
function decidedBranch(branch: IrInstrIf | IrInstrIfStmt, truthy: boolean | undefined) {
  if (truthy === undefined) return undefined;
  const [arm, dropped] = truthy ? [branch.then, branch.else] : [branch.else, branch.then];
  if (arm.length > 0 && JUMPS.has(arm.at(-1)!.kind)) return undefined;
  if (branch.kind === "if.stmt") return { arm, dropped };
  const [value, droppedValue] = truthy ? [branch.thenValue, branch.elseValue] : [branch.elseValue, branch.thenValue];
  return { arm, dropped, value, droppedValue };
}

function tryFoldTerminator(t: IrTerminator, constDefs: ReadonlyMap<IrValueId, IrConst>): IrTerminator {
  if (t.kind !== "br_if") return t;
  const truthy = truthOf(constDefs.get(t.condition));
  if (truthy === undefined) return t;
  const taken = truthy ? t.ifTrue : t.ifFalse;
  return { kind: "br", branch: taken, site: t.site };
}
