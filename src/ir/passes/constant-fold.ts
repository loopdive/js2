// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Constant folding for the middle-end IR — part of Phase 3a (#1167a).
//
// Four classes of rewrites:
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
//   4. `x * 1`, `1 * x` and `x / 1` → `x`, where `x` comes from arithmetic
//      (#10748).
//
// The pass walks the instructions in order and notes which values are
// constants as it goes.
//
// What an operator answers is in `analysis/operator-results.ts`. What a call or
// a global answers needs the whole program: `fold-program-constants.ts` passes
// it in.
//
// `raw.wasm` is opaque — CF never rewrites it and never reads through it.

import { IR_ASYNC_NUMBER_TO_STRING_FN } from "../core/async-callables.js";
import { calledIntrinsic } from "../core/node-questions.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { useCountsIn } from "../analysis/function-uses.js";
import { foldNumberFunction, foldOperator, isFoldable, truthOf, type Foldable } from "../analysis/operator-results.js";
import type { IrConst, IrFunction, IrInstr, IrInstrStringConcat, IrInstrStringConst, IrValueId } from "../nodes.js";
import { BufferWriter } from "../packed/buffer-writer.js";
import { Op } from "../packed/codes.js";
import { dropInstruction, renameEverywhere, replaceInstruction } from "../packed/edits.js";
import { Part } from "../packed/fixed-parts.js";
import { onPacked } from "../packed/reading.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { objectOf } from "../packed/unpack-function.js";

const F64_ARITHMETIC: ReadonlySet<number> = new Set([Op["f64.add"], Op["f64.sub"], Op["f64.mul"], Op["f64.div"]]);

/** What becomes of an `if` whose condition is constant. */
export type DecidedBranches = "keep" | "take-arm";

/** What an instruction without buffers answers that only the whole program can tell. */
export type ProgramAnswers = (
  instr: IrInstr,
  constantOf: (value: IrValueId) => IrConst | undefined,
) => IrConst | undefined;

export interface FoldChoices {
  readonly registry?: AllocSiteRegistry;
  /**
   * The ordinary pipeline keeps a decided `if`: its emitter gives a string that an `if` answers the type of the call's
   * parameter, and one without the `if` its own, which `stack-balance.ts` then has to repair.
   */
  readonly decidedBranches?: DecidedBranches;
  readonly answers?: ProgramAnswers;
}

/** Folds instructions of constants and branches on them. Returns the same reference when no changes are made. */
export const constantFold = (
  fn: IrFunction,
  registry?: AllocSiteRegistry,
  decidedBranches?: DecidedBranches,
  answers?: ProgramAnswers,
): IrFunction => onPacked(fn, (packed) => foldConstants(packed, { registry, decidedBranches, answers }));

/** As {@link constantFold}, in place. Answers whether anything folded. */
export const foldConstants = (packed: PackedFunction, choices: FoldChoices): boolean =>
  new ConstantFolding(packed, choices).run();

class ConstantFolding {
  /** The instruction that gives a value, if that is a constant or a text. */
  readonly #definitions: Int32Array;
  /** The values recorded and not yet left behind, in walk order: a buffer drops its own when the walk leaves it. */
  readonly #recorded: number[] = [];
  /** The result of each `if` that is gone → the value of the arm it takes. */
  readonly #taken = new Map<number, number>();
  /** The conditions whose arms the walk is in, and which arm it is. */
  readonly #decided = new Map<number, boolean>();
  /** How often each value was used before anything folded. Counted at the start, as the columns change in place. */
  readonly #useCounts: Uint32Array | undefined;
  /** The results of f64 arithmetic so far: a NaN among them is a quiet one. */
  readonly #calculated = new Set<number>();
  #changed = false;

  constructor(
    private readonly packed: PackedFunction,
    private readonly choices: FoldChoices,
  ) {
    this.#definitions = new Int32Array(packed.valueRange).fill(NONE);
    if (choices.decidedBranches === "take-arm") this.#useCounts = useCountsIn(packed);
  }

  run(): boolean {
    const { packed } = this;
    // Every top-level constant is seen from the start, in every block: inter-block constant references are valid in
    // Phase 2+ IR.
    for (let block = 0; block < packed.blockCount; block++)
      for (let instr = packed.blockFirst[block]!; instr !== NONE; instr = packed.next[instr]!) this.#record(instr);
    for (let block = 0; block < packed.blockCount; block++) {
      packed.blockFirst[block] = this.#list(packed.blockFirst[block]!);
      this.#foldTerminator(block);
    }
    renameEverywhere(packed, this.#taken);
    return this.#changed;
  }

  #record(instr: number): void {
    const result = this.packed.result[instr]!;
    if (!(this.packed.flagsOf(instr) & Part.isLiteral) || this.#definitions[result] !== NONE) return;
    this.#definitions[result] = instr;
    this.#recorded.push(result);
  }

  /** What gives `value`, if that is an instruction of `kind`. */
  #definitionOf<Kind extends "const" | "string.const">(value: number, kind: Kind) {
    const definition = this.#definitions[value]!;
    const source = definition === NONE ? undefined : this.packed.sources[definition]!;
    return source?.kind === kind ? (source as Extract<IrInstr, { readonly kind: Kind }>) : undefined;
  }

  readonly #constantOf = (value: IrValueId): IrConst | undefined => this.#definitionOf(value, "const")?.value;

  /**
   * Folds a buffer in order. A const defined inside is visible to the later instructions of the buffer and of its nested
   * buffers, but must NOT leak to siblings after it: a `const` inside a loop/if body does not dominate the code that
   * follows. Undoing the buffer's own records costs what it defines, where a copy of the enclosing scope per buffer
   * cost every constant of the function.
   */
  #buffer(first: number): number {
    const enclosing = this.#recorded.length;
    const folded = this.#list(first);
    while (this.#recorded.length > enclosing) this.#definitions[this.#recorded.pop()!] = NONE;
    return folded;
  }

  #list(first: number): number {
    const { next } = this.packed;
    const out = new BufferWriter(this.packed);
    for (let instr = first; instr !== NONE; ) {
      const following = next[instr]!;
      next[instr] = NONE;
      out.append(this.#instruction(instr));
      instr = following;
    }
    return out.first;
  }

  /** Folds one instruction and what is inside of it, and answers the first of those in its place. */
  #instruction(instr: number): number {
    const { packed, choices } = this;
    const flags = packed.flagsOf(instr);
    const same = this.#unchangedOperand(instr);
    if (same !== undefined) {
      this.#taken.set(packed.result[instr]!, this.#taken.get(same) ?? same);
      dropInstruction(packed, instr, choices.registry);
      this.#changed = true;
      return NONE;
    }
    this.#tryFold(instr, flags);
    this.#record(instr);
    if (!packed.bufferCount[instr]) return instr;
    if (choices.decidedBranches !== "take-arm" || !(flags & Part.isBranch)) {
      packed.mapBuffers(instr, (first) => this.#buffer(first));
      return instr;
    }
    return this.#branch(instr);
  }

  /**
   * The operand that `x * 1`, `1 * x` or `x / 1` answers. It has to come from arithmetic: other numbers can be a marker
   * of `undefined`, whose bits the operation changes.
   */
  #unchangedOperand(instr: number): number | undefined {
    const { packed } = this;
    const operator = packed.operationOf(instr);
    if (!F64_ARITHMETIC.has(operator)) return undefined;
    this.#calculated.add(packed.result[instr]!);
    const isProduct = operator === Op["f64.mul"];
    if (!isProduct && operator !== Op["f64.div"]) return undefined;
    const [lhs, rhs] = [packed.operandOf(instr, 0), packed.operandOf(instr, 1)];
    if (this.#isOne(rhs) && this.#calculated.has(lhs)) return lhs;
    return isProduct && this.#isOne(lhs) && this.#calculated.has(rhs) ? rhs : undefined;
  }

  #isOne(value: number): boolean {
    const constant = this.#constantOf(value as IrValueId);
    return constant?.kind === "f64" && constant.value === 1;
  }

  #tryFold(instr: number, flags: number): void {
    const { packed, choices } = this;
    const asks = choices.answers !== undefined && !(flags & Part.holdsBuffers);
    const mayFold = flags & Part.isFoldable && this.#usesDefinition(instr);
    if (!asks && !mayFold) return;
    const object = objectOf(packed, instr);
    const folded = tryFoldInstr(
      object,
      this.#constantOf,
      (value) => this.#definitionOf(value, "string.const"),
      choices.answers,
      choices.registry,
    );
    if (folded === object) return;
    if (object.alloc !== undefined && folded.alloc === undefined) choices.registry?.retire(object.alloc);
    replaceInstruction(packed, instr, folded);
    this.#changed = true;
  }

  #usesDefinition(instr: number): boolean {
    const { uses, useCount, operands } = this.packed;
    const start = uses[instr]!;
    const end = start + useCount[instr]!;
    for (let use = start; use < end; use++) if (this.#definitions[operands[use]!] !== NONE) return true;
    return false;
  }

  #branch(branch: number): number {
    const { packed, choices } = this;
    const start = packed.uses[branch]!;
    const condition = packed.operands[start]!;
    const truthy = this.#decided.get(condition) ?? truthOf(this.#constantOf(condition as IrValueId));
    const isDecided = truthy !== undefined && this.#leadsOn(branch, truthy) && this.#isClosed(branch, !truthy);
    if (!isDecided) return this.#arms(branch, condition);
    const arm = this.#armOf(branch, truthy);
    const first = packed.firsts[arm]!;
    packed.firsts[arm] = NONE;
    dropInstruction(packed, branch, choices.registry);
    this.#changed = true;
    const folded = this.#list(first);
    if (packed.useCount[branch]! > 1) {
      const value = packed.operands[start + (truthy ? 1 : 2)]!;
      this.#taken.set(packed.result[branch]!, this.#taken.get(value) ?? value);
    }
    return folded;
  }

  #arms(branch: number, condition: number): number {
    const outside = this.#decided.get(condition);
    let arm = true;
    this.packed.mapBuffers(branch, (first) => {
      this.#decided.set(condition, arm);
      arm = false;
      return this.#buffer(first);
    });
    if (outside === undefined) this.#decided.delete(condition);
    else this.#decided.set(condition, outside);
    return branch;
  }

  /** Where the arm for `truthy` stands in `firsts`. */
  #armOf(branch: number, truthy: boolean): number {
    return this.packed.buffers[branch]! + (truthy ? 0 : 1);
  }

  /** Whether the arm for `truthy` goes on behind the branch. */
  #leadsOn(branch: number, truthy: boolean): boolean {
    const last = this.packed.lastOf(this.packed.firsts[this.#armOf(branch, truthy)]!);
    return last === NONE || !(this.packed.flagsOf(last) & Part.isJump);
  }

  /**
   * Whether nothing behind `branch` reads what the arm for `truthy` defines, where the branch itself reads its value.
   * Code that only the arm leads to may do that, as long as the other arm leaves (#9053).
   */
  #isClosed(branch: number, truthy: boolean): boolean {
    const { packed } = this;
    const defined: number[] = [];
    const inside = new Map<number, number>();
    const count = (value: number): unknown => inside.set(value, (inside.get(value) ?? 0) + 1);
    if (packed.useCount[branch]! > 1) packed.forEachUse(packed.uses[branch]! + (truthy ? 1 : 2), 1, count);
    packed.forEach(packed.firsts[this.#armOf(branch, truthy)]!, (instr) => {
      if (packed.result[instr] !== NONE) defined.push(packed.result[instr]!);
      packed.forEachOperand(instr, count);
    });
    return defined.every((value) => (inside.get(value) ?? 0) >= this.#useCounts![value]!);
  }

  /** A constant condition leaves one way to go on. */
  #foldTerminator(block: number): void {
    const { packed } = this;
    const terminator = packed.terminators[block]!;
    if (terminator.kind !== "br_if") return;
    const uses = packed.blockUses[block]!;
    const truthy = truthOf(this.#constantOf(packed.operands[uses] as IrValueId));
    if (truthy === undefined) return;
    const { ifTrue, ifFalse, site } = terminator;
    const branch = truthy ? ifTrue : ifFalse;
    packed.terminators[block] = { kind: "br", branch, site };
    packed.blockUses[block] = uses + 1 + (truthy ? 0 : ifTrue.args.length);
    packed.blockUseCount[block] = branch.args.length;
    packed.blockTargets[block]! += truthy ? 0 : 1;
    packed.blockTargetCount[block] = 1;
    this.#changed = true;
  }
}

// ---------------------------------------------------------------------------
// Instruction folding
// ---------------------------------------------------------------------------

function tryFoldInstr(
  instr: IrInstr,
  constantOf: (value: IrValueId) => IrConst | undefined,
  textOf: (value: IrValueId) => IrInstrStringConst | undefined,
  answers: ProgramAnswers | undefined,
  registry: AllocSiteRegistry | undefined,
): IrInstr {
  // The number is already evaluated. Fold only the intrinsic, never a user method
  // or a coercion of an object. Console's special spelling of -0 is decided before this call.
  if (
    instr.kind === "call" &&
    calledIntrinsic(instr) === IR_ASYNC_NUMBER_TO_STRING_FN &&
    instr.resultType?.kind === "string" &&
    instr.args.length === 1
  ) {
    const number = constantOf(instr.args[0]!);
    if (number?.kind === "f64") {
      return {
        kind: "string.const",
        value: String(number.value),
        result: instr.result,
        resultType: instr.resultType,
        site: instr.site,
        // Keep the call's allocation identity. Replacing a live site leaves its
        // encoding annotation behind when the literal is folded again.
        alloc: instr.alloc ?? registry?.fresh("string", instr.resultType, instr.site),
      };
    }
  }
  if (instr.kind === "string.concat") return tryFoldStringConcat(instr, textOf);
  const value = (isFoldable(instr) ? foldedValue(instr, constantOf) : null) ?? answers?.(instr, constantOf);
  return value ? asConstant(instr, value) : instr;
}

/** Replace the definition, keeping the result and its source location. */
export function asConstant(instr: IrInstr, value: IrConst): IrInstr {
  return { kind: "const", value, result: instr.result, resultType: instr.resultType, site: instr.site };
}

function foldedValue(
  instr: Exclude<Foldable, IrInstrStringConcat>,
  constantOf: (value: IrValueId) => IrConst | undefined,
): IrConst | null {
  switch (instr.kind) {
    case "binary":
    case "unary":
      return foldOperator(instr, constantOf);
    case "intrinsic":
    case "call":
      return foldNumberFunction(instr, constantOf);
  }
}

function tryFoldStringConcat(
  instr: IrInstrStringConcat,
  textOf: (value: IrValueId) => IrInstrStringConst | undefined,
): IrInstr {
  const lhs = textOf(instr.lhs);
  const rhs = textOf(instr.rhs);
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
