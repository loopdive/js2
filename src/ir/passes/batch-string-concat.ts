// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { irIntrinsicFuncRef } from "../callable-bindings.js";
import { ALLOC_NAMESPACES, type AllocSiteRegistry } from "../alloc-registry.js";
import { classifyLiteral } from "../analysis/encoding.js";
import { useCountsOf } from "../analysis/function-uses.js";
import type { IrAsyncPlan } from "../core/async-plan.js";
import { immutableConcat } from "../core/node-questions.js";
import {
  forEachInstrDeep,
  mapArray,
  type AllocSiteId,
  type IrFunction,
  type IrInstr,
  type IrInstrStringConcat,
  type IrInstrStringConst,
  type IrValueId,
} from "../nodes.js";
import { changeFunction, changeInstruction } from "../packed/edits.js";
import { onPacked, readingOf } from "../packed/reading.js";
import { irStringConcatManySymbol } from "../string-runtime.js";
import { joinSeparators, possibleSeparator } from "./conditional-separators.js";
import { rewriteBuffer } from "./rewriting.js";

/**
 * Fuse maximal, single-use immutable concat trees into one semantic N-ary
 * call. Adjacent, single-use unprepared literal leaves are coalesced first.
 * Leaves stay in source evaluation order; DCE removes the now-unused pure
 * pairwise nodes and retires their allocation sites. Fused literal allocation
 * sites alias the surviving literal (or an all-literal root) and have their
 * `alloc` field stripped from the dead instruction so DCE cannot retire the
 * alias after the fusion.
 */
export function batchStringConcat(
  fn: IrFunction,
  registry?: AllocSiteRegistry,
  maxArity = Number.POSITIVE_INFINITY,
): IrFunction {
  const strings = stringsOf(fn);
  if (strings.concats.length === 0) return fn;
  const uses = useCountsOf(fn);
  const joined = maxArity >= 3 && strings.concats.length >= 2 && strings.mayJoin ? joinSeparators(fn, uses) : fn;
  // Only functions with newly exposed trees need fresh definition and use information.
  const batches =
    joined === fn
      ? new Batches(strings, uses, registry, maxArity)
      : new Batches(stringsOf(joined), useCountsOf(joined), registry, maxArity);
  return applyBatches(joined, batches);
}

/** Literal edits and tree replacements must be planned together before the first edit. */
function applyBatches(fn: IrFunction, batches: Batches): IrFunction {
  if (batches.isEmpty) return fn;
  return onPacked(fn, (packed) => {
    for (const instr of packed.inOrder()) {
      const before = packed.sources[instr]!;
      const after = batches.rewritten(before);
      if (after !== before) changeInstruction(packed, instr, after);
    }
    if (fn.asyncPlan) changeFunction(packed, { asyncPlan: withBatches(fn.asyncPlan, batches) });
    return true;
  });
}

/** The states of a suspended function are no part of its columns. */
function withBatches(plan: IrAsyncPlan, batches: Batches): IrAsyncPlan {
  const states = mapArray(plan.states, (state) => {
    const body = rewriteBuffer(state.body, (instr, out) => out.push(batches.rewritten(instr)));
    return body === state.body ? state : { ...state, body };
  });
  return states === plan.states ? plan : { ...plan, states };
}

interface Strings {
  readonly mayJoin: boolean;
  /** In program order, those of the states of a suspended function last. */
  readonly concats: readonly IrInstrStringConcat[];
  /** What answers each value: the concats and the literals. */
  readonly definitions: ReadonlyMap<IrValueId, IrInstr>;
}

function stringsOf(fn: IrFunction): Strings {
  const concats: IrInstrStringConcat[] = [];
  const definitions = new Map<IrValueId, IrInstr>();
  let separator = false,
    handler = false;
  const visit = (instr: IrInstr): void => {
    if (possibleSeparator(instr)) separator = true;
    if (instr.kind === "try") handler = true;
    if (instr.kind === "string.concat") concats.push(instr);
    else if (instr.kind !== "string.const") return;
    if (instr.result !== null) definitions.set(instr.result, instr);
  };
  const packed = readingOf(fn);
  for (const instr of packed.inOrder()) visit(packed.sources[instr]!);
  for (const { body } of fn.asyncPlan?.states ?? []) for (const root of body) forEachInstrDeep(root, visit);
  // An exception handler could observe an intermediate write on overflow.
  return { concats, definitions, mayJoin: separator && !handler };
}

/** Literals side by side in a tree. The first one keeps the whole text. */
interface LiteralRun {
  readonly members: readonly IrInstrStringConst[];
  readonly text: string;
}

/** What the root of a tree becomes: one literal, or the parts that are joined. */
type Batch = string | readonly IrValueId[];

class Batches {
  readonly #roots = new Map<IrValueId, Batch>();
  /** The whole text of each literal that keeps one. */
  readonly #texts = new Map<IrValueId, string>();
  /** The literals whose allocation is an alias of another one. */
  readonly #aliased = new Set<IrValueId>();

  constructor(
    private readonly strings: Strings,
    private readonly uses: Uint32Array,
    private readonly registry: AllocSiteRegistry | undefined,
    maxArity: number,
  ) {
    const consumed = new Set(strings.concats.flatMap(({ lhs, rhs }) => [lhs, rhs]));
    for (const concat of strings.concats)
      if (immutableConcat(concat) && concat.result !== null && !consumed.has(concat.result))
        this.#plan(concat, concat.result, maxArity);
  }

  get isEmpty(): boolean {
    return this.#roots.size === 0;
  }

  /** `instr` as it is after the fusion. */
  rewritten(instr: IrInstr): IrInstr {
    if (instr.result === null) return instr;
    if (instr.kind === "string.const") return this.#literal(instr, instr.result);
    const batch = this.#roots.get(instr.result);
    if (batch === undefined || !immutableConcat(instr)) return instr;
    if (typeof batch !== "string" && batch.length === 2) return { ...instr, lhs: batch[0]!, rhs: batch[1]! };
    const { result, resultType, site, alloc } = instr;
    const answer = { result, resultType, ...(site && { site }), ...(alloc !== undefined && { alloc }) };
    if (typeof batch === "string") return { kind: "string.const", value: batch, ...answer };
    const target = irIntrinsicFuncRef(irStringConcatManySymbol(batch.length));
    return { kind: "call", target, args: batch, ...answer };
  }

  #literal(instr: IrInstrStringConst, result: IrValueId): IrInstr {
    const value = this.#texts.get(result);
    const kept = value === undefined ? instr : { ...instr, value };
    if (!this.#aliased.has(result) || kept.alloc === undefined) return kept;
    const { alloc: _alloc, ...withoutAlloc } = kept;
    return withoutAlloc;
  }

  #plan(root: IrInstrStringConcat, result: IrValueId, maxArity: number): void {
    const leaves = this.#leavesOf(root);
    const { parts, runs } = this.#coalesced(leaves);
    // The host backend can import every observed arity. Native strings use fixed helpers whose current contract stops
    // at eight operands; keep a larger tree pairwise instead of creating an intrinsic the backend cannot materialize
    // during sealed preparation.
    if (parts.length > maxArity || (runs.length === 0 && leaves.length < 3)) return;
    if (parts.length > 1) {
      for (const run of runs) this.#keepInFirst(run);
      this.#roots.set(result, parts);
      return;
    }
    // Two leaves or more that are one part are one run.
    const [run] = runs as [LiteralRun];
    if (this.registry && !this.#isLive(root.alloc)) return;
    this.#roots.set(result, run.text);
    if (root.alloc !== undefined) this.#aliasTo(root.alloc, run, run.members);
  }

  /** From left to right. A sum in a program can be thousands of parts deep, so the walk keeps a list of its own. */
  #leavesOf(root: IrInstrStringConcat): readonly IrValueId[] {
    const leaves: IrValueId[] = [];
    const pending = [root.rhs, root.lhs];
    for (let value = pending.pop(); value !== undefined; value = pending.pop()) {
      const producer = this.strings.definitions.get(value);
      if (immutableConcat(producer) && this.uses[value] === 1) pending.push(producer.rhs, producer.lhs);
      else leaves.push(value);
    }
    return leaves;
  }

  /** `leaves` with one part for each run of literals. */
  #coalesced(leaves: readonly IrValueId[]): { readonly parts: IrValueId[]; readonly runs: LiteralRun[] } {
    const parts: IrValueId[] = [];
    const runs: LiteralRun[] = [];
    for (let index = 0; index < leaves.length; ) {
      const members: IrInstrStringConst[] = [];
      parts.push(leaves[index]!);
      for (; index < leaves.length; index++) {
        const literal = this.#coalescibleLiteral(leaves[index]!);
        if (!literal) break;
        members.push(literal);
      }
      if (members.length > 1) runs.push({ members, text: members.map(({ value }) => value).join("") });
      if (members.length === 0) index++;
    }
    return { parts, runs };
  }

  #coalescibleLiteral(value: IrValueId): IrInstrStringConst | undefined {
    const producer = this.strings.definitions.get(value);
    if (
      producer?.kind !== "string.const" ||
      producer.message || // Its text is not the function's own, see `functionStage`.
      producer.storage !== undefined ||
      producer.materializer !== undefined ||
      this.uses[value] !== 1
    )
      return undefined;
    return this.registry && !this.#isLive(producer.alloc) ? undefined : producer;
  }

  #isLive(alloc: AllocSiteId | undefined): boolean {
    return alloc !== undefined && this.registry!.resolve(alloc) !== null;
  }

  #keepInFirst(run: LiteralRun): void {
    const [first, ...others] = run.members as [IrInstrStringConst, ...IrInstrStringConst[]];
    this.#texts.set(first.result!, run.text);
    if (first.alloc !== undefined) this.#aliasTo(first.alloc, run, others);
  }

  /** `alloc` is the allocation of the text of `run` from now on, and that of its `members` too. */
  #aliasTo(alloc: AllocSiteId, { text }: LiteralRun, members: readonly IrInstrStringConst[]): void {
    if (!this.registry) return;
    for (const member of members) {
      if (member.alloc === undefined) continue;
      this.registry.alias(member.alloc, alloc);
      this.#aliased.add(member.result!);
    }
    this.registry.annotate(alloc, ALLOC_NAMESPACES.encoding, classifyLiteral(text));
  }
}
