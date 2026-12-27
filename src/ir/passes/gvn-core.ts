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
//   1. BLOCK level — the dominator tree from `dominance.ts` (#4418). On the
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
// renamed to the earlier result id, except those of what stays at its use (see
// Admission). The duplicate instruction itself is left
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
// An instruction is a candidate iff ALL of (`#isNumberable`):
//   - it produces a result (`result !== null`),
//   - its fixed part says that it does nothing but answer a value (`isNoValue`):
//     it writes no memory, touches no slot, is no control and creates no object (merging
//     two allocations would merge two identities; so would merging two `alloc`
//     sites). A NEW instruction kind is a full barrier there until classified,
//     so it is inert here by default,
//   - it cannot throw, or its duplicate may go at once (#9857, see above),
//   - it has no nested buffers, or is an `if` with a value (`#ask`)
//     that no later pass takes apart (`branches-taken-apart.ts`),
//   - it reads no memory, or only memory of known kinds.
//
// What is not worth a local (`staysAtItsUse`) keeps its uses. The keys of what is
// computed from it name the first equal one instead (`#sameAs`). A comparison is
// not worth a local to a branch, but `repeat-comparisons.ts` gives each branch its own again.
//
// The key is the number of the fixed part, which stands for the WHOLE
// instruction minus `result`/`site`/`alloc` (`fixed-parts.ts`), and the
// operands. Over-keying (an irrelevant field splitting a class) costs a missed
// merge; under-keying (a missed immediate) would be a miscompile — so
// everything else is kept, `resultType` included.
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

import { dominanceOfGraph, edgesInto } from "../analysis/dominance.js";
import { mayAnswerRead, readAnsweredBy } from "../analysis/stored-reads.js";
import { irValueTypes } from "../analysis/value-types.js";
import { suspendsFunction } from "../core/node-questions.js";
import { directUses, type IrFunction, type IrInstr } from "../nodes.js";
import { dropInstruction, renameOperands, replaceInstruction } from "../packed/edits.js";
import { NO_LABEL, Part } from "../packed/fixed-parts.js";
import { onPacked } from "../packed/reading.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { conditionBuffer } from "../packed/places.js";
import { objectOf } from "../packed/unpack-function.js";
import { ValueNumbers } from "../packed/value-numbers.js";
import { branchesTakenApart } from "./branches-taken-apart.js";
import { MemoryVersions } from "./memory-versions.js";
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

/** Run GVN over one function. Returns the SAME reference when nothing changed. */
export const gvnCore = (fn: IrFunction, options: GvnOptions, counters: GvnCounters): IrFunction =>
  onPacked(fn, (packed) => reuseValues(packed, options, counters));

/** Whether a value of `packed` took the place of another one. */
export function reuseValues(packed: PackedFunction, { poison }: GvnOptions, counters: GvnCounters): boolean {
  if (packed.blockCount === 0) return false;
  const changed = new ValueReuse(packed, poison ?? false, counters).run();
  counters.functions++;
  return changed;
}

/** Stands in a key where a nested buffer ends. No value and no place has this number. */
const END_OF_BUFFER = -1;

class ValueReuse {
  readonly #rename = new Map<number, number>();
  /** (#10214) A value that stays at its use, and the earlier one that it equals. What is made of the two is equal too. */
  readonly #sameAs = new Map<number, number>();
  /** The newest entries belong to the innermost scope. */
  readonly #numbers = new ValueNumbers();
  readonly #memory: MemoryVersions;
  readonly #reusesReads: boolean;
  readonly #isTakenApart: (branch: number) => boolean;
  #types: ReturnType<typeof irValueTypes> | undefined;
  #changed = false;

  constructor(
    private readonly packed: PackedFunction,
    private readonly poison: boolean,
    private readonly counters: GvnCounters,
  ) {
    this.#memory = new MemoryVersions(packed.parts);
    this.#reusesReads = !suspendsFunction(packed.fn);
    this.#isTakenApart = branchesTakenApart(packed);
  }

  /** Walks the dominator tree with one scope per block. */
  run(): boolean {
    const { packed } = this;
    const successors = packed.successors();
    const predecessors = edgesInto(successors);
    const { children } = dominanceOfGraph(successors.map((targets) => [...new Set(targets)]));
    const walk = (place: number): void => {
      const scope = this.#numbers.size;
      if (predecessors[place]! > 1) this.#memory.overwriteAll();
      packed.blockFirst[place] = this.#buffer(packed.blockFirst[place]!);
      const memory = this.#memory.mark;
      for (const child of children[place]!) {
        this.#memory.goBack(memory);
        walk(child);
      }
      this.#numbers.leave(scope);
    };
    walk(0);
    for (let block = 0; block < packed.blockCount; block++)
      this.#renameUses(packed.blockUses[block]!, packed.blockUseCount[block]!);
    return this.#changed;
  }

  #renameUses(start: number, count: number): void {
    if (renameOperands(this.packed, start, count, this.#rename)) this.#changed = true;
  }

  #scope(first: number): number {
    const scope = this.#numbers.size;
    const start = this.#buffer(first);
    this.#numbers.leave(scope);
    return start;
  }

  /** Answers the first instruction that is left. */
  #buffer(first: number): number {
    const { packed } = this;
    let start = first;
    for (let instr = first, last = NONE; instr !== NONE; instr = packed.next[instr]!) {
      this.#renameUses(packed.uses[instr]!, packed.useCount[instr]!);
      const flags = packed.flagsOf(instr);
      if (flags & Part.holdsBuffers) {
        // One fresh scope for each buffer: see the header for why one rule covers if-arms, loop bodies and try alike.
        if (flags & Part.isLoop) packed.forEachInside(instr, (nested) => this.#recordWrites(nested));
        if (flags & Part.startsWithCondition) this.#loop(instr);
        else packed.mapBuffers(instr, (nested) => this.#scope(nested));
        // It names results of its buffers too, and a duplicate among them may be gone.
        this.#renameUses(packed.uses[instr]!, packed.useCount[instr]!);
        if (!(flags & Part.isIf) || this.#isTakenApart(instr)) {
          last = instr;
          continue;
        }
      } else {
        this.#recordWrites(instr);
        if (flags & Part.mayAnswerRead) this.#recordAnswer(instr);
      }
      if (!this.#isNumberable(instr) || !this.#reuse(instr) || !this.#mayThrow(instr)) last = instr;
      else {
        // The first one did not throw, so this one would not either. `deadCode` cannot know that, and would keep it.
        if (last === NONE) start = packed.next[instr]!;
        else packed.next[last] = packed.next[instr]!;
        dropInstruction(packed, instr, undefined);
        this.#changed = true;
      }
    }
    return start;
  }

  #mayThrow(instr: number): boolean {
    const { packed } = this;
    return packed.someInside(instr, (inside) => (packed.flagsOf(inside) & Part.mayThrow) !== 0);
  }

  /** What the condition computes serves the rest of each pass, and what follows the loop. */
  #loop(loop: number): void {
    const { packed } = this;
    const start = packed.buffers[loop]!;
    const condition = conditionBuffer(packed, loop);
    const { firsts } = packed;
    if (condition !== start) firsts[start] = this.#scope(firsts[start]!);
    firsts[condition] = this.#buffer(firsts[condition]!);
    const left = this.#memory.mark;
    const end = start + packed.bufferCount[loop]!;
    for (let buffer = condition + 1; buffer < end; buffer++) firsts[buffer] = this.#scope(firsts[buffer]!);
    if (!this.#hasBreak(loop)) this.#memory.goBack(left);
  }

  /** Whether `loop` ends at a `break` too. */
  #hasBreak(loop: number): boolean {
    const { packed } = this;
    const labels = packed.parts.label.at;
    const label = labels[packed.part[loop]!]!;
    if (label === NO_LABEL) return false;
    return packed.someInside(
      loop,
      (instr) => (packed.flagsOf(instr) & Part.isBreak) !== 0 && labels[packed.part[instr]!] === label,
    );
  }

  #recordWrites(instr: number): void {
    const { part, parts } = this.packed;
    const number = part[instr]!;
    if (this.packed.flagsOf(instr) & Part.writesAnyMemory) this.#memory.overwriteAll();
    const start = parts.writes.at[number]!;
    const end = start + parts.writeCount.at[number]!;
    for (let index = start; index < end; index++) this.#memory.overwrite(parts.kinds.at[index]!);
  }

  /** The next read of the location that `instr` writes answers what it stores. */
  #recordAnswer(instr: number): void {
    if (!this.#reusesReads) return;
    const { packed } = this;
    const write = objectOf(packed, instr);
    if (!mayAnswerRead(write)) return;
    // No clean-up pass gives a value another type, so those of the function as it was read still hold.
    const stored = readAnsweredBy(write, (value) => (this.#types ??= irValueTypes(packed.fn)).get(value));
    if (!stored) return;
    const { key } = this.#numbers;
    const part = packed.parts.numberOf(stored.read);
    key.length = 0;
    key.push(part);
    for (const use of directUses(stored.read)) key.push(use);
    this.#memory.addStates(part, key);
    this.#numbers.add(stored.value);
  }

  /** Whether an instruction with a result does nothing but answer it, and reads memory of known kinds. */
  #isNumberable(instr: number): boolean {
    const { packed } = this;
    if (packed.result[instr] === NONE || packed.alloc[instr] !== NONE) return false;
    // One that may throw goes at once where it is a duplicate, and then nothing else may name it.
    const holdsSite = (inside: number): boolean => packed.alloc[inside] !== NONE;
    if (this.#mayThrow(instr) && (!this.#reusesReads || packed.someInside(instr, holdsSite))) return false;
    return !packed.someInside(instr, (inside) => {
      const readsForNow = !this.#reusesReads && packed.parts.readCount.at[packed.part[inside]!]! > 0;
      return readsForNow || (packed.flagsOf(inside) & (Part.isNoValue | Part.readsAnyMemory)) !== 0;
    });
  }

  /** Answers whether an earlier value took the place of its result. */
  #reuse(instr: number): boolean {
    const { packed } = this;
    const result = packed.result[instr]!;
    this.#ask(instr);
    const canonical = this.#numbers.find();
    if (canonical === undefined) this.#numbers.add(result);
    else if (packed.flagsOf(instr) & Part.staysAtItsUse) this.#sameAs.set(result, canonical);
    else if (canonical !== result && this.poison) this.#poison(instr);
    else if (canonical !== result) {
      // The duplicate stays in place; its uses are renamed away and the dead code pass sweeps it. That is no change of
      // its own: a duplicate that stays would otherwise ask for another round every time.
      this.counters.merged++;
      this.#rename.set(result, canonical);
      return true;
    }
    return false;
  }

  /** Not every value has a stand-in. Then nothing changes: poison must make the mechanism visible, not half apply it. */
  #poison(instr: number): void {
    const poisoned = poisonInstr(this.packed.sources[instr]!);
    if (!poisoned) return;
    this.counters.poisoned++;
    replaceInstruction(this.packed, instr, poisoned);
    this.#changed = true;
  }

  /** Makes the key of a value or of a read in the present state of memory. */
  #ask(instr: number): void {
    const { packed } = this;
    this.#numbers.key.length = 0;
    // What the arms of an `if` compute has other ids in each copy, so it goes by its place.
    const places = new Map<number, number>();
    if (packed.bufferCount[instr])
      packed.forEachInside(instr, (inside) => {
        const value = packed.result[inside]!;
        if (value !== NONE && inside !== instr) places.set(value, END_OF_BUFFER - 1 - places.size);
      });
    this.#addToKey(instr, places);
  }

  #addToKey(instr: number, places: ReadonlyMap<number, number>): void {
    const { packed } = this;
    const { key } = this.#numbers;
    const part = packed.part[instr]!;
    key.push(part);
    packed.forEachOperand(instr, (value) => key.push(places.get(value) ?? this.#sameAs.get(value) ?? value));
    this.#memory.addStates(part, key);
    if (!packed.bufferCount[instr]) return;
    packed.forEachBuffer(instr, (first) => {
      for (let nested = first; nested !== NONE; nested = packed.next[nested]!) this.#addToKey(nested, places);
      key.push(END_OF_BUFFER);
    });
  }
}
