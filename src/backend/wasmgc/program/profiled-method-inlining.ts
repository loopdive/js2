// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localSet as set } from "../../../runtime/wasmgc/values/emit-idioms.js";
import {
  isLocalAccess,
  rewriteChildren,
  walkChildren,
  walkInstructionDag,
} from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, InvocationContextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { InlinedGuardSite } from "./inline-guarded-methods.js";
import { MIN_TYPED_HITS, type preparedGuardedCallHeat } from "./call-target-profile.js";
import { outlineInlinedGuardMisses } from "./outline-cursor-slice-miss.js";
import {
  guardedBridge,
  remapReceiverLocals,
  rewriteReceiverBody,
  type passReceiverArguments,
} from "./receiver-arguments.js";

type Direct = NonNullable<ReturnType<typeof passReceiverArguments>>["direct"];
const MAX_PER_BODY = 1300;
const MAX_PER_CALLER = 1250;
const MAX_EXPANSION = 4300;
const MAX_SHARED_USES = 4;
const MIN_HITS = 64;
// Typed edges have already paid for the closure guard. Let very hot edges
// compete separately so they cannot evict existing small inline sites.
const MAX_TYPED_BODY = 2500;
const MAX_TYPED_PER_CALLER = 2500;
const MAX_TYPED_EXPANSION = 6000;
const MAX_COMPOSED_PER_CALLER = 1000;
const MAX_COMPOSED_EXPANSION = 1600;
const MAX_SINGLE_USE_COST = 80;
const CHEAP_SINGLE_USE = 24;
const MAX_TREE_CODE = 1600;
const MAX_TREE_LOCALS = 112;
const MAX_TREE_HELPERS = 8;
const MAX_TREE_DEPTH = 6;
const MAX_TREE_EXPANSION = 3200;
const MAX_TINY_HELPER = 64;
type DirectCall = Extract<NeutralInstr, { op: "call" | "return_call" }>;
type Helper = {
  readonly entry: number;
  readonly fn: WasmFunction<NeutralInstr>;
  readonly abi: FuncTypeDef;
  readonly inline?: NeutralInstr[];
  readonly repeat: boolean;
  readonly children: ReadonlyMap<NeutralInstr, Helper>;
};
type HelperTree = {
  readonly children: ReadonlyMap<NeutralInstr, Helper>;
  readonly cost: number;
  readonly locals: number;
};
type PhysicalTarget = (op: NeutralInstr | undefined) => number | undefined;

function zero(type: ValType): NeutralInstr | undefined {
  switch (type.kind) {
    case "i32":
      return { op: "i32.const", value: 0 };
    case "i64":
      return { op: "i64.const", value: 0n };
    case "f32":
      return { op: "f32.const", value: 0 };
    case "f64":
      return { op: "f64.const", value: 0 };
    case "eqref":
      return { op: "object.null", type: COMPARABLE_OBJECT };
    case "anyref":
      return { op: "object.null", type: -18 };
    case "externref":
      return { op: "value.null" };
    case "funcref":
      return { op: "function.null" };
    case "ref_null":
      return { op: "object.null", type: type.typeIdx };
    default:
      return;
  }
}

/** Move only function returns. Relative branches keep targeting their original labels. */
function foldReturns(ops: NeutralInstr[], depth: number, budget: { left: number }): NeutralInstr[] | undefined {
  if (depth > 100) return;
  const out: NeutralInstr[] = [];
  for (const op of ops) {
    if (--budget.left < 0) return;
    if (op.op === "return") {
      out.push({ ...op, op: "br", depth });
      continue;
    }
    if (
      op.op === "try_table" ||
      op.op === "rethrow" ||
      op.op === "return_call" ||
      op.op === "function.tail_call" ||
      op.op === "end" ||
      ("depth" in op && op.depth >= depth) ||
      (op.op === "br_table" && [op.defaultDepth, ...op.targets].some((d) => d >= depth))
    )
      return;
    let valid = true;
    const rewritten = rewriteChildren<NeutralInstr>(op, (child) => {
      const body = foldReturns(child, depth + 1, budget);
      if (!body) valid = false;
      return body ?? child;
    });
    if (!valid) return;
    out.push(rewritten);
  }
  return out;
}

/** Binaryen can erase a private one-use call, including its transitive one-use callees. */
function singleUseRisk(
  mod: PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
  target: PhysicalTarget,
) {
  type Edge = { owner: number; entry: number; op: DirectCall; repeat: boolean };
  const outgoing: Edge[][] = mod.functions.map(() => []);
  const incoming: Edge[][] = mod.functions.map(() => []);
  const calls = new Uint8Array(mod.functions.length);
  const external = new Set<number>();
  const address = (handle: number) => external.add(physicalFunctionIndex(mod, handle));
  const observeAddress = (op: NeutralInstr) => {
    if (op.op === "function.value") address(op.function);
  };
  for (const [owner, fn] of mod.functions.entries()) {
    const visits = new WeakMap<NeutralInstr[], number>();
    const pending = [{ ops: fn.body, repeat: false }];
    while (pending.length) {
      const { ops, repeat } = pending.pop()!;
      const visitsBefore = visits.get(ops) ?? 0;
      if (visitsBefore >= 2) continue;
      visits.set(ops, visitsBefore + 1);
      for (const op of ops) {
        walkChildren(op, (child) => pending.push({ ops: child, repeat: repeat || op.op === "loop" }));
        observeAddress(op);
        if (op.op !== "call" && op.op !== "return_call") continue;
        const entry = target(op);
        if (entry === undefined || !mod.functions[entry]) continue;
        const edge = { owner, entry, op, repeat };
        outgoing[owner]!.push(edge);
        incoming[entry]!.push(edge);
        if (calls[entry]! < 2) calls[entry] = calls[entry]! + 1;
      }
    }
  }
  for (const global of mod.globals) walkInstructionDag(global.init, observeAddress);
  for (const element of mod.elements) {
    walkInstructionDag(element.offset, observeAddress);
    element.funcIndices.forEach(address);
  }
  mod.declaredFuncRefs.forEach(address);
  for (const { desc } of mod.exports) if (desc.kind === "func") address(desc.index);
  if (mod.startFuncIdx !== undefined) address(mod.startFuncIdx);

  const memo = new Map<number, number>();
  function size(entry: number, active: Set<number>): number {
    const fn = mod.functions[entry];
    if (!fn || fn.exported || calls[entry] !== 1 || external.has(entry)) return 0;
    const known = memo.get(entry);
    if (known !== undefined) return known;
    if (active.size >= MAX_SINGLE_USE_COST || active.has(entry)) return MAX_SINGLE_USE_COST + 1;
    active.add(entry);
    let cost = fn.locals.length;
    const pending = [fn.body];
    while (pending.length && cost <= MAX_SINGLE_USE_COST) {
      for (const op of pending.pop()!) {
        if (++cost > MAX_SINGLE_USE_COST) break;
        const callee = target(op);
        if (callee !== undefined) cost += size(callee, active);
        walkChildren(op, (child) => pending.push(child));
      }
    }
    active.delete(entry);
    memo.set(entry, cost);
    return cost;
  }
  function risk(body: NeutralInstr[]) {
    let code = 0,
      calls = 0;
    const pending = [body];
    while (pending.length && code <= MAX_SINGLE_USE_COST) {
      for (const op of pending.pop()!) {
        const callee = target(op);
        const cost = callee === undefined ? 0 : size(callee, new Set());
        code += cost;
        // Very small leaf bodies remain eligible for ordinary multi-use inlining.
        if (cost > CHEAP_SINGLE_USE) calls++;
        if (code > MAX_SINGLE_USE_COST) break;
        walkChildren(op, (child) => pending.push(child));
      }
    }
    return { code, calls };
  }

  // Ignore a dead adapter when deciding whether a second raw edge will
  // survive. Address-taken functions are conservatively live roots.
  let reachable: Set<number> | undefined;
  function live() {
    if (reachable) return reachable;
    reachable = new Set(external);
    for (const [i, fn] of mod.functions.entries()) if (fn.exported) reachable.add(i);
    for (const owner of reachable) for (const edge of outgoing[owner] ?? []) reachable.add(edge.entry);
    return reachable;
  }
  const cold = (fn: WasmFunction<NeutralInstr>) => /^__module_.*_chunk_/.test(fn.name);
  const types = indexPhysicalTypes(mod.types).entries;
  const sourceTags = new Set(
    mod.invocationContext?.sourceMethods?.targets.map(({ handle }) => physicalFunctionIndex(mod, handle)),
  );
  function sourceBoundary(fn: WasmFunction<NeutralInstr>) {
    const guard = fn.body[0];
    const tag = guard?.op === "block" && guard.body[7];
    return (
      guard?.op === "block" && tag && tag.op === "i32.const" && sourceTags.has(tag.value) && guardedBridge(guard, types)
    );
  }
  const thin = (owner: number, entry: number) => {
    const fn = mod.functions[owner]!;
    return (
      !external.has(owner) &&
      !fn.exported &&
      !fn.locals.length &&
      !cold(fn) &&
      outgoing[owner]!.length === 1 &&
      outgoing[owner]![0]!.entry === entry &&
      fn.body.every(
        ({ op }) =>
          op === "local.get" ||
          op === "call" ||
          op === "return_call" ||
          op === "drop" ||
          op === "return" ||
          op === "i32.const" ||
          op === "object.null",
      )
    );
  };
  function tree(root: number, caller: number, sig: (i: number) => FuncTypeDef | undefined): HelperTree | undefined {
    const upstream = new Set([root, caller]);
    for (const entry of upstream) for (const edge of incoming[entry] ?? []) upstream.add(edge.owner);
    const reachable = live();
    let cost = 0;
    let locals = 0;
    let count = 0;
    const sizes = new WeakMap<NeutralInstr[], number>();
    function measure(ops: NeutralInstr[], depth = 0): number {
      const known = sizes.get(ops);
      if (known !== undefined) return known;
      if (depth > 100) return MAX_TREE_CODE + 1;
      let size = ops.length;
      for (const op of ops) {
        if (size > MAX_TREE_CODE) break;
        walkChildren(op, (child) => {
          size += measure(child, depth + 1);
        });
      }
      sizes.set(ops, size);
      return size;
    }
    function gather(
      owner: number,
      depth: number,
      repeat: boolean,
      folded: boolean,
    ): ReadonlyMap<NeutralInstr, Helper> | undefined {
      if (depth > MAX_TREE_DEPTH) return;
      const result = new Map<NeutralInstr, Helper>();
      for (const edge of outgoing[owner]!) {
        const fn = mod.functions[edge.entry]!;
        if (fn.exported || external.has(edge.entry) || cold(fn)) continue;
        const uses = incoming[edge.entry]!;
        if (uses.length > 2 || uses.filter((use) => use.owner === owner).length !== 1) continue;
        const alternate = uses.find((use) => use !== edge);
        const twoUse = alternate !== undefined;
        if (alternate && reachable.has(alternate.owner) && !thin(alternate.owner, edge.entry)) continue;
        const size = measure(fn.body);
        cost += size;
        if (cost > MAX_TREE_CODE) return;
        // A small guarded call can point back into the original recursive
        // component. Leave that call shared and stop here; never copy it.
        if (upstream.has(edge.entry)) {
          if (size > MAX_TINY_HELPER) return;
          continue;
        }
        if (++count > MAX_TREE_HELPERS) return;
        const abi = sig(edge.entry);
        if (!abi) return;
        const inline =
          folded && edge.op.op === "call" && (twoUse || size <= MAX_TINY_HELPER)
            ? foldReturns(fn.body, 0, { left: MAX_TREE_CODE })
            : undefined;
        const repeats = repeat || edge.repeat;
        // A two-use runtime adapter can otherwise fold into the old callee
        // and leave a new full call on the hot path. Pull it into the copy.
        if (twoUse && !inline) return;
        // Include private clones in the potential frame. Binaryen is meant
        // to fold them into this region, so their slots still cost space.
        locals += fn.locals.length + abi.params.length;
        if (locals > MAX_TREE_LOCALS) return;
        if (inline) {
          cost += abi.params.length + (repeats ? 2 * fn.locals.length : 0);
          if (cost > MAX_TREE_CODE || fn.locals.some(({ type }) => !zero(type) && type.kind !== "ref")) return;
        }
        // The small thunk is backend scaffolding, but its source-level
        // method still needs its own independent inlining decision.
        const children = sourceBoundary(fn)
          ? new Map<NeutralInstr, Helper>()
          : gather(edge.entry, depth + 1, repeats && inline !== undefined, inline !== undefined);
        if (!children) return;
        result.set(edge.op, { entry: edge.entry, fn, abi, inline, repeat: repeats, children });
      }
      return result;
    }
    const children = gather(root, 0, false, true);
    return children && { children, cost, locals };
  }
  return { risk, tree };
}

function selectProfiledMethods<
  M extends PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
>(
  mod: M,
  direct: Direct | undefined,
  heat: ReturnType<typeof preparedGuardedCallHeat>,
  authenticated?: WeakMap<NeutralInstr, InlinedGuardSite>,
) {
  const sources = mod.invocationContext?.sourceMethods;
  if (!heat?.size || !sources || mod.imports.length) return;
  const entries = indexPhysicalTypes(mod.types).entries;
  const target = (op: NeutralInstr | undefined) =>
    op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
  const units = new Map(sources.targets.map((source) => [physicalFunctionIndex(mod, source.handle), source.unitId]));
  const { risk, tree: helperTree } = singleUseRisk(mod, (op) =>
    op?.op === "return_call" ? physicalFunctionIndex(mod, op.funcIdx) : target(op),
  );
  function signature(index: number) {
    const fn = mod.functions[index];
    const type = fn && entries[fn.typeIdx]?.definition;
    return type?.kind === "func" ? type : undefined;
  }
  function methodBody(entry: number, typed = false) {
    const method = mod.functions[entry]!,
      abi = signature(entry);
    if (abi?.results.length !== 1 || method.locals.length > (typed ? 256 : 192)) return;
    const init = method.locals.map(({ type }) => zero(type));
    if (method.locals.some(({ type }, i) => !init[i] && (!typed || type.kind !== "ref"))) return;
    // Keep the historical reset-aware cost for ordinary selection. Emission
    // can elide resets after checking the actual occurrence and nesting.
    const initializations = init.filter((op) => op !== undefined).length * 2;
    const maximum = typed ? MAX_TYPED_BODY : MAX_PER_BODY;
    const budget = { left: maximum - (typed ? 0 : initializations) - abi.params.length };
    const body = foldReturns(method.body, 0, budget);
    if (!body) return;
    return {
      entry,
      abi,
      body,
      init,
      initializations,
      locals: method.locals,
      cost: maximum - budget.left,
      risk: risk(method.body),
    };
  }
  const methods = new Map<number, ReturnType<typeof methodBody>>();
  const typedMethods = new Map<number, ReturnType<typeof methodBody>>();
  function forEntry(entry: number, typed = false) {
    const byEntry = typed ? typedMethods : methods;
    if (!byEntry.has(entry)) byEntry.set(entry, methodBody(entry, typed));
    return byEntry.get(entry);
  }

  function candidate(wrapper: number) {
    const fn = mod.functions[wrapper]!,
      sig = signature(wrapper);
    const guard = fn.body[0];
    const dispatcher = target(fn.body.at(-1));
    const missABI = dispatcher === undefined ? undefined : signature(dispatcher);
    if (
      !missABI ||
      fn.exported ||
      fn.locals.length ||
      sig?.results.length !== 1 ||
      sig.params.length > 10 ||
      !sig.params.every(zero) ||
      guard?.op !== "block" ||
      !guardedBridge(guard, entries)
    )
      return;
    const tag = guard.body[7];
    if (tag?.op !== "i32.const") return;
    const unit = units.get(tag.value);
    const call = guard.body.length - 2;
    const entry = target(guard.body[call]);
    if (
      !unit ||
      entry === undefined ||
      entry === wrapper ||
      (entry !== tag.value && direct?.get(wrapper)?.entry !== entry) ||
      guard.body[call + 1]?.op !== "return" ||
      !guard.body
        .slice(10, call)
        .every(
          ({ op }) =>
            op === "local.get" ||
            op === "object.as" ||
            op === "global.get" ||
            op === "object.null" ||
            op === "i32.const",
        ) ||
      !fn.body
        .slice(1)
        .every(
          ({ op }) =>
            op === "local.get" || op === "object.null" || op === "global.get" || op === "i32.const" || op === "call",
        )
    )
      return;
    const method = forEntry(entry);
    if (!method) return;
    return {
      unit,
      arity: missABI.params.length - 2,
      method,
      wrapper: { sig, guard, operands: guard.body.slice(0, call), miss: fn.body.slice(1) },
      cost: method.cost + sig.params.length + guard.body.length + fn.body.length,
      hasView: entry !== tag.value,
      missRisk: risk(fn.body.slice(1)),
    };
  }

  type Plan = Omit<NonNullable<ReturnType<typeof candidate>>, "wrapper" | "missRisk"> & {
    wrapper?: NonNullable<ReturnType<typeof candidate>>["wrapper"];
    missRisk?: NonNullable<ReturnType<typeof candidate>>["missRisk"];
    typed?: boolean;
    helpers?: HelperTree;
  };
  type Selected = Plan & { readonly reset: boolean; readonly uses: number; readonly cost: number };
  type Site = {
    owner: number;
    op: Extract<NeutralInstr, { op: "call" }>;
    plan: Plan;
    priority: number;
    cost: number;
    growth: number;
    uses: number;
    insideLoop: boolean;
  };
  const prospects = new Map<number, ReturnType<typeof candidate>>();
  const sites: Site[] = [];
  for (const [owner, fn] of mod.functions.entries()) {
    const candidates = new Map<NeutralInstr, Site>();
    walkInstructionDag(fn.body, (op) => {
      if (op.op !== "call") return;
      const proven = authenticated?.get(op);
      const profile = proven?.profile ?? (op.prototypeMethod ? op.callTargetProfile : undefined);
      if (!profile) return;
      const options = heat.get(profile.unitId)?.get(profile.value);
      if (!options) return;
      const callee = target(op)!;
      let plan: Plan | undefined;
      if (proven) {
        const typed = proven.typedEntry !== undefined;
        if (typed && (callee !== proven.typedEntry || mod.functions[callee]?.exported)) return;
        const unit = units.get(proven.source);
        const method = unit && forEntry(callee, typed);
        if (unit && method)
          plan = {
            unit,
            arity: proven.arity,
            method,
            cost: method.cost,
            hasView: callee !== proven.source,
            typed,
          };
      } else {
        if (!prospects.has(callee)) prospects.set(callee, candidate(callee));
        plan = prospects.get(callee);
      }
      const site = plan && options.get(plan.unit);
      const proof = site?.inline;
      if (
        !plan ||
        !site ||
        !proof ||
        proof.arity !== plan.arity ||
        site.hits < (plan.typed ? MIN_TYPED_HITS : MIN_HITS) ||
        owner === plan.method.entry
      )
        return;
      const lostCode = plan.method.risk.code + (plan.missRisk?.code ?? 0);
      const savedCalls = plan.wrapper ? 2 : 1;
      const lostCalls = plan.method.risk.calls + (plan.missRisk?.calls ?? 0);
      const originalCost = Math.max(plan.cost, proof.irCost) + proof.escapingParameters * 2 + lostCode;
      let cost = originalCost;
      let growth = cost;
      let net = savedCalls - lostCalls;
      if (lostCode > MAX_SINGLE_USE_COST || net <= 0 || cost > (plan.typed ? MAX_TYPED_BODY : MAX_PER_BODY)) {
        // Retry only already authenticated direct hits. A hot profile cannot
        // authenticate a physical edge, authorize recursion or move a miss.
        if (!proven || plan.wrapper || callee === proven.source || site.hits < MIN_TYPED_HITS) return;
        const helpers = helperTree(plan.method.entry, owner, signature);
        if (!helpers) return;
        // The source IR cost already includes the operations moved into
        // private native helpers or a shared cold chunk. Compare it with the
        // whole physical region instead of counting those operations twice.
        growth = plan.cost + helpers.cost;
        cost = Math.max(growth, proof.irCost) + proof.escapingParameters * 2;
        if (cost > MAX_TYPED_BODY || plan.method.locals.length + helpers.locals > 192) return;
        net = 1;
        plan = { ...plan, typed: true, helpers };
      }
      // A conditional descriptor opportunity can rank viable edges, but it
      // cannot pay for lost single-use inlining. The view and written-value
      // forwarding have already removed their checks on their own hit paths.
      const descriptorCredit = plan.hasView ? Math.min(3, proof.reusableEdgeDescriptors) : 0;
      const priority = ((net + descriptorCredit) * site.hits) / Math.sqrt(cost);
      candidates.set(op, { owner, op, plan, cost, priority, growth, uses: 0, insideLoop: false });
    });
    if (!candidates.size) continue;
    // Count physical copies, even when the input uses a DAG. Saturate to reject high-fanout sites.
    const visits = [new WeakMap<NeutralInstr[], number>(), new WeakMap<NeutralInstr[], number>()] as const;
    const pending = [{ ops: fn.body, insideLoop: false }];
    while (pending.length) {
      const { ops, insideLoop } = pending.pop()!;
      const counts = visits[Number(insideLoop)]!;
      const count = counts.get(ops) ?? 0;
      if (count > MAX_SHARED_USES) continue;
      counts.set(ops, count + 1);
      for (const op of ops) {
        walkChildren(op, (child) => pending.push({ ops: child, insideLoop: insideLoop || op.op === "loop" }));
        const site = candidates.get(op);
        if (site) {
          site.uses++;
          site.insideLoop ||= insideLoop;
        }
      }
    }
    for (const site of candidates.values()) {
      if (site.plan.typed && (site.uses > 1 || site.insideLoop)) {
        const cost = site.cost + site.plan.method.initializations;
        site.priority *= Math.sqrt(site.cost / cost);
        site.cost = cost;
        site.growth += site.plan.method.initializations;
      }
      sites.push(site);
    }
  }
  sites.sort((a, b) => b.priority - a.priority);
  const remaining = [MAX_EXPANSION, MAX_TYPED_EXPANSION, MAX_TREE_EXPANSION];
  const byCaller = new Map<number, Map<NeutralInstr, Selected>>();
  const costs = [new Map<number, number>(), new Map<number, number>(), new Map<number, number>()];
  for (const { owner, op, plan, uses, cost: siteCost, growth, insideLoop } of sites) {
    const lane = plan.helpers ? 2 : plan.typed ? 1 : 0;
    const cost = growth * uses;
    const totals = costs[lane]!;
    const total = (totals.get(owner) ?? 0) + cost;
    if (
      !uses ||
      uses > MAX_SHARED_USES ||
      (plan.helpers !== undefined && (uses !== 1 || insideLoop)) ||
      total > (lane ? MAX_TYPED_PER_CALLER : MAX_PER_CALLER) ||
      cost > remaining[lane]!
    )
      continue;
    const rows = byCaller.get(owner) ?? new Map();
    rows.set(op, { ...plan, reset: uses > 1 || insideLoop, uses, cost: siteCost });
    byCaller.set(owner, rows);
    totals.set(owner, total);
    remaining[lane] = remaining[lane]! - cost;
  }

  if (byCaller.size) return { byCaller, signature };
}

/** Profiles rank sites; only the compiler's existing closure-tag guard authorizes the hit. */
export function inlineProfiledMethods<
  M extends PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
>(
  mod: M,
  direct: Direct | undefined,
  heat: ReturnType<typeof preparedGuardedCallHeat>,
  authenticated?: WeakMap<NeutralInstr, InlinedGuardSite>,
): M {
  const selected = selectProfiledMethods(mod, direct, heat, authenticated);
  if (!selected) return mod;
  const { byCaller, signature } = selected;
  type Selected = typeof byCaller extends Map<number, Map<NeutralInstr, infer T>> ? T : never;
  const copied = new Set<number>();
  for (const rows of byCaller.values()) for (const plan of rows.values()) copied.add(plan.method.entry);
  const outlined = outlineInlinedGuardMisses(mod, copied, (owner, op) => byCaller.get(owner)?.has(op) === true);
  const functions = [...outlined.functions];
  const types = [...outlined.types];
  let nextType = indexPhysicalTypes(types).entries.length;
  const blockTypes = new Map<string, number>();
  const blockResult = (abi: FuncTypeDef): Extract<NeutralInstr, { op: "block" }>["blockType"] => {
    if (!abi.results.length) return { kind: "empty" };
    if (abi.results.length === 1) return { kind: "val", type: abi.results[0]! };
    const key = JSON.stringify(abi.results);
    let typeIdx = blockTypes.get(key);
    if (typeIdx === undefined) {
      typeIdx = nextType++;
      types.push({ kind: "func", params: [], results: abi.results });
      blockTypes.set(key, typeIdx);
    }
    return { kind: "type", typeIdx };
  };
  const shortened = new Map<number, Pick<Selected["method"], "body" | "locals" | "init" | "initializations">>();
  for (const entry of copied) {
    const fn = functions[entry]!;
    if (fn === mod.functions[entry]) continue;
    const body = foldReturns(fn.body, 0, { left: MAX_TYPED_BODY });
    if (!body) return mod;
    const init = fn.locals.map(({ type }) => zero(type));
    shortened.set(entry, { body, locals: fn.locals, init, initializations: 2 * init.filter(Boolean).length });
  }
  let composedRemaining = MAX_COMPOSED_EXPANSION;
  for (const [owner, rows] of byCaller) {
    const fn = functions[owner]!,
      sig = signature(owner);
    if (!sig) continue;
    const locals = [...fn.locals];
    let composedCaller = MAX_COMPOSED_PER_CALLER;
    const paramSlots = (params: readonly ValType[], out: NeutralInstr[]) => {
      const base = sig.params.length + locals.length;
      for (const type of params) locals.push({ name: "profileArg" + locals.length, type });
      for (let i = params.length - 1; i >= 0; i--) out.push(set(base + i));
      return base;
    };
    function clone(helper: Helper): number {
      const index = functions.length;
      const body: NeutralInstr[] = [];
      functions.push({ ...helper.fn, name: helper.fn.name + "__inline_copy_" + index, body });
      body.push(
        ...rewriteReceiverBody(helper.fn.body, (op, _ops, _at, out) => {
          const child = helper.children.get(op);
          if (!child || (op.op !== "call" && op.op !== "return_call")) return false;
          out.push({ ...op, funcIdx: clone(child) });
          return true;
        }),
      );
      return index;
    }
    function insertHelper(helper: Helper, op: NeutralInstr, out: NeutralInstr[]) {
      if (!helper.inline || op.op !== "call") {
        if (op.op === "call" || op.op === "return_call") out.push({ ...op, funcIdx: clone(helper) });
        return;
      }
      const base = paramSlots(helper.abi.params, out);
      for (const local of helper.fn.locals) {
        const slot = sig!.params.length + locals.length;
        locals.push(local);
        const init = helper.repeat && zero(local.type);
        if (init) out.push(init, set(slot));
      }
      const body = rewriteReceiverBody(helper.inline, (op, _ops, _at, dest) => {
        if (isLocalAccess(op)) {
          dest.push({ ...op, index: base + op.index });
          return true;
        }
        const child = helper.children.get(op);
        if (!child) return false;
        insertHelper(child, op, dest);
        return true;
      });
      out.push({ op: "block", blockType: blockResult(helper.abi), body });
    }
    function insert(plan: Selected, out: NeutralInstr[], parentRepeats = false, compose = true) {
      const replacement = shortened.get(plan.method.entry);
      const method = replacement ? { ...plan.method, ...replacement } : plan.method;
      const reset = parentRepeats || plan.reset;
      const callee = paramSlots(method.abi.params, out);
      for (const [i, local] of method.locals.entries()) {
        const slot = sig!.params.length + locals.length;
        locals.push(local);
        const initialize = method.init[i];
        if (reset && initialize) out.push(initialize, set(slot));
      }
      // A selected site is keyed by the exact original call instruction.
      // The folded method still contains that instruction on the same hit
      // edge. Expand only this edge, leaving its guard and alternate path in
      // place. Shared DAG copies and deeper chains keep the original call.
      const children = compose && plan.uses === 1 ? byCaller.get(method.entry) : undefined;
      const helpers = plan.helpers?.children;
      const body =
        children || helpers?.size
          ? rewriteReceiverBody(method.body, (op, _ops, _at, body) => {
              if (isLocalAccess(op)) {
                body.push({ ...op, index: callee + op.index });
                return true;
              }
              const helper = helpers?.get(op);
              if (helper) {
                insertHelper(helper, op, body);
                return true;
              }
              const child = children?.get(op);
              if (
                !child?.typed ||
                child.helpers ||
                child.wrapper ||
                child.uses !== 1 ||
                child.method.entry === owner ||
                child.method.entry === method.entry
              )
                return false;
              const cost = child.cost + (reset && !child.reset ? child.method.initializations : 0);
              if (cost > composedCaller || cost > composedRemaining) return false;
              composedCaller -= cost;
              composedRemaining -= cost;
              insert(child, body, reset, false);
              return true;
            })
          : remapReceiverLocals(method.body, (local) => callee + local);
      out.push({ op: "block", blockType: { kind: "val", type: method.abi.results[0]! }, body });
    }
    const body = rewriteReceiverBody(fn.body, (op, _ops, _at, out) => {
      const plan = rows.get(op);
      if (!plan) return false;
      const wrapper = plan.wrapper;
      if (!wrapper) {
        insert(plan, out);
        return true;
      }
      const base = paramSlots(wrapper.sig.params, out);
      const hit = remapReceiverLocals(wrapper.operands, (local) => base + local);
      insert(plan, hit);
      hit.push({ op: "br", depth: 1 });
      out.push({
        op: "block",
        blockType: { kind: "val", type: wrapper.sig.results[0]! },
        body: [{ ...wrapper.guard, body: hit }, ...remapReceiverLocals(wrapper.miss, (local) => base + local)],
      });
      return true;
    });
    functions[owner] = { ...fn, locals, body };
  }
  return { ...outlined, functions, types };
}
