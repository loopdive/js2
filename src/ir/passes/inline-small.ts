// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// IR-to-IR inlining of small, non-recursive, single-block callees — spec #1167b.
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
//   - `callee.blocks.length === 1` — several blocks would have to be spliced
//     into the caller's control flow. On the Prepared path `join-returns.ts`
//     has made one block of `if (x < 0) return -x; return x;`.
//   - Sole block's terminator is `return <value>` (exactly one value).
//   - Callee is non-recursive (not part of any SCC, including self-loops).
//   - Callee body ≤ N instructions, both arms of structured branches included
//     and constants not: a constant, boxed or not, becomes an operand (N = 10 by
//     default). (#9114) Nor is the call for any other value counted where a
//     number test failed. The size budget below does count them.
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

/**
 * Inline small, non-recursive, single-block callees across the module.
 * Returns the same `IrModule` reference when no function changes.
 */
export function inlineSmall(mod: IrModule, registry?: AllocSiteRegistry): IrModule {
  const byUnitId = new Map<IrUnitId, IrFunction>();
  for (const fn of mod.functions) {
    if (byUnitId.has(fn.unitId)) {
      throw new Error(`inlineSmall: duplicate IR function unit '${fn.unitId}'`);
    }
    byUnitId.set(fn.unitId, fn);
  }

  const { edges, callSiteCounts: localUnitCallSiteCounts } = collectLocalUnitCalls(mod, byUnitId);
  const recursiveSet = computeRecursiveSet(edges);
  const externalCapabilityBoundaryUnits = computeExternalCapabilityBoundaryUnits(mod);
  const provenanceBearingUnitIds = new Set(mod.functions.filter(hasCountedStringAppend).map((fn) => fn.unitId));

  const inlineSizes = new Map<IrUnitId, number | null>();
  const getInlineSize = (callee: IrFunction): number | null => {
    const cached = inlineSizes.get(callee.unitId);
    if (cached !== undefined) return cached;
    const size =
      inlineBodySize(
        callee,
        recursiveSet,
        localUnitCallSiteCounts,
        externalCapabilityBoundaryUnits,
        provenanceBearingUnitIds,
      ) ?? null;
    inlineSizes.set(callee.unitId, size);
    return size;
  };

  const replacedCalls: IrInstrCall[] = [];
  const functions = mapArray(mod.functions, (fn) =>
    // Moving a provenance-bearing repeat across terminal owners requires an explicit ownership-transfer receipt. Until
    // that exists, inline neither from nor into such a function.
    provenanceBearingUnitIds.has(fn.unitId)
      ? fn
      : inlineIntoFunction(fn, recursiveSet.has(fn.unitId), byUnitId, getInlineSize, replacedCalls, registry),
  );
  // Only now: a function whose call a copy replaced is itself copied with that call, and the copy forks its site.
  for (const call of replacedCalls) retireAllocsIn(call, registry);
  return functions === mod.functions ? mod : { functions };
}

// ---------------------------------------------------------------------------
// Per-function inlining
// ---------------------------------------------------------------------------

function inlineIntoFunction(
  caller: IrFunction,
  isRecursive: boolean,
  byUnitId: ReadonlyMap<IrUnitId, IrFunction>,
  getInlineSize: (callee: IrFunction) => number | null,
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

  /** The copy that takes the place of `call`, or `undefined` where it stays a call. */
  const inlineCall = (call: IrInstrCall, repeats: boolean): readonly IrInstr[] | undefined => {
    const { binding } = call.target;
    const callee = binding.kind === "unit" ? byUnitId.get(binding.unitId) : undefined;
    const calleeSize = callee ? getInlineSize(callee) : null;
    if (!callee || calleeSize === null || currentSize + calleeSize > budget) return undefined;
    const { instrs, terminator } = callee.blocks[0]!;
    // Already guarded by `inlineBodySize`; an arity mismatch would be a bug upstream.
    if (terminator.kind !== "return" || call.args.length !== callee.params.length) return undefined;
    // A slot starts out as zero in every call, but only once in a copy that runs again.
    if (repeats && callee.slots?.length) return undefined;
    // After every other bailout, so a rejected site leaves the table untouched.
    const slotOffset = appendCalleeSlots(callee, callerSlots);
    if (slotOffset === null) return undefined;

    // Params become the call's args, and every result gets a fresh caller-scope id.
    const calleeRename = new Map(callee.params.map(({ value }, index) => [value, call.args[index]!]));
    for (const instr of instrs) {
      forEachInstrDeep(instr, ({ result }) => {
        if (result !== null) calleeRename.set(result, asValueId(nextValueId++));
      });
    }
    if (call.result !== null) callerRename.set(call.result, mapId(calleeRename, terminator.values[0]!));
    replacedCalls.push(call);
    currentSize += calleeSize;
    return instrs.map((instr) =>
      finishInlineClone(
        renameInstrOperands(instr, calleeRename),
        calleeRename,
        slotOffset,
        call.site,
        caller.unitId,
        registry,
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
      return (renamed.kind === "call" && !keepsCalls ? inlineCall(renamed, place === "loop") : undefined) ?? renamed;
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
): IrInstr {
  const nested = mapNestedBuffers(instr, (buffer) =>
    buffer.map((child) => finishInlineClone(child, rename, slotOffset, callSite, owner, registry)),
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

/** The size of the copy a call of `callee` would become, constants included; `undefined` where the call has to stay. */
function inlineBodySize(
  callee: IrFunction,
  recursiveSet: ReadonlySet<IrUnitId>,
  localUnitCallSiteCounts: ReadonlyMap<IrUnitId, number>,
  externalCapabilityBoundaryUnits: ReadonlySet<IrUnitId>,
  provenanceBearingUnitIds: ReadonlySet<IrUnitId>,
): number | undefined {
  if (
    callee.blocks.length !== 1 ||
    provenanceBearingUnitIds.has(callee.unitId) ||
    recursiveSet.has(callee.unitId) ||
    callee.closureSubtype !== undefined ||
    callee.asyncRuntime !== undefined ||
    suspendsFunction(callee)
  )
    return;
  // Import/capability boundaries stay shared across multiple local call sites.
  if ((localUnitCallSiteCounts.get(callee.unitId) ?? 0) > 1 && externalCapabilityBoundaryUnits.has(callee.unitId))
    return;
  const body = callee.blocks[0]!;
  if (body.terminator.kind !== "return" || body.terminator.values.length !== 1) return;
  let size = 0;
  let free = 0;
  let supported = true;
  const constants = new Set<IrValueId>();
  const numberTests = new Set<IrValueId>();
  for (const instr of body.instrs) {
    forEachInstrDeep(instr, (nested) => {
      size++;
      supported &&= inlineInstructionSupported(nested);
      if (nested.kind === "const" || (isNumberBox(nested) && constants.has(nested.args[0]!))) {
        constants.add(nested.result!);
        free++;
      } else if (nested.kind === "intrinsic" && nested.id === "js.value.is_number") numberTests.add(nested.result!);
      else if (
        nested.kind === "if" &&
        numberTests.has(nested.cond) &&
        nested.else.length === 1 &&
        nested.else[0]!.kind === "call"
      )
        free++;
    });
    if (!supported || size - free > MAX_CALLEE_INSTRS) return;
  }
  return size;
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

/** The functions of `mod` that may call themselves, directly or through others. */
export const recursiveUnits = (mod: IrModule): ReadonlySet<IrUnitId> =>
  computeRecursiveSet(collectLocalUnitCalls(mod, new Map(mod.functions.map((fn) => [fn.unitId, fn]))).edges);

/** The call graph and fan-out count use the same local unit bindings, at every depth. */
function collectLocalUnitCalls(mod: IrModule, byUnitId: ReadonlyMap<IrUnitId, IrFunction>) {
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
