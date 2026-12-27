// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localSet as set } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { LoweredInstr, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, InvocationContextSlots } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import {
  type CodeEntry,
  openingBlock,
  type Packed,
  type PackedCode,
  withReplacedRows,
} from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex, rowCallMatcher } from "../../../wasm/physical/validate-module.js";
import type { InlinedGuardSites } from "./inline-guarded-methods.js";
import { MIN_TYPED_HITS, type preparedGuardedCallHeat } from "./call-target-profile.js";
import { foldedBody, isFoldable, withLocalFrom, zero } from "./foldable-code.js";
import { outlineInlinedGuardMisses } from "./outline-inlined-guard-miss.js";
import { type Helper, type HelperTree, MAX_SINGLE_USE_COST, singleUseRisk } from "./private-helpers.js";
import { guardedBridge, type passReceiverArguments } from "./receiver-arguments.js";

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
const MAX_TREE_EXPANSION = 3200;

/** Counts how often `root` has each site, a shared list as often as it is used, and stops where a site has too many. */
function countUses(
  code: PackedCode,
  root: number,
  sites: ReadonlyMap<number, { uses: number; insideLoop: boolean }>,
): void {
  const visits = [new Map<number, number>(), new Map<number, number>()] as const;
  const pending = [{ list: root, insideLoop: false }];
  while (pending.length) {
    const { list, insideLoop } = pending.pop()!;
    const counts = visits[Number(insideLoop)]!;
    const count = counts.get(list) ?? 0;
    if (count > MAX_SHARED_USES) continue;
    counts.set(list, count + 1);
    for (let row = code.start(list); row < code.end(list); row++) {
      for (const inner of code.nestedIn(row))
        pending.push({ list: inner, insideLoop: insideLoop || code.is(row, "loop") });
      const site = sites.get(row);
      if (!site) continue;
      site.uses++;
      site.insideLoop ||= insideLoop;
    }
  }
}

function selectProfiledMethods<
  M extends PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
>(
  mod: Packed<M>,
  direct: Direct | undefined,
  heat: ReturnType<typeof preparedGuardedCallHeat>,
  authenticated?: InlinedGuardSites,
) {
  const sources = mod.invocationContext?.sourceMethods;
  if (!heat?.size || !sources || mod.imports.length) return;
  const { code } = mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  const target = (op: LoweredInstr | undefined) =>
    op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
  const units = new Map(sources.targets.map((source) => [physicalFunctionIndex(mod, source.handle), source.unitId]));
  const { risk, tree: helperTree } = singleUseRisk(mod, (row) =>
    code.is(row, "call") || code.is(row, "return_call") ? physicalFunctionIndex(mod, code.word(row, 0)) : undefined,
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
    if (!isFoldable(code, method.list, budget)) return;
    return {
      entry,
      abi,
      list: method.list,
      initializations,
      locals: method.locals,
      cost: maximum - budget.left,
      risk: risk(code.rowsOf(method.list)),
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
    const opening = openingBlock(code, fn.list);
    const guard = opening?.block;
    const miss = (code.shallowOps(fn.list) as NeutralInstr[]).slice(1);
    const dispatcher = target(miss.at(-1));
    const missABI = dispatcher === undefined ? undefined : signature(dispatcher);
    if (
      !missABI ||
      fn.exported ||
      fn.locals.length ||
      sig?.results.length !== 1 ||
      sig.params.length > 10 ||
      !sig.params.every(zero) ||
      !guard ||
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
      !miss.every(
        ({ op }) =>
          op === "local.get" || op === "object.null" || op === "global.get" || op === "i32.const" || op === "call",
      )
    )
      return;
    const method = forEntry(entry);
    if (!method) return;
    const [guardRow, ...missRows] = code.rowsOf(fn.list) as [number, ...number[]];
    return {
      unit,
      arity: missABI.params.length - 2,
      method,
      wrapper: { sig, guardRow, operands: code.rowsOf(opening.list).slice(0, call), missRows },
      cost: method.cost + sig.params.length + guard.body.length + 1 + miss.length,
      hasView: entry !== tag.value,
      missRisk: risk(missRows),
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
    row: number;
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
    const candidates = new Map<number, Site>();
    code.walk(fn.list, (row) => {
      const proven = authenticated?.get(row);
      const op = code.part(row);
      const profile = proven?.profile ?? (op?.op === "call" && op.prototypeMethod ? op.callTargetProfile : undefined);
      if (!profile) return;
      const options = heat.get(profile.unitId)?.get(profile.value);
      if (!options) return;
      const callee = physicalFunctionIndex(mod, code.word(row, 0));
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
      candidates.set(row, { owner, row, plan, cost, priority, growth, uses: 0, insideLoop: false });
    });
    if (!candidates.size) continue;
    countUses(code, fn.list, candidates);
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
  const byCaller = new Map<number, Map<number, Selected>>();
  const costs = [new Map<number, number>(), new Map<number, number>(), new Map<number, number>()];
  for (const { owner, row, plan, uses, cost: siteCost, growth, insideLoop } of sites) {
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
    rows.set(row, { ...plan, reset: uses > 1 || insideLoop, uses, cost: siteCost });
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
  mod: Packed<M>,
  direct: Direct | undefined,
  heat: ReturnType<typeof preparedGuardedCallHeat>,
  authenticated?: InlinedGuardSites,
): Packed<M> {
  const selected = selectProfiledMethods(mod, direct, heat, authenticated);
  if (!selected) return mod;
  const { byCaller, signature } = selected;
  type Selected = typeof byCaller extends Map<number, Map<number, infer T>> ? T : never;
  const { code } = mod;
  const copied = new Set<number>();
  for (const rows of byCaller.values()) for (const plan of rows.values()) copied.add(plan.method.entry);
  const outlined = outlineInlinedGuardMisses(mod, copied, (owner, row) => byCaller.get(owner)?.has(row) === true);
  /** The row that `row` was when the sites were selected. */
  const origin = (row: number) => outlined.origins.get(row) ?? row;
  const functions = [...outlined.module.functions];
  const types = [...outlined.module.types];
  let nextType = indexPhysicalTypes(types).entries.length;
  const blockTypes = new Map<string, number>();
  const resultType = ({ results }: FuncTypeDef): Extract<NeutralInstr, { op: "block" }>["blockType"] => {
    if (!results.length) return { kind: "empty" };
    if (results.length === 1) return { kind: "val", type: results[0]! };
    const key = JSON.stringify(results);
    let typeIdx = blockTypes.get(key);
    if (typeIdx === undefined) {
      typeIdx = nextType++;
      types.push({ kind: "func", params: [], results });
      blockTypes.set(key, typeIdx);
    }
    return { kind: "type", typeIdx };
  };
  /** A block with the results of `abi` around `list`. */
  const block = (abi: FuncTypeDef, list: number): CodeEntry => ({
    of: { op: "block", blockType: resultType(abi), body: [] },
    nested: [list],
  });
  const shortened = new Map<number, Pick<Selected["method"], "list" | "locals">>();
  for (const entry of copied) {
    const { list, locals } = functions[entry]!;
    if (list !== mod.functions[entry]!.list) shortened.set(entry, { list, locals });
  }
  /** Gives `helper` a function of its own, which can be inlined where it is called. */
  function clone(helper: Helper): number {
    const index = functions.length;
    // The copies that it calls come behind it.
    functions.push({ ...helper.fn, name: helper.fn.name + "__inline_copy_" + index });
    const list = withReplacedRows(
      code,
      helper.fn.list,
      () => true,
      (row, out) => {
        const child = helper.children.get(row);
        if (child) out.push({ of: row, first: clone(child) });
        return child !== undefined;
      },
    );
    functions[index] = { ...functions[index]!, list };
    return index;
  }
  let composedRemaining = MAX_COMPOSED_EXPANSION;
  for (const [owner, rows] of byCaller) {
    const fn = functions[owner]!;
    const sig = signature(owner);
    if (!sig) continue;
    const locals = [...fn.locals];
    let composedCaller = MAX_COMPOSED_PER_CALLER;
    const paramSlots = (params: readonly ValType[], out: CodeEntry[]) => {
      const base = sig.params.length + locals.length;
      for (const type of params) locals.push({ name: "profileArg" + locals.length, type });
      for (let i = params.length - 1; i >= 0; i--) out.push(set(base + i));
      return base;
    };
    /** The locals of a copied function, with their first values where the copy can run again. */
    const ownSlots = (added: typeof fn.locals, isRepeated: boolean, out: CodeEntry[]) => {
      for (const local of added) {
        const slot = sig.params.length + locals.length;
        locals.push(local);
        const init = isRepeated && zero(local.type);
        if (init) out.push(init, set(slot));
      }
    };
    function insertHelper(helper: Helper, row: number, out: CodeEntry[]) {
      if (!helper.inline) {
        out.push({ of: row, first: clone(helper) });
        return;
      }
      const base = paramSlots(helper.abi.params, out);
      ownSlots(helper.fn.locals, helper.repeat, out);
      const body = foldedBody(code, helper.fn.list, base, (inner, dest) => {
        const child = helper.children.get(inner);
        if (child) insertHelper(child, inner, dest);
        return child !== undefined;
      });
      out.push(block(helper.abi, body));
    }
    function insert(plan: Selected, out: CodeEntry[], parentRepeats = false, compose = true) {
      const method = { ...plan.method, ...shortened.get(plan.method.entry) };
      const reset = parentRepeats || plan.reset;
      const callee = paramSlots(method.abi.params, out);
      ownSlots(method.locals, reset, out);
      // A selected site is keyed by the row of the original call. The method
      // still has that call on the same hit edge. Expand only this edge,
      // leaving its guard and alternate path in place. Shared DAG copies and
      // deeper chains keep the original call.
      const children = compose && plan.uses === 1 ? byCaller.get(method.entry) : undefined;
      const helpers = plan.helpers?.children;
      const body = foldedBody(code, method.list, callee, (row, dest) => {
        const helper = helpers?.get(origin(row));
        if (helper) {
          insertHelper(helper, row, dest);
          return true;
        }
        const child = children?.get(origin(row));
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
        insert(child, dest, reset, false);
        return true;
      });
      out.push(block(method.abi, body));
    }
    const isSought = code.holding((row) => rows.has(origin(row)));
    const list = withReplacedRows(code, fn.list, isSought, (row, out) => {
      const plan = rows.get(origin(row));
      if (!plan) return false;
      const wrapper = plan.wrapper;
      if (!wrapper) {
        insert(plan, out);
        return true;
      }
      const base = paramSlots(wrapper.sig.params, out);
      const hit = wrapper.operands.map((operand) => withLocalFrom(code, operand, base));
      insert(plan, hit);
      hit.push({ op: "br", depth: 1 });
      const miss = wrapper.missRows.map((operand) => withLocalFrom(code, operand, base));
      out.push(block(wrapper.sig, code.add([{ of: wrapper.guardRow, nested: [code.add(hit)] }, ...miss])));
      return true;
    });
    functions[owner] = { ...fn, locals, list };
  }
  return { ...outlined.module, functions, types };
}
