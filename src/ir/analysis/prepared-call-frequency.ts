// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { blockSuccessors, dominanceOf } from "./dominance.js";
import { forEachNestedBuffer, type IrFunction, type IrInstr, type IrInstrCall, type IrValueId } from "../core/nodes.js";

const MAX_WEIGHT = 4096;
const MAX_CFG_ROUNDS = 8;
const MAX_RECURSION_ROUNDS = 4;
const EXPECTED_TRIPS = 8;
const GUARDED_HIT_SHARE = 0.5;
const cap = (weight: number) => Math.min(weight, MAX_WEIGHT);

interface CallEdge {
  readonly caller: IrFunction;
  readonly target: IrFunction;
  readonly call: IrInstrCall;
  readonly kind: "unit" | "guarded" | "miss";
  readonly fallback?: IrFunction;
}

export interface PreparedCallFrequency {
  /** Expected calls at the site per entry to the caller. */
  readonly local: number;
  /** Expected target hits under static assumptions, in synthetic root-entry units. */
  readonly estimated: number;
  /** Independent training count. Never added to or compared in units with a static estimate. */
  readonly measured?: number;
}

function constantConditions(fn: IrFunction) {
  const values = new Map<IrValueId, boolean>();
  const pending = fn.blocks.map((block) => block.instrs);
  const seen = new Set<readonly IrInstr[]>();
  while (pending.length) {
    const body = pending.pop()!;
    if (seen.has(body)) continue;
    seen.add(body);
    for (const i of body) {
      if (i.kind === "const" && i.result !== null && (i.value.kind === "bool" || i.value.kind === "i32"))
        values.set(i.result, Boolean(i.value.value));
      forEachNestedBuffer(i, (child) => pending.push(child));
    }
  }
  return values;
}

/** Natural loops bias their exit tests. A bounded flow also covers irreducible feedback. */
function blockWeights(fn: IrFunction, known: ReturnType<typeof constantConditions>): Float64Array {
  const weights = new Float64Array(fn.blocks.length);
  if (!fn.blocks.length) return weights;
  const dom = dominanceOf(fn);
  const order = new Map(dom.rpo.map((id, rank) => [id, rank]));
  const loops = new Map<number, Set<number>>();
  let loopBudget = 8 * Math.max(128, fn.blocks.length);
  for (const tail of dom.rpo) {
    for (const head of blockSuccessors(fn.blocks[tail]!)) {
      if (!dom.dominates(head, tail) || loopBudget <= 0) continue;
      const loop = loops.get(head) ?? new Set([head]);
      const pending = [tail];
      while (pending.length && loopBudget-- > 0) {
        const member = pending.pop()!;
        if (loop.has(member)) continue;
        loop.add(member);
        for (const pred of dom.preds[member]!) if (dom.dominates(head, pred)) pending.push(pred);
      }
      // Never use a partial loop to classify an exit.
      if (!pending.length) loops.set(head, loop);
      else loops.delete(head);
    }
  }

  const successors = dom.rpo.map((id) => {
    const block = fn.blocks[id]!;
    const knownBranch = block.terminator.kind === "br_if" ? known.get(block.terminator.condition) : undefined;
    const targets = blockSuccessors(block);
    if (targets.length !== 2) return targets.map((target) => ({ target, share: 1 }));
    const [yes, no] = targets as [number, number];
    if (knownBranch !== undefined) return [{ target: knownBranch ? yes : no, share: 1 }];
    const loop =
      loops.get(id) ??
      (loops.get(yes)?.has(id) ? loops.get(yes) : undefined) ??
      (loops.get(no)?.has(id) ? loops.get(no) : undefined);
    const insideYes = loop?.has(yes),
      insideNo = loop?.has(no);
    const share = insideYes === insideNo ? 0.5 : insideYes ? (EXPECTED_TRIPS - 1) / EXPECTED_TRIPS : 1 / EXPECTED_TRIPS;
    return [
      { target: yes, share },
      { target: no, share: 1 - share },
    ];
  });

  // Forward flow reaches joins within the same round. Backward flow starts
  // a new round so cyclic/irreducible regions cannot amplify indefinitely.
  let incoming = new Float64Array(fn.blocks.length);
  incoming[0] = 1;
  for (let round = 0; round < MAX_CFG_ROUNDS; round++) {
    const feedback = new Float64Array(fn.blocks.length);
    let repeated = false;
    for (const [rank, block] of dom.rpo.entries()) {
      const count = incoming[block]!;
      if (!count) continue;
      weights[block] = cap(weights[block]! + count);
      for (const { target, share } of successors[rank]!) {
        const forward = order.get(target)! > rank;
        const queue = forward ? incoming : feedback;
        queue[target] = cap(queue[target]! + count * share);
        repeated ||= !forward;
      }
    }
    if (!repeated) break;
    incoming = feedback;
  }
  return weights;
}

function localWork(fn: IrFunction) {
  const known = constantConditions(fn);
  const weights = blockWeights(fn, known);
  const calls = new Map<IrInstrCall, number>();
  const pending: { body: readonly IrInstr[]; weight: number }[] = [];
  for (const block of fn.blocks)
    if (weights[block.id]!) pending.push({ body: block.instrs, weight: weights[block.id]! });
  let work = 0;
  let budget = 32_768;
  while (pending.length && budget > 0) {
    const { body, weight } = pending.pop()!;
    function add(buffer: readonly IrInstr[], factor: number) {
      if (buffer.length && factor > 0) pending.push({ body: buffer, weight: cap(weight * factor) });
    }
    for (const i of body) {
      if (--budget < 0) break;
      work = cap(work + weight);
      if (i.kind === "call") calls.set(i, cap((calls.get(i) ?? 0) + weight));
      switch (i.kind) {
        case "if":
        case "if.stmt": {
          const selected = known.get(i.cond);
          add(i.then, selected === undefined ? 0.5 : Number(selected));
          add(i.else, selected === undefined ? 0.5 : Number(!selected));
          break;
        }
        case "while.loop":
        case "for.loop": {
          const trips =
            known.get(i.condValue) === false ? (i.kind === "while.loop" && i.postCond ? 1 : 0) : EXPECTED_TRIPS;
          add(i.cond, trips + Number(i.kind === "for.loop" || !i.postCond));
          add(i.body, trips);
          if (i.kind === "for.loop") add(i.update, trips);
          break;
        }
        case "forof.vec":
        case "forof.iter":
        case "forof.string":
          add(i.body, EXPECTED_TRIPS);
          break;
        case "try":
          add(i.body, 1);
          if (i.catchClause) add(i.catchClause.body, 1 / 16);
          if (i.finallyBody) add(i.finallyBody, 1);
          break;
        case "switch":
          for (const arm of i.bodies) add(arm, 1 / (i.bodies.length + Number(!i.tests.includes(null))));
          break;
        default:
          forEachNestedBuffer(i, (child) => add(child, 1));
      }
    }
  }
  return { calls, work };
}

type Group = {
  members: IrFunction[];
  internal: CallEdge[];
  outgoing: CallEdge[];
  predecessors: Set<Group>;
  followers: Set<Group>;
};

/** Traverse the call condensation DAG once, with bounded recursive flow inside each SCC. */
export function preparedCallFrequencies(
  functions: readonly IrFunction[],
  edges: readonly CallEdge[],
  component: ReadonlyMap<IrFunction, IrFunction>,
) {
  const locals = new Map(functions.map((fn) => [fn, localWork(fn)]));
  const groups = new Map<IrFunction, Group>();
  const groupOf = new Map<IrFunction, Group>();
  for (const fn of functions) {
    const root = component.get(fn)!;
    const group = groups.get(root) ?? {
      members: [],
      internal: [],
      outgoing: [],
      predecessors: new Set(),
      followers: new Set(),
    };
    group.members.push(fn);
    groups.set(root, group);
    groupOf.set(fn, group);
  }
  function connect(edge: CallEdge) {
    const from = groupOf.get(edge.caller)!,
      to = groupOf.get(edge.target)!;
    if (from === to) from.internal.push(edge);
    else {
      from.outgoing.push(edge);
      from.followers.add(to);
      to.predecessors.add(from);
    }
  }

  for (const edge of edges) {
    if (!locals.get(edge.caller)!.calls.get(edge.call)) continue;
    connect(edge);
    if (edge.fallback) connect({ ...edge, kind: "miss", target: edge.fallback });
  }

  // One instruction may have two successors. Only the authenticated
  // edge contributes to its estimated hit count.
  const weights = new Map<CallEdge, PreparedCallFrequency>();
  const counts = new Map<IrFunction, number>();
  const remaining = new Map<Group, number>();
  const queue: Group[] = [];
  for (const group of groups.values()) {
    remaining.set(group, group.predecessors.size);
    if (!group.predecessors.size) queue.push(group);
    const exports = group.members.filter((fn) => fn.exported);
    // Source SCCs stand for an unknown caller, rather than inventing a
    // fresh external entry at every downstream function.
    for (const fn of exports) counts.set(fn, 1);
    if (!exports.length && !group.predecessors.size)
      for (const fn of group.members) counts.set(fn, 1 / group.members.length);
  }
  function add(map: Map<IrFunction, number>, fn: IrFunction, value: number) {
    map.set(fn, cap((map.get(fn) ?? 0) + value));
  }
  function record(edge: CallEdge, arrivals: number): number {
    const local = locals.get(edge.caller)!.calls.get(edge.call)!;
    const share = edge.kind === "unit" ? 1 : edge.kind === "miss" ? 1 - GUARDED_HIT_SHARE : GUARDED_HIT_SHARE;
    const count = cap(local * arrivals * share);
    weights.set(edge, { local, estimated: cap((weights.get(edge)?.estimated ?? 0) + count) });
    return count;
  }
  for (const group of queue) {
    if (group.internal.length) {
      const byCaller = new Map<IrFunction, CallEdge[]>();
      for (const edge of group.internal) {
        const outgoing = byCaller.get(edge.caller) ?? [];
        outgoing.push(edge);
        byCaller.set(edge.caller, outgoing);
      }
      let arrivals = new Map(
        group.members.flatMap((fn) => {
          const weight = counts.get(fn);
          return weight ? [[fn, weight] as const] : [];
        }),
      );
      for (let round = 0; round < MAX_RECURSION_ROUNDS && arrivals.size; round++) {
        const feedback = new Map<IrFunction, number>();
        const pending = [...arrivals.keys()];
        const processed = new Set<IrFunction>();
        // First visits can reach arbitrarily far across the SCC. Only
        // revisiting an already processed member spends a recursive round.
        for (const fn of pending) {
          processed.add(fn);
          const weight = arrivals.get(fn)!;
          for (const edge of byCaller.get(fn) ?? []) {
            const count = record(edge, weight);
            if (!count) continue;
            const target = edge.target;
            add(counts, target, count);
            if (processed.has(target)) add(feedback, target, count);
            else {
              if (!arrivals.has(target)) pending.push(target);
              add(arrivals, target, count);
            }
          }
        }
        arrivals = feedback;
      }
    }
    for (const edge of group.outgoing) {
      const count = record(edge, counts.get(edge.caller) ?? 0);
      if (count) add(counts, edge.target, count);
    }
    for (const follower of group.followers) {
      const count = remaining.get(follower)! - 1;
      remaining.set(follower, count);
      if (!count) queue.push(follower);
    }
  }
  return {
    call: (edge: CallEdge): PreparedCallFrequency =>
      weights.get(edge) ?? { local: locals.get(edge.caller)!.calls.get(edge.call) ?? 0, estimated: 0 },
    work: (fn: IrFunction) => locals.get(fn)!.work,
  };
}
