// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { closureMethodArity } from "../core/closure-invocation-callables.js";
import { forEachInstrDeep, type IrFunction, type IrInstrCall, type IrValueId } from "../core/nodes.js";
import { closureSignatureEquals, irTypeEquals } from "../core/types.js";
import {
  preparedCallEffects,
  preparedParameterEscapes,
  type PreparedCallEffects,
  type PreparedParameterEscapes,
} from "./prepared-call-effects.js";
import { preparedReturnFacts, type PreparedResult } from "./prepared-return-facts.js";
import { preparedGuardedExits, type PreparedGuardedExit } from "./prepared-guarded-exits.js";
import {
  preparedArrayTailRead,
  preparedFieldRegions,
  preparedFieldCarry,
  type PreparedFieldRegion,
  type PreparedFieldContinuation,
  type PreparedFieldCarry,
} from "./prepared-field-regions.js";
import { irValueTypes } from "./value-types.js";
import { preparedCallFrequencies, type PreparedCallFrequency } from "./prepared-call-frequency.js";
import { preparedTrialCost, type PreparedTrialCost } from "./prepared-trial-cost.js";
import type { PreparedIntegerContext } from "./prepared-integer-contexts.js";

export interface PreparedFunctionFacts extends PreparedCallEffects, PreparedParameterEscapes {
  readonly size: number;
  readonly result: PreparedResult;
}

export interface PreparedCallEdge {
  readonly caller: IrFunction;
  readonly call: IrInstrCall;
  readonly target: IrFunction;
  readonly kind: "unit" | "guarded";
  /** Guarded argument 0 is the evaluated closure, not the receiver. Its
   * typed self reference needs the same live target check as the call. */
  readonly args: readonly IrValueId[];
  /** Missing suffix receives the JS undefined singleton on the guarded
   * hit. No SSA id stands for it. arguments.length still uses actualArity. */
  readonly missingArguments: number;
  /** Caller-relative facts in formal order. Values originate in the caller,
   * so argument positions here must not be interpreted as callee positions. */
  readonly argumentFacts: readonly PreparedResult[];
  readonly actualArity: number;
  readonly receiver?: IrValueId;
  /** Measured ranking count retained for consumers that require training. */
  readonly heat: number;
  readonly frequency: PreparedCallFrequency;
  readonly trialCost: PreparedTrialCost;
  readonly integerContext?: PreparedIntegerContext;
  readonly cost: number;
  readonly recursive: boolean;
  /** Guarded edges describe ONLY an authenticated target hit. A miss can
   * invoke arbitrary code; the calling function never inherits hit facts. */
  readonly summary: PreparedFunctionFacts;
  readonly regions: readonly PreparedFieldRegion[];
  readonly carry?: PreparedFieldCarry;
  /** Candidate only on the matching conditional arm. Recheck receiver, data
   * method, target, realm readiness and live own data before forwarding. */
  readonly conditionalRead?: { readonly key: string };
  /** Only on the exact guarded target and non-null tail hit. Never
   * weakens summary effects, which include arbitrary accessors on miss. */
  readonly arrayTailRead?: NonNullable<ReturnType<typeof preparedArrayTailRead>>;
  readonly continuations: readonly PreparedFieldContinuation[];
  readonly guardedExits: readonly PreparedGuardedExit[];
}

export type PreparedCallHeat = (caller: IrFunction, call: IrInstrCall, target: IrFunction) => number;
type Target = Pick<PreparedCallEdge, "target" | "args" | "receiver" | "kind">;

// Only the exact nominal binding identifies a Unit. A source location
// merely proposes a guard; conflicting closure definitions drop the hint.
function indexTargets(functions: readonly IrFunction[]) {
  const units = new Map<IrFunction["unitId"], IrFunction | undefined>();
  const methods = new Map<string, IrFunction | undefined>();
  const calls = new Map<IrFunction, IrInstrCall[]>();
  const sizes = new Map<IrFunction, number>();
  for (const fn of functions) units.set(fn.unitId, units.has(fn.unitId) ? undefined : fn);
  for (const fn of functions) {
    const sites: IrInstrCall[] = [];
    calls.set(fn, sites);
    let size = fn.blocks.length;
    for (const block of fn.blocks)
      for (const root of block.instrs)
        forEachInstrDeep(root, (i) => {
          size++;
          if (i.kind === "call") sites.push(i);
          if (i.kind !== "closure.new" || !i.prototypeMethod) return;
          const binding = i.liftedFunc.binding;
          const target = binding.kind === "unit" ? units.get(binding.unitId) : undefined;
          const self = target?.params[0]?.type;
          const valid =
            target &&
            self?.kind === "closure" &&
            closureSignatureEquals(self.signature, i.signature) &&
            target.params.length === i.signature.params.length + 1 &&
            i.signature.params.every((p, k) => irTypeEquals(p, target.params[k + 1]!.type)) &&
            target.resultTypes.length === 1 &&
            i.signature.returnType !== null &&
            irTypeEquals(target.resultTypes[0]!, i.signature.returnType);
          methods.set(
            i.prototypeMethod,
            valid && (!methods.has(i.prototypeMethod) || methods.get(i.prototypeMethod) === target)
              ? target
              : undefined,
          );
        });
    sizes.set(fn, size);
  }
  const resolve = (call: IrInstrCall): Target | undefined => {
    const binding = call.target.binding;
    if (binding.kind === "unit") {
      const target = units.get(binding.unitId);
      if (target && target.params.length === call.args.length) return { kind: "unit", target, args: call.args };
      return;
    }
    if (binding.kind !== "intrinsic" || !call.prototypeMethod) return;
    const arity = closureMethodArity(binding.symbol);
    const target = methods.get(call.prototypeMethod);
    if (arity === undefined || !target || call.args.length !== arity + 2 || target.params.length < arity + 1) return;
    // Match the native guarded ABI only. In particular a numeric default
    // uses a different sentinel and cannot be padded with JS undefined.
    const carrier = (type: IrFunction["resultTypes"][number] | null) =>
      type?.kind === "val" && type.val.kind === "externref";
    if (
      !carrier(call.resultType) ||
      !carrier(target.resultTypes[0]!) ||
      !target.params.slice(1).every((p) => carrier(p.type))
    )
      return;
    return { kind: "guarded", target, args: call.args.slice(1), receiver: call.args[0]! };
  };
  return { calls, sizes, resolve };
}

// Iterate both graph walks without growing the JS stack on deep source
// call chains. A call *into* a recursive component is not a backedge.
function components(graph: ReadonlyMap<IrFunction, Set<IrFunction>>) {
  const incoming = new Map<IrFunction, Set<IrFunction>>();
  const order: IrFunction[] = [];
  const seen = new Set<IrFunction>();
  for (const fn of graph.keys()) {
    const stack: [IrFunction, boolean][] = [[fn, false]];
    while (stack.length) {
      const [current, finish] = stack.pop()!;
      if (finish) {
        order.push(current);
        continue;
      }
      if (seen.has(current)) continue;
      seen.add(current);
      stack.push([current, true]);
      for (const to of graph.get(current)!) {
        const from = incoming.get(to) ?? new Set<IrFunction>();
        incoming.set(to, from);
        from.add(current);
        stack.push([to, false]);
      }
    }
  }
  const ids = new Map<IrFunction, IrFunction>();
  for (const root of order.reverse()) {
    if (ids.has(root)) continue;
    const pending = new Set([root]);
    for (const fn of pending) {
      if (ids.has(fn)) continue;
      ids.set(fn, root);
      for (const from of incoming.get(fn) ?? []) pending.add(from);
    }
  }
  return ids;
}

function projectSupplied(summary: PreparedFunctionFacts, count: number): PreparedFunctionFacts {
  const given = (positions: ReadonlySet<number>) => new Set([...positions].filter((i) => i < count));
  const result =
    summary.result.kind === "argument" && summary.result.parameter >= count
      ? { kind: "undefined" as const }
      : summary.result;
  return {
    size: summary.size,
    result,
    returned: given(summary.returned),
    escapes: given(summary.escapes),
    writesValues: summary.writesValues === "unknown" ? "unknown" : given(summary.writesValues),
    writesLayouts: summary.writesLayouts === "unknown" ? "unknown" : given(summary.writesLayouts),
    ...(result.kind === "argument" ? { returnsArgument: result.parameter } : {}),
  };
}

/** Analysis is immutable with respect to the input IR. Rebuild after any
 * transformation that changes call identity, body cost or effects. */
export function preparedCallPlan(functions: readonly IrFunction[], heat?: PreparedCallHeat) {
  const { calls, sizes, resolve } = indexTargets(functions);
  const graph = new Map<IrFunction, Set<IrFunction>>();
  const targets = new Map<IrInstrCall, Target>();
  const owners = new Map<IrInstrCall, IrFunction>();
  const ambiguous = new Set<IrInstrCall>();
  for (const [fn, sites] of calls) {
    const next = new Set<IrFunction>();
    graph.set(fn, next);
    for (const call of sites) {
      const item = resolve(call);
      if (!item) continue;
      next.add(item.target);
      if (owners.has(call)) ambiguous.add(call);
      owners.set(call, fn);
      targets.set(call, item);
    }
  }
  const ids = components(graph);
  const types = new Map(functions.map((fn) => [fn, irValueTypes(fn)]));
  const effects = preparedCallEffects(functions, (fn) => types.get(fn)!);
  const escapes = preparedParameterEscapes(functions);
  const returns = preparedReturnFacts(functions, types, targets, effects);
  const summaries = new Map<IrFunction, PreparedFunctionFacts>();
  for (const fn of functions) {
    const result = returns.results.get(fn)!;
    summaries.set(fn, {
      ...effects.get(fn)!,
      ...escapes.get(fn)!,
      result,
      size: sizes.get(fn)!,
      ...(result.kind === "argument" ? { returnsArgument: result.parameter } : {}),
    });
  }
  const fields = new Map(functions.map((fn) => [fn, preparedFieldRegions(fn, types.get(fn)!)]));
  const guardedExits = new Map(
    functions.map((fn) => [fn, preparedGuardedExits(fn, fields.get(fn)!.regions, types.get(fn)!)]),
  );
  const arrayTails = new Map(functions.map((fn) => [fn, preparedArrayTailRead(fn)]));
  const resolved = [...targets].flatMap(([call, site]) =>
    ambiguous.has(call) ? [] : [{ ...site, call, caller: owners.get(call)! }],
  );
  const frequencies = preparedCallFrequencies(functions, resolved, ids);
  const edges = new Map<IrInstrCall, PreparedCallEdge>();
  for (const site of resolved) {
    const { call, caller } = site;
    const original = summaries.get(site.target)!;
    const missingArguments = site.target.params.length - site.args.length;
    const actualArity = site.args.length - (site.kind === "guarded" ? 1 : 0);
    const summary = missingArguments ? projectSupplied(original, site.args.length) : original;
    const count = heat?.(caller, call, site.target) ?? 0;
    const recursive = ids.get(caller) === ids.get(site.target);
    // One instruction per cloned operation plus branches, parameter
    // traffic and the additional guard / original-call continuation.
    const cost = summary.size + site.target.params.length + (site.kind === "guarded" ? 4 : 0);
    const measured = Number.isFinite(count) && count > 0 ? count : undefined;
    const frequency = { ...frequencies.call(site), ...(measured !== undefined && { measured }) };
    const integerContext = returns.integerAt(call);
    const carry =
      site.kind === "guarded"
        ? preparedFieldCarry(fields.get(caller)!.transfers.get(call), fields.get(site.target)!.prefix)
        : undefined;
    const key = site.kind === "guarded" ? fields.get(caller)!.conditionalSources.get(call) : undefined;
    const arrayTailRead = site.kind === "guarded" ? arrayTails.get(site.target) : undefined;
    const fieldValues = carry?.sharedFields.filter((field) => field.value !== undefined).length ?? 0;
    edges.set(call, {
      ...site,
      regions: fields.get(site.target)!.regions,
      continuations: fields.get(site.target)!.continuations,
      guardedExits: guardedExits.get(site.target)!,
      carry,
      ...(arrayTailRead && { arrayTailRead }),
      ...(key !== undefined && key === fields.get(site.target)!.conditionalKey && { conditionalRead: { key } }),
      frequency,
      integerContext,
      trialCost: preparedTrialCost(
        site.kind,
        cost,
        frequencies.work(site.target),
        integerContext?.extraFolds ?? 0,
        carry !== undefined,
        (carry?.sharedFields.length ?? 0) - fieldValues,
        fieldValues,
        frequency,
      ),
      argumentFacts: site.target.params.map((_, i) =>
        i >= site.args.length
          ? { kind: "undefined" }
          : site.kind === "guarded" && i === 0
            ? { kind: "unknown" }
            : returns.value(caller, site.args[i]!),
      ),
      actualArity,
      missingArguments,
      summary,
      recursive,
      cost,
      heat: measured ?? 0,
    });
  }
  const candidates = [...edges.values()]
    .filter((edge) => !edge.recursive)
    .sort(
      (a, b) =>
        Number(b.frequency.measured !== undefined) - Number(a.frequency.measured !== undefined) ||
        b.trialCost.priority - a.trialCost.priority ||
        a.cost - b.cost,
    );
  return { edges, candidates, summaries, guardedExits, inlinePredicates: returns.inlinePredicates };
}
