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
//   - It returns exactly one value from one block. With the option `cfg`, small
//     regions of several blocks, like
//       if (x < 0) return -x;
//       return x;
//     become structured branches first (`analysis/inline-cfg.ts`).
//   - Callee is non-recursive (not part of any SCC, including self-loops).
//   - Callee body ≤ N instructions, both arms of structured branches included
//     and constants not: a constant, boxed or not, becomes an operand (N = 10 by
//     default). (#9114) Nor is an `if` counted that only calls for the
//     general operation where a number test failed. The size budget below does count them.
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
// For each caller function, walk the instrs in evaluation order, nested buffers
// first. For each `call` to an inlinable callee:
//
//   1. Allocate a fresh IrValueId for every value defined by the callee's
//      block and its structured arms. Parameters map directly to the
//      caller's call-site argument values.
//   2. Put the callee's instructions in the place of the call, with operands +
//      results rewritten through the rename map.
//   3. Replace the caller's use of the call's result with the renamed
//      callee-return value: set `callerRename[callSite.result] = renamedReturn`
//      and apply the map to every subsequent instruction and the terminator.
//
// ## Size budget
//
// To avoid runaway code growth, a single caller will not grow beyond
// `max(4× original, original + 2× MAX_CALLEE_INSTRS)` instructions (nested ones
// included) across all inline decisions. The floor lets a trivially-small
// caller (e.g. a one-instr thunk `return abs(n);`) absorb one or two small
// callees that would otherwise be blocked by the strict multiplicative bound.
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
  asValueId,
  flatMapArray,
  forEachInstrDeep,
  forEachNestedBuffer,
  mapArray,
  mapDirectUses,
  mapNestedBuffers,
  type IrBranch,
  type IrFunction,
  type IrInstr,
  type IrInstrCall,
  type IrModule,
  type IrSiteId,
  type IrSlotDef,
  type IrTerminator,
  type IrValueId,
} from "../nodes.js";
import { isLoop, suspendsFunction } from "../core/node-questions.js";
import { isNumberBox } from "../analysis/number-homes.js";
import type { AllocSiteRegistry } from "../alloc-registry.js";
import { hasCountedStringAppend } from "../strings/counted-string-append-provenance.js";
import type { IrUnitId } from "../identity.js";
import { forkAllocInInstr, retireAllocsIn } from "./alloc-discipline.js";
import { planInlineCfg } from "../analysis/inline-cfg.js";
import { directInlinePredicates } from "../analysis/prepared-return-facts.js";
import {
  isIntegerPredicate,
  type InlinePredicateFold,
  type IntegerTarget,
} from "../analysis/prepared-integer-contexts.js";
import type { preparedCallPlan } from "../analysis/prepared-call-plan.js";

/** Preserve truthful source frames only where the removed call supplies one. */
function inlineSourceSite(
  site: IrSiteId | undefined,
  callSite: IrSiteId | undefined,
  ownerUnitId: IrUnitId,
): IrSiteId | undefined {
  const origin = site?.origin;
  if (!origin) return site;
  if (origin.kind === "source") {
    const callOrigin = callSite?.origin;
    if (callOrigin?.kind !== "source") return site;
    return {
      ...site,
      line: site.line!,
      column: site.column!,
      origin: {
        ...origin,
        inlinedAt: [...(origin.inlinedAt ?? []), callOrigin.point, ...(callOrigin.inlinedAt ?? [])],
      },
    };
  }
  return "ownerUnitId" in origin ? { origin: { ...origin, ownerUnitId } } : site;
}

/** Fresh inline allocations share the copied instruction's enriched site. */
function forkInlineAllocation(instr: IrInstr, registry: AllocSiteRegistry | undefined): IrInstr {
  if (!instr.site?.origin || !registry || instr.alloc === undefined) return forkAllocInInstr(instr, registry);
  const allocation = registry.resolve(instr.alloc);
  if (allocation === null) return instr;
  return { ...instr, alloc: registry.fresh(allocation.kind, allocation.type, instr.site) };
}

const MAX_CALLEE_INSTRS = 10;
const CALLER_SIZE_BUDGET_MULTIPLIER = 4;
const MAX_PROFILED_CALLEE_INSTRS = 144;
const MAX_PROFILED_CALLER_GROWTH = 320;
const MAX_PROFILED_PROGRAM_GROWTH = 2200;
const MIN_PROFILED_HITS = 64;
// Require enough observed uses to amortize duplicating a body into a structured caller.
// Low-density inlining can displace the backend's specialized receiver calls.
const MIN_STRUCTURED_HITS_PER_COST = 16;

interface InlineBody {
  readonly instrs: readonly IrInstr[];
  readonly returnValue: IrValueId;
  /** Everything but constants, which become operands. */
  readonly operations: number;
  /** The instructions of a copy, constants included. */
  readonly size: number;
  readonly hasPredicate: boolean;
}

export interface InlineOptions {
  /** Copies callees of several blocks too. */
  readonly cfg?: boolean;
  readonly integerPredicates?: boolean;
  /** The unit whose calls in structured callers the backend looks for. */
  readonly sharedReadBase?: IrUnitId;
  readonly hotCalls?: ReturnType<typeof preparedCallPlan>;
}

/**
 * Inline small, non-recursive callees across the module.
 * Returns the same `IrModule` reference when no function changes.
 */
export function inlineSmall(mod: IrModule, registry?: AllocSiteRegistry, options: InlineOptions = {}): IrModule {
  const byUnitId = new Map<IrUnitId, IrFunction>();
  for (const fn of mod.functions) {
    if (byUnitId.has(fn.unitId)) {
      throw new Error(`inlineSmall: duplicate IR function unit '${fn.unitId}'`);
    }
    byUnitId.set(fn.unitId, fn);
  }

  const targets = options.integerPredicates && !options.hotCalls ? new Map<IrInstrCall, IntegerTarget>() : undefined;
  const { edges, callSiteCounts: localUnitCallSiteCounts } = collectLocalUnitCalls(mod, byUnitId, targets);
  const predicates = options.hotCalls?.inlinePredicates ?? (targets && directInlinePredicates(targets));
  const recursiveSet = computeRecursiveSet(edges);
  const externalCapabilityBoundaryUnits = computeExternalCapabilityBoundaryUnits(mod);
  const provenanceBearingUnitIds = new Set(mod.functions.filter(hasCountedStringAppend).map((fn) => fn.unitId));

  const bodiesUpTo = (limit: number) => {
    const bodies = new Map<IrUnitId, InlineBody | undefined>();
    return (callee: IrFunction): InlineBody | undefined => {
      if (!bodies.has(callee.unitId))
        bodies.set(
          callee.unitId,
          inlineBody(
            callee,
            recursiveSet,
            localUnitCallSiteCounts,
            externalCapabilityBoundaryUnits,
            provenanceBearingUnitIds,
            limit,
            options.cfg,
          ),
        );
      return bodies.get(callee.unitId);
    };
  };
  const smallBody = bodiesUpTo(MAX_CALLEE_INSTRS);
  const largeBody = bodiesUpTo(MAX_PROFILED_CALLEE_INSTRS);
  const hotCalls = options.hotCalls
    ? selectHotCalls(options.hotCalls, largeBody, provenanceBearingUnitIds, options.sharedReadBase)
    : new Set<IrInstr>();
  const sites: InlineSites = {
    isHot: (call) => hotCalls.has(call),
    bodyOf: (call, callee) => (hotCalls.has(call) ? largeBody : smallBody)(callee),
    foldOf: (caller, call, callee) => predicates?.(caller, call, callee),
  };

  const replacedCalls: IrInstrCall[] = [];
  const functions = mapArray(mod.functions, (fn) =>
    // Moving a provenance-bearing repeat across terminal owners requires an explicit ownership-transfer receipt. Until
    // that exists, inline neither from nor into such a function.
    provenanceBearingUnitIds.has(fn.unitId)
      ? fn
      : inlineIntoFunction(fn, recursiveSet.has(fn.unitId), byUnitId, sites, replacedCalls, registry),
  );
  // Only now: a function whose call a copy replaced is itself copied with that call, and the copy forks its site.
  for (const call of replacedCalls) retireAllocsIn(call, registry);
  return functions === mod.functions ? mod : { functions };
}

/** The calls of a profile whose larger callees are worth a copy. `inlineCall` asks no other budget for them. */
function selectHotCalls(
  plan: ReturnType<typeof preparedCallPlan>,
  bodyOf: (callee: IrFunction) => InlineBody | undefined,
  provenanceBearingUnitIds: ReadonlySet<IrUnitId>,
  sharedReadBase: IrUnitId | undefined,
): ReadonlySet<IrInstr> {
  const selected = new Set<IrInstr>();
  const callers = new Map<IrFunction, ReturnType<typeof callPlaces> & { growth: number }>();
  let remaining = MAX_PROFILED_PROGRAM_GROWTH;
  for (const { kind, caller, call, target, heat, cost } of plan.candidates) {
    if (kind !== "unit" || heat < MIN_PROFILED_HITS || cost > remaining) continue;
    if (provenanceBearingUnitIds.has(caller.unitId)) continue;
    let places = callers.get(caller);
    if (!places) callers.set(caller, (places = { ...callPlaces(caller), growth: 0 }));
    if (places.growth + cost > MAX_PROFILED_CALLER_GROWTH) continue;
    const body = bodyOf(target);
    if (!body || body.operations <= MAX_CALLEE_INSTRS || !canCopy(target, places.repeated.has(call))) continue;
    if (places.structured && (target.unitId === sharedReadBase || heat < MIN_STRUCTURED_HITS_PER_COST * cost)) continue;
    selected.add(call);
    places.growth += cost;
    remaining -= cost;
  }
  return selected;
}

/** Whether `fn` has a loop, a branch or a `try`, and its calls that can run more than once in one call of it. */
function callPlaces(fn: IrFunction): { readonly structured: boolean; readonly repeated: ReadonlySet<IrInstr> } {
  const repeated = new Set<IrInstr>();
  let structured = false;
  const visit = (buffer: readonly IrInstr[], repeats: boolean): void => {
    for (const instr of buffer) {
      if (repeats && instr.kind === "call") repeated.add(instr);
      forEachNestedBuffer(instr, (nested) => {
        structured = true;
        visit(nested, repeats || isLoop(instr));
      });
    }
  };
  for (const { instrs } of fn.blocks) visit(instrs, false);
  return { structured, repeated };
}

/** A slot starts out as zero in every call, but only once in a copy that runs again. */
function canCopy(callee: IrFunction, repeats: boolean): boolean {
  return !repeats || !callee.slots?.length;
}

// ---------------------------------------------------------------------------
// Per-function inlining
// ---------------------------------------------------------------------------

/** What the module knows about a call, by the instruction the caller had before the pass. */
interface InlineSites {
  readonly isHot: (call: IrInstr) => boolean;
  readonly bodyOf: (call: IrInstr, callee: IrFunction) => InlineBody | undefined;
  readonly foldOf: (caller: IrFunction, call: IrInstrCall, callee: IrFunction) => InlinePredicateFold | undefined;
}

function inlineIntoFunction(
  caller: IrFunction,
  isRecursive: boolean,
  byUnitId: ReadonlyMap<IrUnitId, IrFunction>,
  sites: InlineSites,
  replacedCalls: IrInstrCall[],
  registry?: AllocSiteRegistry,
): IrFunction {
  const originalSize = countInstrs(caller);
  const budget = Math.max(CALLER_SIZE_BUDGET_MULTIPLIER * originalSize, originalSize + 2 * MAX_CALLEE_INSTRS);
  let currentSize = originalSize;
  let nextValueId = caller.valueCount;
  // #6921 — the caller's slot table grows by one fresh copy of the callee's
  // slots per inlined site (see `appendCalleeSlots`). Appending is
  // index-stable: lowering maps slot N to local `params + ssaLocals + N`.
  const callerSlots: IrSlotDef[] = [...(caller.slots ?? [])];

  // The result of each inlined call → the value its copy returns, so every
  // later instruction / terminator uses the inlined value transparently.
  //
  // #3213 — this MUST be function-scoped, not per-block or per-buffer. An
  // inlined call's result can be used in a later block, or in a buffer nested
  // behind it. Blocks are visited in definition/dominance order (from-ast
  // emits reducible, forward-only CFGs — loops are declarative instrs, not
  // br_if back-edges) and buffers in evaluation order, so a call's rename is
  // always recorded before its consumers are processed; SSA ids are unique in
  // a function, so a rename only ever repoints its own def's uses.
  const callerRename = new Map<IrValueId, IrValueId>();

  /** The copy that takes the place of `call`, or `undefined` where it stays a call. `original` has its old operands. */
  const inlineCall = (call: IrInstrCall, original: IrInstrCall, repeats: boolean): readonly IrInstr[] | undefined => {
    const { binding } = call.target;
    const callee = binding.kind === "unit" ? byUnitId.get(binding.unitId) : undefined;
    const body = callee && sites.bodyOf(original, callee);
    if (!body || (!sites.isHot(original) && currentSize + body.size > budget)) return undefined;
    // An arity mismatch would be a bug upstream.
    if (call.args.length !== callee.params.length) return undefined;
    if (!canCopy(callee, repeats)) return undefined;
    // After every other bailout, so a rejected site leaves the table untouched.
    const slotOffset = appendCalleeSlots(callee, callerSlots);
    if (slotOffset === null) return undefined;

    // Params become the call's args, and every result gets a fresh caller-scope id.
    const calleeRename = new Map(callee.params.map(({ value }, index) => [value, call.args[index]!]));
    for (const instr of body.instrs) {
      forEachInstrDeep(instr, ({ result }) => {
        if (result !== null) calleeRename.set(result, asValueId(nextValueId++));
      });
    }
    if (call.result !== null) callerRename.set(call.result, mapId(calleeRename, body.returnValue));
    replacedCalls.push(call);
    currentSize += body.size;
    const fold = body.hasPredicate ? sites.foldOf(caller, original, callee) : undefined;
    return body.instrs.map((instr) =>
      finishInlineClone(
        renameInstrOperands(instr, calleeRename),
        calleeRename,
        slotOffset,
        call.site,
        caller.unitId,
        registry,
        fold,
      ),
    );
  };

  const expand = (buffer: readonly IrInstr[], place: Place): readonly IrInstr[] => {
    const keepsCalls = buffer.some(({ kind }) => kind === "throw") || (place === "arm" && isRecursive);
    return flatMapArray(buffer, (instr) => {
      const innerPlace = place === "loop" || isLoop(instr) ? "loop" : "arm";
      const nested = mapNestedBuffers(instr, (inner) => expand(inner, innerPlace));
      // After the buffers: a loop's condition and the arm values of an `if` are defined in them.
      const renamed = renameDirectOperands(nested, callerRename);
      if (instr.kind !== "call" || renamed.kind !== "call" || (keepsCalls && !sites.isHot(instr))) return renamed;
      return inlineCall(renamed, instr, place === "loop") ?? renamed;
    });
  };

  const blocks = mapArray(caller.blocks, (block) => {
    const instrs = expand(block.instrs, "block");
    const terminator = renameTerminatorOperands(block.terminator, callerRename);
    return instrs === block.instrs && terminator === block.terminator ? block : { ...block, instrs, terminator };
  });
  if (blocks === caller.blocks) return caller;
  return {
    ...caller,
    blocks,
    valueCount: nextValueId,
    ...(callerSlots.length > 0 ? { slots: callerSlots } : {}),
  };
}

/** Where a buffer stands: `loop` if it can run more than once in one call of the function, however deep. */
type Place = "block" | "arm" | "loop";

/**
 * #6921 — append one fresh copy of `callee.slots` to `callerSlots` and return
 * the offset to add to every spliced slot index, or `null` when the callee's
 * slot table is not dense (`index === position`, which
 * `IrFunctionBuilder.declareSlot` guarantees) — the site then stays a call and
 * nothing is appended. Each inlined copy gets its own slots, mirroring the
 * fresh SSA ids: two inlined copies must never share mutable state, and
 * without the remap the callee's slot 0 aliased the caller's slot 0.
 */
function appendCalleeSlots(callee: IrFunction, callerSlots: IrSlotDef[]): number | null {
  const defs = callee.slots ?? [];
  if (defs.some((def, i) => def.index !== i)) return null;
  const offset = callerSlots.length;
  for (const def of defs) {
    callerSlots.push({ index: offset + def.index, name: `${callee.name}$${def.name}`, type: def.type });
  }
  return offset;
}

/** Operand rewriting already walked the arms. Finish each copied definition once. */
function finishInlineClone(
  instr: IrInstr,
  rename: ReadonlyMap<IrValueId, IrValueId>,
  slotOffset: number,
  callSite: IrSiteId | undefined,
  owner: IrUnitId,
  registry: AllocSiteRegistry | undefined,
  fold: InlinePredicateFold | undefined,
): IrInstr {
  const nested = mapNestedBuffers(fold?.(instr) ?? instr, (buffer) =>
    buffer.map((child) => finishInlineClone(child, rename, slotOffset, callSite, owner, registry, fold)),
  );
  const relocated =
    nested.kind === "slot.read" || nested.kind === "slot.write"
      ? { ...nested, slotIndex: nested.slotIndex + slotOffset }
      : nested;
  const result = relocated.result === null ? null : mapId(rename, relocated.result);
  const defined = result === relocated.result ? relocated : { ...relocated, result };
  const site = inlineSourceSite(defined.site, callSite, owner);
  return forkInlineAllocation(site === defined.site ? defined : { ...defined, site }, registry);
}

// ---------------------------------------------------------------------------
// Inlinability check
// ---------------------------------------------------------------------------

/** What a call of `callee` would become, with at most `limit` operations; `undefined` where the call has to stay. */
function inlineBody(
  callee: IrFunction,
  recursiveSet: ReadonlySet<IrUnitId>,
  localUnitCallSiteCounts: ReadonlyMap<IrUnitId, number>,
  externalCapabilityBoundaryUnits: ReadonlySet<IrUnitId>,
  provenanceBearingUnitIds: ReadonlySet<IrUnitId>,
  limit: number,
  cfg = false,
): InlineBody | undefined {
  if (
    provenanceBearingUnitIds.has(callee.unitId) ||
    recursiveSet.has(callee.unitId) ||
    callee.closureSubtype !== undefined ||
    callee.asyncRuntime !== undefined ||
    // (#8781) A function that runs in its operand's realm is called there, never copied into a caller's realm.
    callee.realmOfParameter !== undefined ||
    suspendsFunction(callee)
  )
    return;
  // Import/capability boundaries stay shared across multiple local call sites.
  if ((localUnitCallSiteCounts.get(callee.unitId) ?? 0) > 1 && externalCapabilityBoundaryUnits.has(callee.unitId))
    return;
  const body = straightBody(callee) ?? (cfg ? planInlineCfg(callee, limit, renameInstrOperands) : undefined);
  if (!body) return;
  const isFree = freeOperations();
  let operations = 0;
  let size = 0;
  let supported = true;
  let hasPredicate = false;
  for (const instr of body.instrs) {
    forEachInstrDeep(instr, (nested) => {
      size++;
      if (!isFree(nested)) operations++;
      supported &&= inlineInstructionSupported(nested);
      hasPredicate ||= isIntegerPredicate(nested);
    });
    if (!supported || operations > limit) return;
  }
  return { ...body, operations, size, hasPredicate };
}

/** Asked for each instruction of a body in order: whether the limit leaves it out, as a constant or as the choice between numbers and a call. */
function freeOperations(): (instr: IrInstr) => boolean {
  const constants = new Set<IrValueId>();
  const numberTests = new Set<IrValueId>();
  return (instr) => {
    if (instr.kind === "const" || (isNumberBox(instr) && constants.has(instr.args[0]!))) {
      constants.add(instr.result!);
      return true;
    }
    if (instr.kind === "intrinsic" && instr.id === "js.value.is_number") numberTests.add(instr.result!);
    return (
      instr.kind === "if" && numberTests.has(instr.cond) && instr.else.length === 1 && instr.else[0]!.kind === "call"
    );
  };
}

/** The body of a function of one block that returns one value. */
function straightBody({
  blocks: [block, ...others],
}: IrFunction): Pick<InlineBody, "instrs" | "returnValue"> | undefined {
  if (!block || others.length || block.terminator.kind !== "return") return;
  const [returnValue, ...more] = block.terminator.values;
  return returnValue === undefined || more.length ? undefined : { instrs: block.instrs, returnValue };
}

function inlineInstructionSupported(instr: IrInstr): boolean {
  switch (instr.kind) {
    case "if":
    case "if.stmt":
      return true;
    // These instructions carry callee-relative control, slots, or backend state.
    case "raw.wasm":
    case "closure.cap":
    case "forof.vec":
    case "forof.iter":
    case "forof.string":
    case "try":
    case "while.loop":
    case "for.loop":
    case "br.label":
    case "labeled.block":
    case "switch":
    case "early.return":
      return false;
    default:
      return !instr.kind.startsWith("gen.");
  }
}

/** The call graph and fan-out count use the same local unit bindings, at every depth. */
function collectLocalUnitCalls(
  mod: IrModule,
  byUnitId: ReadonlyMap<IrUnitId, IrFunction>,
  integerTargets?: Map<IrInstrCall, IntegerTarget>,
) {
  const edges = new Map<IrUnitId, Set<IrUnitId>>();
  const callSiteCounts = new Map<IrUnitId, number>();
  for (const fn of mod.functions) {
    const targets = new Set<IrUnitId>();
    for (const block of fn.blocks) {
      for (const instr of block.instrs) {
        forEachInstrDeep(instr, (nested) => {
          if (nested.kind !== "call") return;
          const binding = nested.target.binding;
          if (binding.kind !== "unit" || !byUnitId.has(binding.unitId)) return;
          targets.add(binding.unitId);
          integerTargets?.set(nested, { kind: "unit", target: byUnitId.get(binding.unitId)!, args: nested.args });
          callSiteCounts.set(binding.unitId, (callSiteCounts.get(binding.unitId) ?? 0) + 1);
        });
      }
    }
    edges.set(fn.unitId, targets);
  }
  return { edges, callSiteCounts };
}

/** Exact units whose bodies contain an external capability boundary. */
function computeExternalCapabilityBoundaryUnits(mod: IrModule): Set<IrUnitId> {
  const units = new Set<IrUnitId>();
  for (const fn of mod.functions) {
    let found = false;
    for (const block of fn.blocks) {
      for (const instr of block.instrs) {
        forEachInstrDeep(instr, (nested) => {
          if (isExternalCapabilityBoundary(nested)) found = true;
        });
        if (found) break;
      }
      if (found) break;
    }
    if (found) units.add(fn.unitId);
  }
  return units;
}

function isExternalCapabilityBoundary(instr: IrInstr): boolean {
  if (instr.kind.startsWith("extern.")) return true;
  return instr.kind === "call" && instr.target.binding.kind === "import";
}

// ---------------------------------------------------------------------------
// Recursion detection (transitive closure over the local call graph)
// ---------------------------------------------------------------------------

/**
 * Return the set of function identities that are part of any call cycle
 * (including direct self-recursion) within the IR module. Only exact unit
 * bindings to locally-visible callees count — imports and providers do not
 * enter the graph even when their compatibility label matches a local unit.
 */
function computeRecursiveSet(edges: ReadonlyMap<IrUnitId, ReadonlySet<IrUnitId>>): Set<IrUnitId> {
  const recursive = new Set<IrUnitId>();
  for (const unitId of edges.keys()) {
    if (reachesSelf(unitId, edges)) recursive.add(unitId);
  }
  return recursive;
}

function reachesSelf(start: IrUnitId, edges: ReadonlyMap<IrUnitId, ReadonlySet<IrUnitId>>): boolean {
  const visited = new Set<IrUnitId>();
  const stack: IrUnitId[] = [];
  const seed = edges.get(start);
  if (seed) for (const n of seed) stack.push(n);
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === start) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const next = edges.get(cur);
    if (next) for (const n of next) stack.push(n);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Value-id remapping helpers
// ---------------------------------------------------------------------------

function countInstrs(fn: IrFunction): number {
  let count = 0;
  for (const { instrs } of fn.blocks) for (const instr of instrs) forEachInstrDeep(instr, () => count++);
  return count;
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
  if (rename.size === 0) return t;
  switch (t.kind) {
    case "return": {
      const values = mapArray(t.values, (value) => mapId(rename, value));
      return values === t.values ? t : { ...t, values };
    }
    case "br": {
      const b = renameBranchOperands(t.branch, rename);
      if (b === t.branch) return t;
      return { ...t, branch: b };
    }
    case "br_if": {
      const c = mapId(rename, t.condition);
      const tt = renameBranchOperands(t.ifTrue, rename);
      const ff = renameBranchOperands(t.ifFalse, rename);
      if (c === t.condition && tt === t.ifTrue && ff === t.ifFalse) return t;
      return { ...t, condition: c, ifTrue: tt, ifFalse: ff };
    }
    case "unreachable":
      return t;
  }
}

function renameBranchOperands(br: IrBranch, rename: ReadonlyMap<IrValueId, IrValueId>): IrBranch {
  const args = mapArray(br.args, (arg) => mapId(rename, arg));
  return args === br.args ? br : { ...br, args };
}
