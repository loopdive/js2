// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4424 — structure-tree GVN: scoped value numbering over the ADR-0018 IR.
//
// ## The shape, and why it is safe
//
// Classical dominator-tree GVN walks the dominator tree with a stack of
// scoped hash tables. This IR has TWO nesting dimensions and the same walk
// covers both:
//
//   1. BLOCK level — the dominator tree from `dominanceOf` (#4418). On the
//      graphs today's producer emits this is just the CFG tree (join-free,
//      ADR-0018), but walking the dominator tree keeps the pass correct if a
//      future producer emits joins: an entry recorded in block A serves a
//      lookup in block B only when A dominates B.
//   2. BUFFER level — nested if/loop/try instruction buffers get one fresh
//      scope each. That single rule encodes every structural safety condition
//      at once: an if-arm entry cannot serve the sibling arm or the code after
//      the join (the arm may not have executed); a loop-body entry dies at the
//      body's end (it rebinds per iteration — within one iteration the def
//      re-executes before any use it serves); a try-body entry cannot leak
//      past the try (partial execution on throw). The one exception is a
//      condition at the start of each pass of a loop (#9139): it runs before
//      the rest of the pass and last of all, so its entries serve both.
//      Entries from ENCLOSING scopes remain visible inside, which is sound:
//      an SSA value defined outside a loop is computed once, before it.
//
// ## Fail-safe by construction — the pass renames, and deletes only what may throw
//
// When `(kind, operands, immediates)` matches a table entry, later USES are
// renamed to the earlier result id. The duplicate instruction itself is left
// in place; it becomes dead and the existing `deadCode` pass sweeps it on the
// same hygiene iteration. Three properties fall out:
//
//   - A use the renamer cannot rewrite keeps the duplicate live and the
//     program correct — a missed merge, never a miscompile.
//   - No value-creating instruction is ever deleted HERE, so the #1586
//     alloc-registry preserve/alias/retire rules are not engaged (and
//     alloc-carrying instrs are excluded from merging anyway — reusing an
//     allocation would change object identity).
//   - What may throw is the exception (#9857): the first one has run without
//     throwing, but `deadCode` would keep the duplicate, so it goes here. All
//     its uses stand behind it and are renamed; the results of an arm and the
//     condition of a loop once their buffer is done. It is not numbered in the
//     frame of a function that suspends, nor where it holds an `alloc` site.
//   - `rename` is chain-free: a value becomes a merge SOURCE only if its key
//     was already present, and it becomes a merge TARGET only if it was the
//     first of its key or was stored by a write whose own operands are
//     already renamed — so single-step lookup is exact.
//
// ## Admission
//
// An instruction is a candidate iff ALL of (`numberable`):
//   - it produces a result (`result !== null`),
//   - `effectsOf` says that it does nothing but answer a value: it writes no
//     memory, touches no slot, is no control and creates no object (merging
//     two allocations would merge two identities; so would merging two `alloc`
//     sites). A NEW instruction kind is a full barrier there until classified,
//     so it is inert here by default,
//   - it cannot throw, or its duplicate may go at once (#9857, see above),
//   - it has no nested buffers, or is an `if` with a value (`keyOfChoice`)
//     that no later pass takes apart (`branches-taken-apart.ts`),
//   - it reads no memory, or only memory of known kinds,
//   - it is worth a local (`staysAtItsUse`). A comparison is not worth one to a
//     branch, but `repeat-comparisons.ts` gives each branch its own again.
//
// The key serializes the WHOLE instruction minus `result`/`site`/`alloc`
// (a replacer drops those and stringifies bigints). Over-keying (an
// irrelevant field splitting a class) costs a missed merge; under-keying (a
// missed immediate) would be a miscompile — so everything else is kept,
// `resultType` included.
//
// ## Reads of memory (#9051)
//
// The key of a read also names the state of the memory it reads
// (`MemoryVersions`), so a read serves a later one only if nothing on the way
// wrote that kind of memory. The walk visits instructions as they stand, and a
// write counts from there on wherever it is, in an arm too. Two places are reached other
// than from what stands in front of them, and forget what may have been
// written: the header of a loop (what the loop writes) and a block with more
// than one predecessor (everything). A loop that only ends at its condition
// leaves memory as that left it. A write also says what the next read of
// its location answers (`readAnsweredBy`). A function that suspends reuses
// no reads: its values would have to live in its frame.
//
// ## Gating
//
// `JS2WASM_IR_GVN`: `1`/`true` on, `0` off, `poison` the liveness control
// (see below). The default is on for the Prepared path and off for the
// ordinary pipeline (`gvn.ts`).
//
// Poison mode replaces each detected duplicate whose result is a plain
// numeric with `const 424242` (i32) / `424242.0` (f64) instead of recording
// the rename — uses then read garbage, so the acorn self-parse checksum MUST
// move off 422 if merges fire on the executed path. A confident null from a
// mechanism that never fired closes a door that was never opened (#4157,
// twice in one session).

import { bufferHasBrLabel } from "../core/labels.js";
import { hasNestedBuffers, isLoop, suspendsFunction } from "../core/node-questions.js";
import type { IrBlock, IrFunction, IrInstr, IrValueId } from "../nodes.js";
import { asValueId, forEachInstrDeep, mapNestedBuffers } from "../nodes.js";
import { dominanceOf, rawPredecessorCounts } from "../analysis/dominance.js";
import { touchesMemory } from "../analysis/memory-kinds.js";
import { asksKind } from "../analysis/runtime-operations.js";
import type { IrLoop } from "../analysis/slot-ssa.js";
import { irValueTypes } from "../analysis/value-types.js";
import { effectsOf, writesMemory, type IrEffects } from "../effects.js";
import { branchesTakenApart } from "./branches-taken-apart.js";
import { renameDirectOperands, renameInstrOperands, renameTerminatorOperands } from "./inline-small.js";
import { MemoryVersions } from "./memory-versions.js";
import { readAnsweredBy } from "./stored-reads.js";
export type { IrGvnMode } from "./contracts/gvn.js";

export interface GvnCounters {
  functions: number;
  merged: number;
  poisoned: number;
}

/** Fresh transaction-owned diagnostic data; never runtime or serialized authority. */
export function createGvnCounters(): GvnCounters {
  return Object.seal(Object.assign(Object.create(null) as GvnCounters, { functions: 0, merged: 0, poisoned: 0 }));
}

export interface GvnOptions {
  readonly poison?: boolean;
}

/** Key an instruction for value numbering, or `null` when not keyable. */
function keyOf(instr: IrInstr): string | null {
  try {
    return JSON.stringify(instr, (k, v: unknown) => {
      if (k === "result" || k === "site" || k === "alloc") return undefined;
      if (typeof v === "bigint") return `bigint:${v.toString()}`;
      // JSON writes -0 as 0, and NaN and the infinities as null.
      if (Object.is(v, -0)) return "-0";
      if (typeof v === "number" && !Number.isFinite(v)) return String(v);
      return v;
    });
  } catch {
    return null; // cyclic or otherwise unserializable — decline
  }
}

/**
 * A question about the kind of a value, and a conversion that emits nothing: a local for the answer costs as much, and
 * the passes behind the lowering look for them in front of the branch that asks (`number-regions.ts`,
 * `method-region.ts`, `bound-groups.ts`, `cold-branches.ts`).
 */
const staysAtItsUse = (instr: IrInstr): boolean => instr.kind === "coerce.to_externref" || asksKind(instr);

/** Whether an instruction with a result does nothing but answer it, and is worth a local. */
function numberable(instr: IrInstr, fx: IrEffects): boolean {
  if (staysAtItsUse(instr)) return false;
  const touchesSlots = fx.allSlots || fx.readSlots.size > 0 || fx.writeSlots.size > 0;
  return instr.alloc === undefined && !fx.creates && !fx.control && !touchesSlots && !writesMemory(fx);
}

/** The key of an `if` with a value. What its arms compute has other ids in each copy, so it goes by its place. */
function keyOfChoice(choice: IrInstr): string | null {
  const places = new Map<IrValueId, IrValueId>();
  forEachInstrDeep(choice, ({ result }) => {
    if (result !== null && result !== choice.result) places.set(result, asValueId(-1 - places.size));
  });
  return keyOf(renameInstrOperands(choice, places));
}

const startsWithCondition = (instr: IrInstr): instr is IrLoop =>
  instr.kind === "for.loop" || (instr.kind === "while.loop" && !instr.postCond);

/** Whether `loop` ends at a `break` too. */
const hasBreak = ({ loopLabel, body }: IrLoop): boolean =>
  loopLabel !== undefined && bufferHasBrLabel(body, loopLabel, "break");

/** The poison stand-in for a numeric duplicate, or null when not poisonable. */
function poisonInstr(instr: IrInstr): IrInstr | null {
  const rt = instr.resultType;
  if (instr.result === null || rt === null || rt === undefined) return null;
  if (typeof rt !== "object" || (rt as { kind?: string }).kind !== "val") return null;
  const val = (rt as { val?: { kind?: string } }).val;
  if (val?.kind === "i32") {
    return { kind: "const", result: instr.result, resultType: rt, value: { kind: "i32", value: 424242 } };
  }
  if (val?.kind === "f64") {
    return { kind: "const", result: instr.result, resultType: rt, value: { kind: "f64", value: 424242 } };
  }
  return null;
}

/**
 * Run GVN over one function. Returns the SAME reference when nothing changed
 * (the hygiene-pipeline convention), a rebuilt function otherwise.
 */
export function gvnCore(fn: IrFunction, opts: GvnOptions, counters: GvnCounters): IrFunction {
  if (fn.blocks.length === 0) return fn;
  let dominance;
  try {
    dominance = dominanceOf(fn);
  } catch {
    return fn; // malformed block ids — the verifier owns reporting that
  }

  const fxCache = new Map<IrInstr, IrEffects>();
  const rename = new Map<IrValueId, IrValueId>();
  // Scope chain of value-number tables. Entries: key → canonical result id.
  const scopes: Array<Map<string, IrValueId>> = [];
  let changed = false;
  const memory = new MemoryVersions();
  const reusesReads = !suspendsFunction(fn);
  let types: ReturnType<typeof irValueTypes> | undefined;
  const isTakenApart = branchesTakenApart(fn);

  /** The key of a value or of a read in the present state of memory; `null` for one that is never reused. */
  const numberOf = (instr: IrInstr): string | null => {
    const { reads } = effectsOf(instr, fxCache);
    const key = instr.kind === "if" ? keyOfChoice(instr) : keyOf(instr);
    if (!touchesMemory(reads)) return key;
    if (!reusesReads || reads === "any") return null;
    return key === null ? null : `${key}@${memory.stateOf(reads)}`;
  };

  const recordWrite = (instr: IrInstr): void => {
    memory.overwrite(effectsOf(instr, fxCache).writes);
    const stored = reusesReads ? readAnsweredBy(instr, (value) => (types ??= irValueTypes(fn)).get(value)) : undefined;
    const key = stored && numberOf(stored.read);
    if (key) scopes.at(-1)!.set(key, stored.value);
  };

  const lookup = (key: string): IrValueId | undefined => {
    for (let i = scopes.length - 1; i >= 0; i--) {
      const hit = scopes[i].get(key);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };

  const processScope = (buffer: readonly IrInstr[]): readonly IrInstr[] => {
    scopes.push(new Map());
    const processed = processBuffer(buffer);
    scopes.pop();
    return processed;
  };

  /** What the condition computes serves the rest of each pass, and what follows the loop. */
  const processLoop = (loop: IrLoop): IrInstr => {
    const computed = new Map<string, IrValueId>();
    scopes.push(computed);
    let leave!: () => void;
    const mapped = mapNestedBuffers(loop, (buffer) => {
      if (buffer !== loop.cond) return processScope(buffer);
      const cond = processBuffer(buffer);
      leave = memory.mark();
      return cond;
    });
    scopes.pop();
    for (const [key, value] of computed) scopes.at(-1)!.set(key, value);
    if (!hasBreak(loop)) leave();
    return mapped;
  };

  /** Whether a duplicate may go here: nothing else could name it, and there is no `alloc` site to retire. */
  const mayRemove = (instr: IrInstr): boolean => {
    let holdsSite = false;
    forEachInstrDeep(instr, ({ alloc }) => (holdsSite ||= alloc !== undefined));
    return reusesReads && !holdsSite;
  };

  const processBuffer = (instrs: readonly IrInstr[]): readonly IrInstr[] => {
    const out: IrInstr[] = [];
    let bufferChanged = false;
    for (const original of instrs) {
      // Nested buffers are renamed below with their own value-number scopes.
      let instr = renameDirectOperands(original, rename);
      if (instr !== original) bufferChanged = true;

      if (hasNestedBuffers(instr)) {
        // Recurse into each buffer under a fresh scope (see the header for why
        // one rule covers if-arms, loop bodies and try alike).
        if (isLoop(instr)) memory.overwrite(effectsOf(instr, fxCache).writes);
        const mapped = startsWithCondition(instr) ? processLoop(instr) : mapNestedBuffers(instr, processScope);
        if (mapped !== instr) {
          // It names results of its buffers too, and a duplicate among them may be gone.
          instr = renameDirectOperands(mapped, rename);
          bufferChanged = true;
        }
        if (instr.kind !== "if" || isTakenApart(instr)) {
          out.push(instr);
          continue;
        }
      } else {
        recordWrite(instr);
      }

      const effects = effectsOf(instr, fxCache);
      if (instr.result !== null && numberable(instr, effects) && (!effects.throws || mayRemove(instr))) {
        const key = numberOf(instr);
        if (key !== null) {
          const canonical = lookup(key);
          if (canonical !== undefined && canonical !== instr.result) {
            if (opts.poison) {
              const poisoned = poisonInstr(instr);
              if (poisoned !== null) {
                counters.poisoned++;
                out.push(poisoned);
                bufferChanged = true;
                continue;
              }
              // Not poisonable — leave untouched (poison mode must only make
              // the mechanism VISIBLE, never silently half-apply the merge).
              out.push(instr);
              continue;
            }
            counters.merged++;
            rename.set(instr.result, canonical);
            // The first one did not throw, so this one would not either. `deadCode` cannot know that, and would keep it.
            if (effects.throws) {
              bufferChanged = true;
              continue;
            }
            // The duplicate stays in place; its uses are renamed away and
            // deadCode sweeps it. Do NOT record it as canonical for its key.
            // It is no change of its own: a duplicate that deadCode keeps
            // would otherwise ask for another round every time.
            out.push(instr);
            continue;
          }
          if (canonical === undefined) scopes[scopes.length - 1].set(key, instr.result);
        }
      }
      out.push(instr);
    }
    if (bufferChanged) changed = true;
    return bufferChanged ? out : instrs;
  };

  // Dominator-tree DFS with one scope per block. Iterative, mirroring the
  // tree walk in analysis/dominance.ts.
  const newInstrsByBlock: Array<readonly IrInstr[] | null> = new Array(fn.blocks.length).fill(null);
  const predecessors = rawPredecessorCounts(fn);
  const walk = (blockId: number): void => {
    scopes.push(new Map());
    if (predecessors[blockId]! > 1) memory.overwrite("any");
    newInstrsByBlock[blockId] = processBuffer(fn.blocks[blockId].instrs);
    const goOnFromHere = memory.mark();
    for (const child of dominance.children[blockId]) {
      goOnFromHere();
      walk(child);
    }
    scopes.pop();
  };
  walk(0);
  counters.functions++;

  if (!changed && rename.size === 0) return fn;

  const blocks: IrBlock[] = fn.blocks.map((b, i) => {
    const instrs = newInstrsByBlock[i] ?? b.instrs;
    const terminator = renameTerminatorOperands(b.terminator, rename);
    if (instrs === b.instrs && terminator === b.terminator) return b;
    return { ...b, instrs: instrs as IrInstr[], terminator };
  });
  if (blocks.every((b, i) => b === fn.blocks[i])) return fn;
  return { ...fn, blocks };
}
