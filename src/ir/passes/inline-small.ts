// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// IR-to-IR inlining of small, non-recursive callees — spec #1167b.
//
// This pass runs after the hygiene passes (constant folding, dead code, block
// simplification) and before lowering to Wasm. It puts a small callee's body in
// the place of a `call`, wherever that call stands: in a block of the caller or
// in a buffer nested in an instruction of it (a loop's body, an arm of an `if`,
// a `try`).
//
// ## Which callees
//
// A callee is inlinable iff ALL of:
//
//   - It returns at most one value from one block. With the option `cfg`, small
//     regions of several blocks that return one, like
//       if (x < 0) return -x;
//       return x;
//     become structured branches first (`analysis/inline-cfg.ts`).
//   - Callee is non-recursive (not part of any SCC, including self-loops).
//     `unfold-recursion.ts` copies a function into itself, with the copier of
//     `copy-body.ts` but not its rules for callees and places.
//   - Callee body ≤ N instructions, both arms of structured branches included
//     and constants not: a constant, boxed or not, becomes an operand. (#9114)
//     Nor is an `if` counted that only calls for the general operation where a
//     number test failed, or (#10028) what an access asks of its index, or
//     (#10899) what stands in rare arms. The size budget below counts them all.
//     N is 10. A callee of up to 16, or with a loop, is copied if it has at most
//     20 calls, and (#11101) one of up to 30 to calls in a loop, as long as
//     `MAX_PROGRAM_GROWTH` lasts. Both only if it calls no function outside of
//     rare arms, and not to calls beside a loop or in recursive functions.
//     The body is the one the callee has after its own calls were replaced,
//     or if that cannot be copied its original one. Last comes the
//     one for the known classes of the arguments (`instance-versions.ts`).
//   - (#10001) A callee marked `isForRareCase` has at most 20 calls before the pass.
//   - Callee body contains no `raw.wasm` — its `ops` may reference
//     function-local Wasm indices (local.get, etc.) which would be invalid
//     in a different caller's local frame. Plain SSA ops (const, binary,
//     select, ...) are safe to splice.
//   - A callee that crosses an external capability boundary (`extern.*` or a
//     direct import call) has at most one local call site. Duplicating such a
//     body at multiple sites grows every host-bound coercion/call sequence;
//     keeping the shared helper preserves that boundary. Single-site helpers
//     remain eligible, so this is a fan-out guard rather than a blanket ban on
//     external operations.
//
// A call of such a callee stays
//
//   - inside a loop, if the callee has slots: a slot is zero at the start of
//     every call, and a copy's slot only once in the caller's frame;
//   - in a buffer with a `throw`, like the call that makes the exception: such
//     a path is rarely taken, and a copy costs its size;
//   - in an arm of a recursive function, outside its loops: every copy's values
//     make the frame larger, and the recursion runs out of stack earlier.
//
// With a profile, the calls of larger callees that run most are copied too, also
// from the last two places, within a growth of their own (`selectHotCalls`).
//
// ## Algorithm
//
// For each caller function, callees before their callers, walk the instrs in
// evaluation order, nested buffers first. For each `call` to an inlinable callee:
//
//   1. Allocate a fresh IrValueId for every value defined by the callee's
//      block and the buffers in it, and fresh slots and labels. Parameters map
//      directly to the caller's call-site argument values.
//   2. Put the callee's instructions in the place of the call, with operands +
//      results rewritten through the rename map.
//   3. Replace the caller's use of the call's result with the renamed
//      callee-return value: set `answers[callSite.result] = renamedReturn`
//      and apply the map to every subsequent instruction and the terminator.
//
// ## Size budget
//
// To avoid runaway code growth, a single caller will not grow beyond
// `max(min(4× original, MAX_GROWN_CALLER_INSTRS), original + LEAST_CALLER_GROWTH)` instructions (nested ones
// included) across all inline decisions. The floor lets a trivially-small
// caller (e.g. a one-instr thunk `return abs(n);`, or a loop over a table) absorb a few small
// callees that would otherwise be blocked by the strict multiplicative bound.
// The middle limit keeps a caller that is very large already from taking in tens of thousands of copies (#11093).
// The copies a profile selects are bounded by `MAX_PROFILED_CALLER_GROWTH` and,
// for the program, `MAX_PROFILED_PROGRAM_GROWTH`.
//
// ## Post-conditions
//
// - `verifyIrFunction` returns zero errors on every modified function.
// - `valueCount` reflects the new high-water mark (old count + freshly
//   allocated inlined-value ids).
// - `blocks.length` is unchanged.
//
// The caller re-runs constant folding and dead code removal on every modified
// function afterwards, so the inlined constants / unused args get cleaned up
// before lowering.

import {
  forEachInstrDeep,
  mapArray,
  mapDirectUses,
  mapNestedBuffers,
  mapTerminatorUses,
  type IrBlock,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrModule,
  type IrTerminator,
  type IrTerminatorReturn,
  type IrValueId,
} from "../nodes.js";
import { valuesOfIndexTests } from "../analysis/index-conversions.js";
import { directCallGraph, ofCallee } from "../analysis/known-callers.js";
import { nestedBuffers } from "../core/nodes.js";
import { isLoop, suspendsFunction } from "../core/node-questions.js";
import { isNumberBox } from "../analysis/number-homes.js";
import { hasRareArm, rareArm } from "../analysis/usual-arms.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import type { IrUnitId } from "../identity.js";
import { retireAllocsIn } from "./alloc-discipline.js";
import { dropInstruction, followed, renameEverywhere, rewriteInstructions } from "../packed/edits.js";
import { Part } from "../packed/fixed-parts.js";
import { Kind } from "../packed/codes.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { onPacked, readingOf } from "../packed/reading.js";
import { BodyCopier, type CopiedCall } from "./copy-body.js";
import { effectsOf } from "../analysis/effects.js";
import { functionContents } from "../analysis/function-contents.js";
import { definitionsOf } from "../analysis/value-ranges.js";
import { irValueTypes } from "../analysis/value-types.js";
import { knownClassOf } from "./fold-instance-tests.js";
import { InstanceVersions } from "./instance-versions.js";
import { planInlineCfg } from "../analysis/inline-cfg.js";
import { directInlinePredicates } from "../analysis/prepared-return-facts.js";
import { closedOperation } from "../analysis/runtime-operations.js";
import {
  isIntegerPredicate,
  type InlinePredicateFold,
  type IntegerTarget,
} from "../analysis/prepared-integer-contexts.js";
import type { Rebuild } from "../function-objects/previous-functions.js";
import type { preparedCallPlan } from "../analysis/prepared-call-plan.js";

const MAX_CALLEE_INSTRS = 10;
/** For a callee with few calls (#9138), because such a copy is larger than the call it replaces. */
const MAX_RARE_CALLEE_INSTRS = 16;
const MAX_RARE_CALLS = 20;
/** (#11101) For a call in a loop: tests that answer the same in each turn are made once in front, if they are not in a call. */
const MAX_REPEATED_CALLEE_INSTRS = 30;
/** (#10899) So much of the rare arms in the copies of one caller does not count towards its size budget. */
const FREE_RARE_ARM_INSTRS = 400;
/** (#11101) What the larger copies in loops may add to the program, in which most loops do not matter. */
const MAX_PROGRAM_GROWTH = 1000;
/** A caller may grow by so much, however small it is: by the five accesses of a table that a small loop has (#11101). */
const LEAST_CALLER_GROWTH = 200;
const CALLER_SIZE_BUDGET_MULTIPLIER = 4;
/** Each pass holds the slots and values of a whole function, and what some do grows with their square. */
const MAX_GROWN_CALLER_INSTRS = 40_000;
const MAX_PROFILED_CALLEE_INSTRS = 144;
const MAX_PROFILED_CALLER_GROWTH = 320;
const MAX_PROFILED_PROGRAM_GROWTH = 2200;
const MIN_PROFILED_HITS = 64;
// Require enough observed uses to amortize duplicating a body into a structured caller.
// Low-density inlining can displace the backend's specialized receiver calls.
const MIN_STRUCTURED_HITS_PER_COST = 16;

export interface InlineBody {
  /** The body as a function of one block, with the parameters, slots and labels it names. */
  readonly fn: IrFunction;
  readonly instrs: readonly IrInstr[];
  readonly returnValue: IrValueId | undefined;
  /** All but constants, which become operands. */
  readonly operations: number;
  /** The instructions of a copy, constants included. */
  readonly size: number;
  /** (#10899) Those of them in rare arms, which are no `operations`. */
  readonly rareSize: number;
  readonly hasLoop: boolean;
  /** Whether it calls anything outside of rare arms but the operations of the runtime that run no code of the program. */
  readonly callsFunctions: boolean;
  readonly hasPredicate: boolean;
}

export interface InlineOptions {
  readonly rebuild?: Rebuild;
  /** Copies callees of several blocks too. */
  readonly cfg?: boolean;
  readonly integerPredicates?: boolean;
  /** The unit whose calls the backend looks for. None gets a copy. */
  readonly sharedReadBase?: IrUnitId;
  readonly hotCalls?: ReturnType<typeof preparedCallPlan>;
}

/**
 * Inline small, non-recursive callees across the module.
 * Returns the same `IrModule` reference when no function changes.
 */
export function inlineSmall(mod: IrModule, registry?: AllocSiteRegistry, options: InlineOptions = {}): IrModule {
  const targets = options.integerPredicates && !options.hotCalls ? new Map<IrInstrCall, IntegerTarget>() : undefined;
  const callSiteCounts = new Map<IrUnitId, number>();
  const { byUnitId, calleesFirst, recursiveSet } = directCallGraph(
    mod.functions,
    (id) => `inlineSmall: duplicate IR function unit '${id}'`,
    (_, call, target) => {
      targets?.set(call, { kind: "unit", target, args: call.args });
      callSiteCounts.set(target.unitId, (callSiteCounts.get(target.unitId) ?? 0) + 1);
    },
  );
  const predicates = options.hotCalls?.inlinePredicates ?? (targets && directInlinePredicates(targets));
  const provenanceBearingUnitIds = new Set(mod.functions.filter(hasCountedStringAppend).map((fn) => fn.unitId));

  const fixed = new Set([...provenanceBearingUnitIds, ...recursiveSet, options.sharedReadBase]);
  const bodiesUpTo = (limit: number) => {
    const bodies = new Map<IrFunction, InlineBody | undefined>();
    return (callee: IrFunction): InlineBody | undefined => {
      if (!bodies.has(callee)) {
        const calls = callSiteCounts.get(callee.unitId)!;
        bodies.set(callee, fixed.has(callee.unitId) ? undefined : inlineBody(callee, calls, limit, options.cfg));
      }
      return bodies.get(callee);
    };
  };
  const smallBody = bodiesUpTo(MAX_REPEATED_CALLEE_INSTRS);
  const largeBody = bodiesUpTo(MAX_PROFILED_CALLEE_INSTRS);
  const hotCalls = options.hotCalls
    ? selectHotCalls(options.hotCalls, largeBody, provenanceBearingUnitIds)
    : new Set<IrInstr>();
  // Callees come first, so what is copied has no call left that a copy could replace. Where a callee took in too much for
  // that, it is copied as it was, with its own calls.
  const inlined = new Map<IrUnitId, IrFunction>();
  const versions = new InstanceVersions();
  const sites: InlineSites = {
    rebuild: options.rebuild,
    isHot: (call) => hotCalls.has(call),
    isRare: (callee) => callSiteCounts.get(callee.unitId)! <= MAX_RARE_CALLS,
    growth: { left: MAX_PROGRAM_GROWTH },
    bodiesOf: (caller, call, callee) => {
      const grown = inlined.get(callee.unitId) ?? callee;
      const bodies = hotCalls.has(call) ? [largeBody(callee)] : [smallBody(grown), smallBody(callee)];
      const version = versions.of(call, grown, (value) =>
        knownClassOf(value, definitionsOf(caller), irValueTypes(caller)),
      );
      if (version) bodies.push(smallBody(version));
      return bodies.filter((body) => body !== undefined);
    },
    foldOf: (caller, call, callee) => predicates?.(caller, call, callee),
  };

  const replacedCalls: IrInstrCall[] = [];
  for (const unitId of calleesFirst.flat()) {
    const fn = byUnitId.get(unitId)!;
    // Moving a provenance-bearing repeat across terminal owners requires an explicit ownership-transfer receipt. Until
    // that exists, inline neither from nor into such a function.
    const stays = provenanceBearingUnitIds.has(unitId);
    const isRecursive = recursiveSet.has(unitId);
    inlined.set(unitId, stays ? fn : inlineIntoFunction(fn, isRecursive, byUnitId, sites, replacedCalls, registry));
  }
  const functions = mapArray(mod.functions, ({ unitId }) => inlined.get(unitId)!);
  // Only now: a function whose call a copy replaced is itself copied with that call, and the copy forks its site.
  for (const call of replacedCalls) retireAllocsIn(call, registry);
  return functions === mod.functions ? mod : { functions };
}

/** The calls of a profile whose larger callees are worth a copy. `planCopies` asks no other budget for them. */
function selectHotCalls(
  plan: ReturnType<typeof preparedCallPlan>,
  bodyOf: (callee: IrFunction) => InlineBody | undefined,
  provenanceBearingUnitIds: ReadonlySet<IrUnitId>,
): ReadonlySet<IrInstr> {
  const selected = new Set<IrInstr>();
  const callers = new Map<IrFunction, HotCaller>();
  let remaining = MAX_PROFILED_PROGRAM_GROWTH;
  for (const { kind, caller, call, target, heat, cost } of plan.candidates) {
    if (kind !== "unit" || heat < MIN_PROFILED_HITS || cost > remaining) continue;
    if (provenanceBearingUnitIds.has(caller.unitId)) continue;
    let into = callers.get(caller);
    if (!into) callers.set(caller, (into = hotCallerOf(caller)));
    if (into.growth + cost > MAX_PROFILED_CALLER_GROWTH) continue;
    const body = bodyOf(target);
    if (!body || body.hasLoop || body.operations <= MAX_CALLEE_INSTRS) continue;
    if (!canCopy(target, into.repeated.has(call))) continue;
    if (into.isStructured && heat < MIN_STRUCTURED_HITS_PER_COST * cost) continue;
    selected.add(call);
    into.growth += cost;
    remaining -= cost;
  }
  return selected;
}

interface HotCaller {
  /** Whether the function has a loop, a branch or a `try`. */
  readonly isStructured: boolean;
  /** Its instructions that can run more than once in one call of it. */
  readonly repeated: ReadonlySet<IrInstr>;
  growth: number;
}

function hotCallerOf(caller: IrFunction): HotCaller {
  const packed = readingOf(caller);
  const places = placesIn(packed);
  const repeated = new Set<IrInstr>();
  let isStructured = false;
  for (const instr of packed.inOrder()) {
    if (places[instr]! & Place.repeated) repeated.add(packed.sources[instr]!);
    isStructured ||= packed.bufferCount[instr]! > 0;
  }
  return { isStructured, repeated, growth: 0 };
}

/** Where a call stands. */
export const Place = {
  /** It can run more than once in one call of the function. */
  repeated: 1 << 0,
  /** It runs less often than a loop beside it, in the same function or in the same pass of a loop. */
  besideLoop: 1 << 1,
  /** It is in a buffer of an instruction. */
  nested: 1 << 2,
  /** It is in a buffer that throws. */
  throws: 1 << 3,
} as const;

/** The `Place` of each instruction. */
export function placesIn(packed: PackedFunction): Uint8Array {
  const places = new Uint8Array(packed.instrCount);
  const firsts = packed.blockFirst.subarray(0, packed.blockCount);
  const place = firsts.some((first) => holdsLoop(packed, first)) ? Place.besideLoop : 0;
  for (const first of firsts) placeBuffer(packed, first, place, places);
  return places;
}

function placeBuffer(packed: PackedFunction, first: number, around: number, places: Uint8Array): void {
  let place = around;
  for (let instr = first; instr !== NONE; instr = packed.next[instr]!)
    if (packed.operationOf(instr) === Kind.throw) place |= Place.throws;
  const nested = (around & ~Place.throws) | Place.nested;
  for (let instr = first; instr !== NONE; instr = packed.next[instr]!) {
    places[instr] = place;
    const start = packed.buffers[instr]!;
    const end = start + packed.bufferCount[instr]!;
    let inside = nested;
    if (packed.flagsOf(instr) & Part.isLoop) {
      inside = Place.nested | Place.repeated;
      for (let buffer = start; buffer < end; buffer++)
        if (holdsLoop(packed, packed.firsts[buffer]!)) inside |= Place.besideLoop;
    }
    for (let buffer = start; buffer < end; buffer++) placeBuffer(packed, packed.firsts[buffer]!, inside, places);
  }
}

/** Whether there is a loop in the buffer from `first` on or in one nested in it. */
function holdsLoop(packed: PackedFunction, first: number): boolean {
  for (let instr = first; instr !== NONE; instr = packed.next[instr]!)
    if (packed.someInside(instr, (inner) => (packed.flagsOf(inner) & Part.isLoop) !== 0)) return true;
  return false;
}

/**
 * A slot starts out as zero in every call, but only once in a copy that runs again. (#10696) That is no matter for one
 * that the function always writes before it reads it.
 */
export function canCopy(callee: IrFunction, repeats: boolean): boolean {
  if (!repeats || !callee.slots?.length) return true;
  const written = new Set<number>();
  return callee.blocks.every(({ instrs }, block) =>
    instrs.every((instr) => {
      const { allSlots, readSlots } = effectsOf(instr);
      if (block === 0 && instr.kind === "slot.write") written.add(instr.slotIndex);
      return !allSlots && [...readSlots].every((slot) => written.has(slot));
    }),
  );
}

// ---------------------------------------------------------------------------
// Per-function inlining
// ---------------------------------------------------------------------------

/** What the module knows about a call, by the instruction the caller had before the pass. */
interface InlineSites {
  readonly rebuild?: InlineOptions["rebuild"];
  /** The direct operands of a proven dispatcher call, only for the copy. */
  readonly direct?: (call: IrInstrCall) => IrInstrCall | undefined;
  /** Whether its copy is worth any size. */
  readonly isHot: (call: IrInstr) => boolean;
  readonly isRare: (callee: IrFunction) => boolean;
  /** By how much the larger copies in loops may still grow the program. */
  readonly growth: { left: number };
  /** What can take its place, the best one first. */
  readonly bodiesOf: (caller: IrFunction, call: IrInstrCall, callee: IrFunction) => readonly InlineBody[];
  readonly foldOf?: (caller: IrFunction, call: IrInstrCall, callee: IrFunction) => InlinePredicateFold | undefined;
}

/** A call that a copy of `body` takes the place of. */
export interface PlannedCopy extends CopiedCall {
  readonly original: IrInstrCall;
  readonly body: InlineBody;
}

/** `caller` with the body that `bodyOf` gives for a call in the place of the call, whatever its size. */
export function replaceCalls(
  caller: IrFunction,
  byUnitId: ReadonlyMap<IrUnitId, IrFunction>,
  bodyOf: (call: IrInstrCall) => InlineBody | undefined,
  replacedCalls: IrInstrCall[],
  registry: AllocSiteRegistry,
  direct?: InlineSites["direct"],
): IrFunction {
  const bodiesOf = (_: IrFunction, call: IrInstrCall) => [bodyOf(call)].filter((body) => body !== undefined);
  const sites = { direct, isHot: () => true, isRare: () => true, growth: { left: 0 }, bodiesOf };
  return inlineIntoFunction(caller, false, byUnitId, sites, replacedCalls, registry);
}

function inlineIntoFunction(
  caller: IrFunction,
  isRecursive: boolean,
  byUnitId: ReadonlyMap<IrUnitId, IrFunction>,
  sites: InlineSites,
  replacedCalls: IrInstrCall[],
  registry?: AllocSiteRegistry,
): IrFunction {
  const copies = planCopies(caller, isRecursive, byUnitId, sites);
  if (copies.size === 0) return caller;
  const run = () => applyCopies(caller, copies, replacedCalls, registry);
  return sites.rebuild ? sites.rebuild.inline(caller, copies, run) : run();
}

export function applyCopies(
  caller: IrFunction,
  copies: ReadonlyMap<number, PlannedCopy>,
  replacedCalls: IrInstrCall[],
  registry?: AllocSiteRegistry,
) {
  return onPacked(caller, (packed) => {
    const copier = new BodyCopier(packed, registry);
    // (#3213) An inlined result can be used in any dominated buffer, and SSA ids are unique across the function.
    const answers = new Map<number, number>();
    rewriteInstructions(packed, (instr, out) => {
      const copy = copies.get(instr);
      if (!copy) {
        out.add(instr);
        return;
      }
      const answer = copier.copy(copy.body.fn, copy, out);
      const result = packed.result[instr]!;
      if (result !== NONE) answers.set(result, answer!);
      replacedCalls.push(copy.original);
      // Its site is retired later, by whoever gave `replacedCalls`.
      dropInstruction(packed, instr, undefined);
    });
    // An answer can be the operand of the call, which another copy answered.
    renameEverywhere(packed, followed(answers));
    return true;
  });
}

/** The calls of `caller` that a copy takes the place of, by their rows. */
function planCopies(
  caller: IrFunction,
  isRecursive: boolean,
  byUnitId: ReadonlyMap<IrUnitId, IrFunction>,
  sites: InlineSites,
): ReadonlyMap<number, PlannedCopy> {
  const copies = new Map<number, PlannedCopy>();
  const contents = functionContents(caller);
  if (contents.ofKind("call").length === 0) return copies;
  const packed = readingOf(caller);
  const places = placesIn(packed);
  const originalSize = contents.blockSize;
  const grownTo = Math.min(CALLER_SIZE_BUDGET_MULTIPLIER * originalSize, MAX_GROWN_CALLER_INSTRS);
  const budget = Math.max(grownTo, originalSize + LEAST_CALLER_GROWTH);
  let currentSize = originalSize;
  let freeRareSize = FREE_RARE_ARM_INSTRS;
  const countedSize = ({ size, rareSize }: InlineBody) => size - Math.min(rareSize, freeRareSize);
  for (const instr of packed.inOrder()) {
    if (packed.operationOf(instr) !== Kind.call) continue;
    const original = packed.sources[instr] as IrInstrCall;
    const place = places[instr]!;
    const isHot = sites.isHot(original);
    const repeats = (place & Place.repeated) !== 0;
    const staysCall = (place & Place.throws) !== 0 || (isRecursive && (place & Place.nested) !== 0 && !repeats);
    if (staysCall && !isHot) continue;
    const call = sites.direct?.(original) ?? original;
    const callee = ofCallee(byUnitId, call);
    // An arity mismatch would be a bug upstream.
    if (!callee || call.args.length !== callee.params.length) continue;
    const isAffordable = (body: InlineBody) => {
      if (currentSize + countedSize(body) > budget) return false;
      if (body.operations <= MAX_CALLEE_INSTRS && !body.hasLoop) return true;
      // Beside a loop that runs more often a copy would take registers from it.
      if (body.callsFunctions || isRecursive || (place & Place.besideLoop) !== 0) return false;
      const isRare = sites.isRare(callee) && body.operations <= MAX_RARE_CALLEE_INSTRS;
      return isRare || (repeats && body.size <= sites.growth.left);
    };
    const body = sites
      .bodiesOf(caller, original, callee)
      .find((body) => (isHot || isAffordable(body)) && canCopy(body.fn, repeats));
    if (!body) continue;
    if (!isHot && body.operations > MAX_CALLEE_INSTRS) sites.growth.left -= body.size;
    currentSize += countedSize(body);
    freeRareSize -= Math.min(body.rareSize, freeRareSize);
    const fold = body.hasPredicate ? sites.foldOf?.(caller, original, callee) : undefined;
    copies.set(instr, { original, body, args: call.args, site: call.site, fold });
  }
  return copies;
}

// ---------------------------------------------------------------------------
// Inlinability check
// ---------------------------------------------------------------------------

/**
 * What a call of `callee` would become, with at most `limit` operations; `undefined` where the call has to stay.
 * `finish` changes the body, as a function of one block, before anything is counted.
 */
export function inlineBody(
  callee: IrFunction,
  calls: number,
  limit: number,
  cfg = false,
  finish = (fn: IrFunction): IrFunction => fn,
): InlineBody | undefined {
  if (callee.closureSubtype !== undefined || callee.asyncRuntime !== undefined || suspendsFunction(callee)) return;
  // (#8781) A function that runs in its operand's realm is called there, never copied into a caller's realm.
  if (callee.realmOfParameter !== undefined) return;
  if (callee.isForRareCase && calls > MAX_RARE_CALLS) return;
  // A string that is built in place costs far more than the call, and its slots name one another.
  if (callee.slots?.some(({ stringBuilder }) => stringBuilder)) return;
  // `BodyCopier` finds a slot by its place, which `IrFunctionBuilder.declareSlot` guarantees.
  if (callee.slots?.some(({ index }, place) => index !== place)) return;
  const whole = straightBody(callee) ?? (cfg ? structuredBody(callee, limit) : undefined);
  if (!whole) return;
  const fn = finish(whole);
  const [{ instrs, terminator }] = fn.blocks as [IrBlock];
  const isFree = freeOperations(fn);
  let operations = 0;
  let size = 0;
  let rareSize = 0;
  let hasLoop = false;
  let callsFunctions = false;
  let hasPredicate = false;
  const visit = (buffer: readonly IrInstr[], isUsual: boolean): boolean =>
    buffer.every((instr) => {
      size++;
      if (!isUsual) rareSize++;
      else if (!isFree(instr)) operations++;
      hasLoop ||= isLoop(instr);
      callsFunctions ||= isUsual && instr.kind.endsWith("call") && !closedOperation(instr);
      hasPredicate ||= isIntegerPredicate(instr);
      // Import/capability boundaries stay shared across multiple local call sites.
      if (!inlineInstructionSupported(instr) || (calls > 1 && isExternalCapabilityBoundary(instr))) return false;
      const rare = hasRareArm(instr) ? rareArm(instr) : undefined;
      return operations <= limit && nestedBuffers(instr).every((inner) => visit(inner, isUsual && inner !== rare));
    });
  if (!visit(instrs, true)) return;
  const [returnValue] = (terminator as IrTerminatorReturn).values;
  return { fn, instrs, returnValue, operations, size, rareSize, hasLoop, callsFunctions, hasPredicate };
}

/** They give a number another type, in one machine instruction each. */
const NUMBER_CONVERSIONS: ReadonlySet<string> = new Set(["f32.demote_f64", "f64.promote_f32", "f64.convert_i32_s"]);

/**
 * Asked for each instruction of the body of `fn` in order: whether the limit leaves it out, as a constant, a change of a
 * number's type, the choice between numbers and a call, or (#10028) what the access of an element asks of the index.
 */
function freeOperations(fn: IrFunction): (instr: IrInstr) => boolean {
  const constants = new Set<IrValueId>();
  const numberTests = new Set<IrValueId>();
  const indexTests = valuesOfIndexTests(fn);
  return (instr) => {
    if (instr.kind === "const" || (isNumberBox(instr) && constants.has(instr.args[0]!))) {
      constants.add(instr.result!);
      return true;
    }
    if (instr.kind === "unary" && NUMBER_CONVERSIONS.has(instr.op)) return true;
    if (instr.result !== null && indexTests.has(instr.result)) return true;
    if (instr.kind === "intrinsic" && instr.id === "js.value.is_number") numberTests.add(instr.result!);
    return (
      instr.kind === "if" && numberTests.has(instr.cond) && instr.else.length === 1 && instr.else[0]!.kind === "call"
    );
  };
}

/** `callee`, if it has one block and returns at most one value. */
function straightBody(callee: IrFunction): IrFunction | undefined {
  const [block, ...others] = callee.blocks;
  if (!block || others.length || block.terminator.kind !== "return") return;
  return block.terminator.values.length > 1 ? undefined : callee;
}

/** `callee` with branches in the place of its blocks. */
function structuredBody(callee: IrFunction, limit: number): IrFunction | undefined {
  const body = planInlineCfg(callee, limit, renameInstrOperands);
  if (!body) return;
  const terminator: IrTerminatorReturn = { kind: "return", values: [body.returnValue] };
  const { instrs, valueCount } = body;
  return { ...callee, blocks: [{ ...callee.blocks[0]!, instrs, terminator }], valueCount };
}

function inlineInstructionSupported(instr: IrInstr): boolean {
  switch (instr.kind) {
    // These instructions carry callee-relative control, slots, or backend state.
    case "raw.wasm":
    case "closure.cap":
    case "forof.vec":
    case "forof.iter":
    case "forof.string":
    case "try":
    case "switch":
    case "early.return":
      return false;
    default:
      return !instr.kind.startsWith("gen.");
  }
}

function isExternalCapabilityBoundary(instr: IrInstr): boolean {
  if (instr.kind.startsWith("extern.")) return true;
  return instr.kind === "call" && instr.target.binding.kind === "import";
}

// ---------------------------------------------------------------------------
// Value-id remapping helpers
// ---------------------------------------------------------------------------

/** The instructions of `fn`, nested ones included, that `counts` accepts. */
export function countInstrs(fn: IrFunction, counts: (instr: IrInstr) => boolean = () => true): number {
  const packed = readingOf(fn);
  return packed.inOrder().reduce((count, instr) => count + (counts(packed.sources[instr]!) ? 1 : 0), 0);
}

function mapId(rename: ReadonlyMap<IrValueId, IrValueId>, v: IrValueId): IrValueId {
  return rename.get(v) ?? v;
}

/**
 * Rewrite operand IDs in an instruction. Does NOT touch `result` — reserved
 * for caller-scope renames (where we only redirect uses, not definitions).
 */
export function renameInstrOperands(inst: IrInstr, rename: ReadonlyMap<IrValueId, IrValueId>): IrInstr {
  if (rename.size === 0) return inst;
  return mapNestedBuffers(renameDirectOperands(inst, rename), (buffer) =>
    mapArray(buffer, (child) => renameInstrOperands(child, rename)),
  );
}

/** For passes which already descend into buffers under their own scopes. */
export function renameDirectOperands(inst: IrInstr, rename: ReadonlyMap<IrValueId, IrValueId>): IrInstr {
  return rename.size === 0 ? inst : mapDirectUses(inst, (use) => mapId(rename, use));
}

export function renameTerminatorOperands(t: IrTerminator, rename: ReadonlyMap<IrValueId, IrValueId>): IrTerminator {
  return rename.size === 0 ? t : mapTerminatorUses(t, (use) => mapId(rename, use));
}
