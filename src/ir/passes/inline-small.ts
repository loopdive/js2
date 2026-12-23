// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// IR-to-IR inlining of small, non-recursive callees — spec #1167b.
//
// Inlining runs after hygiene and before lowering. Prepared IR can also
// structure small branch and return regions before splicing them.
//
// Eligible bodies return exactly one value and contain no callee-relative
// control, raw Wasm, or unsupported runtime state. An external capability
// boundary remains shared when there is more than one local call site.
//
// Flat callers rename later uses of the returned value. In a structured
// caller, a profiled call instead lends its result id to the returning
// definition. This preserves existing uses in branches and loop buffers.
// Both paths substitute arguments and give other definitions fresh ids.
//
// ## Size budget
//
// To avoid runaway code growth, a single caller will not grow beyond
// `max(4× original, original + 2× MAX_CALLEE_INSTRS)` instructions across
// all inline decisions. The floor lets a trivially-small caller (e.g. a
// one-instr thunk `return abs(n);`) absorb one or two small callees that
// would otherwise be blocked by the strict multiplicative bound.
//
// ## Post-conditions
//
// - `verifyIrFunction` returns zero errors on every modified function.
// - `valueCount` reflects the new high-water mark (old count + freshly
//   allocated inlined-value ids).
// - `blocks.length` is unchanged (we only splice into existing blocks;
//   structured callees produce no new caller blocks).
//
// The caller (`integration.ts`) re-runs `constantFold` + `deadCode` on every
// modified function afterwards so the inlined constants / unused args get
// cleaned up before lowering.

import {
  asValueId,
  forEachInstrDeep,
  forEachNestedBuffer,
  mapNestedBuffers,
  type IrBlock,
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
import type { AllocSiteRegistry } from "../alloc-registry.js";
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
// Require enough observed uses to amortize duplicating a structured body.
// Low-density inlining can displace the backend's specialized receiver calls.
const MIN_STRUCTURED_HITS_PER_COST = 16;

function canRewriteCaller(fn: IrFunction) {
  for (const block of fn.blocks) {
    for (const instr of block.instrs) {
      let hasNested = false;
      forEachNestedBuffer(instr, () => {
        hasNested = true;
      });
      if (hasNested) return false;
    }
  }
  return true;
}

function hasCountedStringAppendProvenance(fn: IrFunction): boolean {
  const buffers = [
    ...fn.blocks.map((block) => block.instrs),
    ...(fn.asyncPlan?.states.map((state) => state.body) ?? []),
    ...(fn.asyncRuntime?.states.map((state) => state.body) ?? []),
  ];
  for (const buffer of buffers) {
    for (const instr of buffer) {
      let found = false;
      forEachInstrDeep(instr, (nested) => {
        found ||= nested.kind === "string.repeat" && nested.countedStringAppendSite !== undefined;
      });
      if (found) return true;
    }
  }
  return false;
}

interface InlineBody {
  readonly instrs: readonly IrInstr[];
  readonly returnValue: IrValueId;
  readonly size: number;
  readonly hasPredicate: boolean;
}

/** Inline small, non-recursive exact calls. */
export function inlineSmall(
  mod: IrModule,
  registry?: AllocSiteRegistry,
  options?: {
    readonly cfg?: boolean;
    readonly integerPredicates?: boolean;
    readonly sharedReadBase?: IrUnitId;
    readonly hotCalls?: ReturnType<typeof preparedCallPlan>;
  },
): IrModule {
  const byUnitId = new Map<IrUnitId, IrFunction>();
  for (const fn of mod.functions) {
    if (byUnitId.has(fn.unitId)) {
      throw new Error(`inlineSmall: duplicate IR function unit '${fn.unitId}'`);
    }
    byUnitId.set(fn.unitId, fn);
  }

  const targets = options?.integerPredicates && !options.hotCalls ? new Map<IrInstrCall, IntegerTarget>() : undefined;
  const { edges, callSiteCounts: localUnitCallSiteCounts } = collectLocalUnitCalls(mod, byUnitId, targets);
  const predicates = options?.hotCalls?.inlinePredicates ?? (targets && directInlinePredicates(targets));
  const recursiveSet = computeRecursiveSet(edges);
  const externalCapabilityBoundaryUnits = computeExternalCapabilityBoundaryUnits(mod);
  const provenanceBearingUnitIds = new Set(
    mod.functions.filter(hasCountedStringAppendProvenance).map((fn) => fn.unitId),
  );

  const inlineBodies = new Map<IrUnitId, InlineBody | null>();
  const largeBodies = new Map<IrUnitId, InlineBody | null>();
  const getInlineBody = (callee: IrFunction, hot = false): InlineBody | null => {
    const cache = hot ? largeBodies : inlineBodies;
    const cached = cache.get(callee.unitId);
    if (cached !== undefined) return cached;
    const body =
      inlineBody(
        callee,
        recursiveSet,
        localUnitCallSiteCounts,
        externalCapabilityBoundaryUnits,
        provenanceBearingUnitIds,
        options?.cfg,
        hot ? MAX_PROFILED_CALLEE_INSTRS : MAX_CALLEE_INSTRS,
      ) ?? null;
    cache.set(callee.unitId, body);
    return body;
  };

  const hotCalls = new Set<IrInstr>();
  const structured = new Map<IrFunction, Map<IrInstr, { target: IrFunction; body: InlineBody }>>();
  if (options?.hotCalls) {
    const callerCosts = new Map<IrFunction, number>();
    const allowed = new Map<IrFunction, boolean>();
    let remaining = MAX_PROFILED_PROGRAM_GROWTH;
    for (const edge of options.hotCalls.candidates) {
      const { caller, call, target, heat, cost } = edge;
      if (edge.kind !== "unit" || heat < 64 || cost > remaining || provenanceBearingUnitIds.has(caller.unitId))
        continue;
      const total = (callerCosts.get(caller) ?? 0) + cost;
      if (total > MAX_PROFILED_CALLER_GROWTH) continue;
      if (!allowed.has(caller)) allowed.set(caller, canRewriteCaller(caller));
      const body = getInlineBody(target, true);
      if (!body || body.size <= MAX_CALLEE_INSTRS) continue;
      if (!allowed.get(caller)) {
        if (
          target.unitId === options.sharedReadBase ||
          heat < MIN_STRUCTURED_HITS_PER_COST * cost ||
          caller.asyncPlan ||
          ("asyncRuntime" in caller && caller.asyncRuntime) ||
          target.slots?.length ||
          call.result === null ||
          body.instrs.filter((op) => op.result === body.returnValue).length !== 1
        )
          continue;
        const chosen = structured.get(caller) ?? new Map<IrInstr, { target: IrFunction; body: InlineBody }>();
        chosen.set(call, { target, body });
        structured.set(caller, chosen);
      } else hotCalls.add(call);
      callerCosts.set(caller, total);
      remaining -= cost;
    }
  }

  // Later callers clone the original bodies and still need live allocation records.
  const removed: IrInstr[] = [];
  const newFunctions: IrFunction[] = [];
  let anyChanged = false;
  for (const fn of mod.functions) {
    const chosen = structured.get(fn);
    const inlined = chosen
      ? inlineStructured(fn, chosen, removed, registry)
      : inlineIntoFunction(
          fn,
          byUnitId,
          getInlineBody,
          provenanceBearingUnitIds,
          hotCalls,
          predicates,
          removed,
          registry,
        );
    if (inlined !== fn) anyChanged = true;
    newFunctions.push(inlined);
  }
  for (const call of removed) retireAllocsIn(call, registry);
  if (!anyChanged) return mod;
  return { functions: newFunctions };
}

/** A structured caller can use the result in any nested buffer. Preserve
 * that definition in place, so no caller operand or scope needs rewriting.
 * Only slot-free bodies can be repeated in a loop without resetting storage. */
function inlineStructured(
  caller: IrFunction,
  selected: ReadonlyMap<IrInstr, { target: IrFunction; body: InlineBody }>,
  removed: IrInstr[],
  registry?: AllocSiteRegistry,
): IrFunction {
  let next = caller.valueCount;
  const visit = (buffer: readonly IrInstr[]): readonly IrInstr[] => {
    const out: IrInstr[] = [];
    let changed = false;
    for (const op of buffer) {
      const plan = selected.get(op);
      if (!plan || op.kind !== "call" || op.result === null) {
        const child = mapNestedBuffers(op, visit);
        changed ||= child !== op;
        out.push(child);
        continue;
      }
      const { target, body } = plan;
      spliceBody(out, caller.unitId, op, target, body, () => asValueId(next++), registry, 0, undefined, op.result);
      removed.push(op);
      changed = true;
    }
    return changed ? out : buffer;
  };
  const blocks = caller.blocks.map((block) => ({ ...block, instrs: visit(block.instrs) }));
  return { ...caller, blocks, valueCount: next };
}

function inlineIntoFunction(
  caller: IrFunction,
  byUnitId: ReadonlyMap<IrUnitId, IrFunction>,
  getInlineBody: (callee: IrFunction, hot: boolean) => InlineBody | null,
  provenanceBearingUnitIds: ReadonlySet<IrUnitId>,
  hotCalls: ReadonlySet<IrInstr>,
  predicates: ReturnType<typeof directInlinePredicates> | undefined,
  removed: IrInstr[],
  registry?: AllocSiteRegistry,
): IrFunction {
  // Moving a provenance-bearing repeat across terminal owners requires an
  // explicit ownership-transfer receipt. Until that exists, inline neither
  // from nor into such a function.
  if (provenanceBearingUnitIds.has(caller.unitId)) return caller;
  // Flat renaming would miss nested uses. Only inlineStructured may
  // splice these callers, preserving the original definition in place.
  if (!canRewriteCaller(caller)) return caller;

  const originalSize = countInstrs(caller);
  let nextValueId = caller.valueCount;
  // #6921 — the caller's slot table grows by one fresh copy of the callee's
  // slots per inlined site (see `appendCalleeSlots`). Appending is
  // index-stable: lowering maps slot N to local `params + ssaLocals + N`.
  const callerSlots: IrSlotDef[] = [...(caller.slots ?? [])];
  let currentSize = originalSize;
  let anyFuncChange = false;

  // callerRename collects rewrites that apply to caller-scope SSA ids
  // produced by inlined calls. Each time we inline a call, we add:
  //   callSite.result  →  renamedReturn (callee's return value post-rename)
  // so every later instruction / terminator uses the inlined value
  // transparently.
  //
  // #3213 — this MUST be function-scoped, not per-block. An inlined call's
  // result can be a CROSS-BLOCK value: `const b = pred(n); if (…) …; use b`
  // defines `b` in the entry block but uses it in the then-block and the
  // continuation. When `callerRename` was reset per block, those downstream
  // uses of `b` were never repointed to the inlined return id, leaving `b`
  // undefined → `verifyIrFunction` reported "use of SSA value before def" and
  // demoted the whole function (an IR-first hard error). Blocks are visited in
  // definition/dominance order (from-ast emits reducible, forward-only CFGs —
  // loops are declarative instrs, not br_if back-edges), so a call's rename is
  // always recorded before the blocks that consume it are processed; SSA ids
  // are globally unique, so a rename only ever repoints its own def's uses.
  const callerRename = new Map<IrValueId, IrValueId>();

  const newBlocks: IrBlock[] = [];
  for (const block of caller.blocks) {
    const newInstrs: IrInstr[] = [];
    let blockChanged = false;

    for (const instr of block.instrs) {
      // First, apply any accumulated renames to this instruction's operands.
      const rewritten = renameInstrOperands(instr, callerRename);
      if (rewritten !== instr) blockChanged = true;

      if (rewritten.kind !== "call") {
        newInstrs.push(rewritten);
        continue;
      }

      const binding = rewritten.target.binding;
      const callee = binding.kind === "unit" ? byUnitId.get(binding.unitId) : undefined;
      const hot = hotCalls.has(instr);
      const body = callee ? getInlineBody(callee, hot) : null;
      if (!callee || !body) {
        newInstrs.push(rewritten);
        continue;
      }

      const budget = Math.max(CALLER_SIZE_BUDGET_MULTIPLIER * originalSize, originalSize + 2 * MAX_CALLEE_INSTRS);
      if (!hot && currentSize + body.size > budget) {
        newInstrs.push(rewritten);
        continue;
      }

      if (rewritten.args.length !== callee.params.length) {
        // Arity mismatch would be a bug upstream — bail out safely rather
        // than emit malformed IR.
        newInstrs.push(rewritten);
        continue;
      }
      // #6921 — callee slot ops address the CALLEE's slot table. Give this
      // site its own fresh copy of those slots (after every other bailout,
      // so a rejected site leaves the table untouched).
      const slotOffset = appendCalleeSlots(callee, callerSlots);
      if (slotOffset === null) {
        newInstrs.push(rewritten);
        continue;
      }
      const fold = body.hasPredicate && instr.kind === "call" ? predicates?.(caller, instr, callee) : undefined;
      const renamedReturn = spliceBody(
        newInstrs,
        caller.unitId,
        rewritten,
        callee,
        body,
        () => asValueId(nextValueId++),
        registry,
        slotOffset,
        fold,
      );
      if (rewritten.result !== null) {
        callerRename.set(rewritten.result, renamedReturn);
      }

      removed.push(rewritten);

      currentSize += body.size;
      blockChanged = true;
      anyFuncChange = true;
    }

    const newTerm = renameTerminatorOperands(block.terminator, callerRename);
    if (newTerm !== block.terminator) blockChanged = true;

    if (!blockChanged) {
      newBlocks.push(block);
    } else {
      newBlocks.push({
        id: block.id,
        blockArgs: block.blockArgs,
        blockArgTypes: block.blockArgTypes,
        instrs: newInstrs,
        terminator: newTerm,
      });
    }
  }

  if (!anyFuncChange) return caller;
  return {
    ...caller,
    blocks: newBlocks,
    valueCount: nextValueId,
    ...(callerSlots.length > 0 ? { slots: callerSlots } : {}),
  };
}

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

/** Exact arity is checked by preparedCallPlan for structured sites and by
 * inlineIntoFunction for flat sites. Both paths clone the same callee scope. */
function spliceBody(
  output: IrInstr[],
  owner: IrUnitId,
  call: IrInstrCall,
  target: IrFunction,
  body: InlineBody,
  fresh: () => IrValueId,
  registry: AllocSiteRegistry | undefined,
  offset: number,
  fold: InlinePredicateFold | undefined,
  result?: IrValueId,
): IrValueId {
  const ids = new Map<IrValueId, IrValueId>();
  target.params.forEach((p, i) => ids.set(p.value, call.args[i]!));
  for (const inst of body.instrs) {
    forEachInstrDeep(inst, (def) => {
      if (def.result !== null)
        ids.set(def.result, result !== undefined && def.result === body.returnValue ? result : fresh());
    });
  }
  for (const inst of body.instrs)
    output.push(finishInlineClone(renameInstrOperands(inst, ids), ids, offset, call.site, owner, registry, fold));
  return mapId(ids, body.returnValue);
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

function inlineBody(
  callee: IrFunction,
  recursiveSet: ReadonlySet<IrUnitId>,
  localUnitCallSiteCounts: ReadonlyMap<IrUnitId, number>,
  externalCapabilityBoundaryUnits: ReadonlySet<IrUnitId>,
  provenanceBearingUnitIds: ReadonlySet<IrUnitId>,
  cfg = false,
  limit = MAX_CALLEE_INSTRS,
): InlineBody | undefined {
  if (
    provenanceBearingUnitIds.has(callee.unitId) ||
    recursiveSet.has(callee.unitId) ||
    callee.generatorBufferSlot !== undefined ||
    callee.closureSubtype !== undefined ||
    callee.asyncPlan !== undefined ||
    callee.asyncRuntime !== undefined ||
    (callee.funcKind ?? "regular") !== "regular"
  )
    return;
  // Import/capability boundaries stay shared across multiple local call sites.
  if ((localUnitCallSiteCounts.get(callee.unitId) ?? 0) > 1 && externalCapabilityBoundaryUnits.has(callee.unitId))
    return;
  const entry = callee.blocks[0];
  if (!entry || entry.instrs.length > limit) return;
  const term = entry.terminator;
  const body =
    callee.blocks.length === 1
      ? term.kind === "return" && term.values.length === 1
        ? { instrs: entry.instrs, returnValue: term.values[0]! }
        : undefined
      : cfg
        ? planInlineCfg(callee, limit, renameInstrOperands)
        : undefined;
  if (!body) return;
  let size = 0;
  let supported = true,
    hasPredicate = false;
  for (const instr of body.instrs) {
    forEachInstrDeep(instr, (nested) => {
      size++;
      supported &&= inlineInstructionSupported(nested);
      hasPredicate ||= isIntegerPredicate(nested);
    });
    if (!supported || size > limit) return;
  }
  return { ...body, size, hasPredicate };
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

/**
 * The call graph and fan-out count use the same local unit bindings. Calls
 * in nested buffers count even when the pass cannot rewrite their sites.
 */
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
          if (integerTargets)
            integerTargets.set(nested, { kind: "unit", target: byUnitId.get(binding.unitId)!, args: nested.args });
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
  let n = 0;
  for (const b of fn.blocks) n += b.instrs.length;
  return n;
}

function mapId(rename: ReadonlyMap<IrValueId, IrValueId>, v: IrValueId): IrValueId {
  return rename.get(v) ?? v;
}

function mapIds(rename: ReadonlyMap<IrValueId, IrValueId>, ids: readonly IrValueId[]): readonly IrValueId[] {
  let next: IrValueId[] | undefined;
  for (const [i, id] of ids.entries()) {
    const mapped = mapId(rename, id);
    if (mapped !== id) (next ??= ids.slice())[i] = mapped;
  }
  return next ?? ids;
}

/**
 * Rewrite operand IDs in an instruction. Does NOT touch `result` — reserved
 * for caller-scope renames (where we only redirect uses, not definitions).
 */
export function renameInstrOperands(inst: IrInstr, rename: ReadonlyMap<IrValueId, IrValueId>): IrInstr {
  if (rename.size === 0) return inst;
  return mapNestedBuffers(renameDirectOperands(inst, rename), (buffer) => {
    const next = buffer.map((child) => renameInstrOperands(child, rename));
    return next.every((child, i) => child === buffer[i]) ? buffer : next;
  });
}

/** For passes which already descend into buffers under their own scopes. */
export function renameDirectOperands(inst: IrInstr, rename: ReadonlyMap<IrValueId, IrValueId>): IrInstr {
  if (rename.size === 0) return inst;
  switch (inst.kind) {
    case "const":
    case "global.get":
    case "raw.wasm":
    case "dyn.arguments_length":
    case "dyn.current_this":
    case "dyn.global_object":
    case "dyn.publish_argc":
    case "string.const":
    case "dyn.undefined":
    case "slot.read":
    case "gen.epilogue":
    case "try":
    case "labeled.block":
    case "extern.regex":
    case "br.label":
      return inst;
    case "global.set":
    case "dyn.instanceof_fn":
    case "box":
    case "unbox":
    case "tag.test":
    case "dyn.truthy":
    case "dyn.typeof":
    case "dyn.to_string":
    case "dyn.json_stringify":
    case "dyn.object_tag":
    case "dyn.string_carrier":
    case "dyn.to_number":
    case "string.len":
    case "fnctor.get":
    case "object.get":
    case "refcell.new":
    case "class.get":
    case "class.instanceof":
    case "slot.write":
    case "coerce.to_externref":
    case "coerce.from_externref":
    case "gen.push":
    case "gen.setReturn":
    case "throw":
    case "async.return": {
      const value = mapId(rename, inst.value);
      return value === inst.value ? inst : { ...inst, value };
    }
    case "call":
    case "intrinsic":
    case "class.new":
    case "class.static_call":
    case "extern.new": {
      const args = mapIds(rename, inst.args);
      return args === inst.args ? inst : { ...inst, args };
    }
    case "binary":
    case "dyn.eq":
    case "string.concat":
    case "string.eq": {
      const lhs = mapId(rename, inst.lhs);
      const rhs = mapId(rename, inst.rhs);
      return lhs === inst.lhs && rhs === inst.rhs ? inst : { ...inst, lhs, rhs };
    }
    case "unary": {
      const rand = mapId(rename, inst.rand);
      return rand === inst.rand ? inst : { ...inst, rand };
    }
    case "select": {
      const condition = mapId(rename, inst.condition);
      const whenTrue = mapId(rename, inst.whenTrue);
      const whenFalse = mapId(rename, inst.whenFalse);
      return condition === inst.condition && whenTrue === inst.whenTrue && whenFalse === inst.whenFalse
        ? inst
        : { ...inst, condition, whenTrue, whenFalse };
    }
    case "if": {
      const cond = mapId(rename, inst.cond);
      const thenValue = mapId(rename, inst.thenValue);
      const elseValue = mapId(rename, inst.elseValue);
      return cond === inst.cond && thenValue === inst.thenValue && elseValue === inst.elseValue
        ? inst
        : { ...inst, cond, thenValue, elseValue };
    }
    case "if.stmt": {
      const cond = mapId(rename, inst.cond);
      return cond === inst.cond ? inst : { ...inst, cond };
    }
    case "while.loop":
    case "for.loop": {
      const condValue = mapId(rename, inst.condValue);
      return condValue === inst.condValue ? inst : { ...inst, condValue };
    }
    case "switch": {
      const disc = mapId(rename, inst.disc);
      return disc === inst.disc ? inst : { ...inst, disc };
    }
    case "dyn.instanceof": {
      const value = mapId(rename, inst.value);
      const target = mapId(rename, inst.target);
      return value === inst.value && target === inst.target ? inst : { ...inst, value, target };
    }
    case "dyn.own_property": {
      const receiver = mapId(rename, inst.receiver);
      const key = mapId(rename, inst.key);
      return receiver === inst.receiver && key === inst.key ? inst : { ...inst, receiver, key };
    }
    case "string.repeat": {
      const value = mapId(rename, inst.value);
      const count = mapId(rename, inst.count);
      return value === inst.value && count === inst.count ? inst : { ...inst, value, count };
    }
    case "dyn.member_get": {
      const recv = mapId(rename, inst.recv);
      const key = mapId(rename, inst.key);
      return recv === inst.recv && key === inst.key ? inst : { ...inst, recv, key };
    }
    case "dyn.member_set": {
      const recv = mapId(rename, inst.recv);
      const key = mapId(rename, inst.key);
      const value = mapId(rename, inst.value);
      return recv === inst.recv && key === inst.key && value === inst.value ? inst : { ...inst, recv, key, value };
    }
    case "string.char_at":
    case "string.char_code_at": {
      const value = mapId(rename, inst.value);
      const index = mapId(rename, inst.index);
      return value === inst.value && index === inst.index ? inst : { ...inst, value, index };
    }
    case "dyn.construct":
    case "closure.call": {
      const callee = mapId(rename, inst.callee);
      const args = mapIds(rename, inst.args);
      return callee === inst.callee && args === inst.args ? inst : { ...inst, callee, args };
    }
    case "fnctor.new": {
      const captureArgs = mapIds(rename, inst.captureArgs);
      const args = mapIds(rename, inst.args);
      const constructorIdentity = inst.constructorIdentity === null ? null : mapId(rename, inst.constructorIdentity);
      return captureArgs === inst.captureArgs && args === inst.args && constructorIdentity === inst.constructorIdentity
        ? inst
        : { ...inst, captureArgs, args, constructorIdentity };
    }
    case "object.new": {
      const values = mapIds(rename, inst.values);
      return values === inst.values ? inst : { ...inst, values };
    }
    case "object.set":
    case "class.set": {
      const value = mapId(rename, inst.value);
      const newValue = mapId(rename, inst.newValue);
      return value === inst.value && newValue === inst.newValue ? inst : { ...inst, value, newValue };
    }
    case "closure.new": {
      const captures = mapIds(rename, inst.captures);
      return captures === inst.captures ? inst : { ...inst, captures };
    }
    case "closure.cap": {
      const self = mapId(rename, inst.self);
      return self === inst.self ? inst : { ...inst, self };
    }
    case "refcell.get": {
      const cell = mapId(rename, inst.cell);
      return cell === inst.cell ? inst : { ...inst, cell };
    }
    case "refcell.set": {
      const cell = mapId(rename, inst.cell);
      const value = mapId(rename, inst.value);
      return cell === inst.cell && value === inst.value ? inst : { ...inst, cell, value };
    }
    case "class.call":
    case "class.super_call":
    case "extern.call": {
      const receiver = mapId(rename, inst.receiver);
      const args = mapIds(rename, inst.args);
      return receiver === inst.receiver && args === inst.args ? inst : { ...inst, receiver, args };
    }
    case "class.super_init": {
      const self = mapId(rename, inst.self);
      const args = mapIds(rename, inst.args);
      return self === inst.self && args === inst.args ? inst : { ...inst, self, args };
    }
    case "vec.len":
    case "forof.vec": {
      const vec = mapId(rename, inst.vec);
      return vec === inst.vec ? inst : { ...inst, vec };
    }
    case "vec.get": {
      const vec = mapId(rename, inst.vec);
      const index = mapId(rename, inst.index);
      return vec === inst.vec && index === inst.index ? inst : { ...inst, vec, index };
    }
    case "vec.set": {
      const vec = mapId(rename, inst.vec);
      const index = mapId(rename, inst.index);
      const newValue = mapId(rename, inst.newValue);
      return vec === inst.vec && index === inst.index && newValue === inst.newValue
        ? inst
        : { ...inst, vec, index, newValue };
    }
    case "vec.set_length": {
      const vec = mapId(rename, inst.vec);
      const length = mapId(rename, inst.length);
      return vec === inst.vec && length === inst.length ? inst : { ...inst, vec, length };
    }
    case "vec.new_fixed": {
      const elements = mapIds(rename, inst.elements);
      return elements === inst.elements ? inst : { ...inst, elements };
    }
    case "iter.new":
    case "forof.iter": {
      const iterable = mapId(rename, inst.iterable);
      return iterable === inst.iterable ? inst : { ...inst, iterable };
    }
    case "iter.next":
    case "iter.return": {
      const iter = mapId(rename, inst.iter);
      return iter === inst.iter ? inst : { ...inst, iter };
    }
    case "iter.done":
    case "iter.value": {
      const resultObj = mapId(rename, inst.resultObj);
      return resultObj === inst.resultObj ? inst : { ...inst, resultObj };
    }
    case "gen.yieldStar": {
      const inner = mapId(rename, inst.inner);
      return inner === inst.inner ? inst : { ...inst, inner };
    }
    case "forof.string": {
      const str = mapId(rename, inst.str);
      return str === inst.str ? inst : { ...inst, str };
    }
    case "extern.prop": {
      const receiver = mapId(rename, inst.receiver);
      return receiver === inst.receiver ? inst : { ...inst, receiver };
    }
    case "extern.propSet": {
      const receiver = mapId(rename, inst.receiver);
      const value = mapId(rename, inst.value);
      return receiver === inst.receiver && value === inst.value ? inst : { ...inst, receiver, value };
    }
    case "await":
    case "gen.start":
    case "gen.yield": {
      const operand = mapId(rename, inst.operand);
      return operand === inst.operand ? inst : { ...inst, operand };
    }
    case "async.throw": {
      const reason = mapId(rename, inst.reason);
      return reason === inst.reason ? inst : { ...inst, reason };
    }
    case "early.return": {
      if (inst.value === null) return inst;
      const value = mapId(rename, inst.value);
      return value === inst.value ? inst : { ...inst, value };
    }
    // (#4070) Exhaustiveness gate. The runtime arm throws rather than
    // returning `inst` unchanged: skipping the rename for an unknown kind
    // would splice callee-scope SSA ids into the caller, which is a silent
    // miscompile rather than a missed optimisation.
    default: {
      const _exhaustive: never = inst;
      void _exhaustive;
      // invariant (producer-promise): union/switch agreement, per #4035/#4502.
      throw new Error(
        `ir/inline-small: renameInstrOperands has no case for IR instruction kind ${(inst as { readonly kind: string }).kind}`,
      );
    }
  }
}

export function renameTerminatorOperands(t: IrTerminator, rename: ReadonlyMap<IrValueId, IrValueId>): IrTerminator {
  if (rename.size === 0) return t;
  switch (t.kind) {
    case "return": {
      const values = mapIds(rename, t.values);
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
  const args = mapIds(rename, br.args);
  return args === br.args ? br : { ...br, args };
}
