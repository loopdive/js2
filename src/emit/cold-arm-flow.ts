// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { Reader } from "../wasm/code-immediates.js";

/** Instruction boundaries from codeImmediates, relative to the locals vector. */
export interface ArmOp {
  off: number;
  op: number;
  sub?: number;
}

export interface ColdArmPlan {
  start: number;
  end: number;
  inputs: number[];
  scratch: number[];
  outputs: number[];
  result: Uint8Array;
  /** The helper returns a flag below the live locals for this one outer void label. */
  resume?: number;
  accesses: { off: number; end: number; op: number; index: number }[];
}

interface Flow extends ArmOp {
  end: number;
  alternate?: number;
  owner?: number;
  local?: number;
  /** Indices of label openers. -1 denotes the function label. */
  targets?: number[];
  predecessors: number[];
  live: bigint;
}

/** Resolve labels while their enclosing frames are still on the stack. */
function controlFlow(body: Uint8Array, ops: readonly ArmOp[]) {
  const flow: Flow[] = ops.map((a) => ({ ...a, end: -1, predecessors: [], live: 0n }));
  const stack: number[] = [];
  const r = new Reader(body);
  const target = () => stack.at(-1 - r.u32()) ?? -1;
  for (const [i, a] of flow.entries()) {
    const { op, sub, off } = a;
    r.pos = off + 1;
    // Handler edges would make writes observable even on exceptional exits.
    if ([6, 7, 9, 0x18, 0x19, 0x1f].includes(op)) return;
    if (op === 2 || op === 3 || op === 4) stack.push(i);
    else if (op === 5) {
      a.owner = stack.at(-1)!;
      flow[a.owner]!.alternate = i;
    } else if (op === 11 && stack.length) {
      const frame = flow[stack.pop()!]!;
      frame.end = i;
      if (frame.alternate !== undefined) flow[frame.alternate]!.end = i;
    } else if (op === 12 || op === 13 || op === 0xd5 || op === 0xd6) a.targets = [target()];
    else if (op === 14)
      a.targets = Array.from({ length: r.u32() + 1 }, target); // includes default
    else if (op === 0xfb && (sub === 24 || sub === 25)) {
      r.u32(); // br_on_cast / br_on_cast_fail subopcode
      r.byte(); // cast flags
      a.targets = [target()];
    } else if ([15, 18, 19, 21].includes(op))
      a.targets = [-1]; // return or tail call
    else if (op >= 0x20 && op <= 0x22) a.local = r.u32();
  }
  return flow;
}

/** Backwards may-liveness. Each local.get seeds one bit. Writes kill that
 * bit on their path, and a loop backedge can grow any earlier live set. */
function liveLocals(flow: Flow[]) {
  const todo: number[] = [];
  const pending = new Uint8Array(flow.length);
  for (const [i, a] of flow.entries()) {
    const edge = (to: number) => flow[to]?.predecessors.push(i);
    if (a.op === 4) edge((a.alternate ?? a.end) + 1);
    if (a.op === 5) edge(a.end + 1);
    for (const t of a.targets ?? []) {
      if (t >= 0) edge(flow[t]!.op === 3 ? t + 1 : flow[t]!.end + 1);
    }
    // No fallthrough from unreachable, else, throw(_ref), br(_table) or returns.
    if (![0, 5, 8, 10, 12, 14, 15, 18, 19, 21].includes(a.op)) edge(i + 1);
    if (a.op === 0x20) {
      a.live = 1n << BigInt(a.local!);
      pending[i] = 1;
      todo.push(i);
    }
  }
  while (todo.length) {
    const i = todo.pop()!;
    pending[i] = 0;
    const { live, predecessors } = flow[i]!;
    for (const k of predecessors) {
      const p = flow[k]!;
      const kill = p.op === 0x21 || p.op === 0x22 ? 1n << BigInt(p.local!) : 0n;
      const merged = p.live | (live & ~kill);
      if (merged === p.live) continue;
      p.live = merged;
      if (!pending[k]) todo.push(k);
      pending[k] = 1;
    }
  }
}

/** Bits for locals that may be read before their first write. Unknown
 * control flow conservatively keeps every initial value observable. */
export function liveAtEntry(body: Uint8Array, ops: readonly ArmOp[]): bigint {
  const flow = controlFlow(body, ops);
  if (!flow) return -1n;
  liveLocals(flow);
  return flow[0]?.live ?? -1n;
}

// A non-null scratch reference has no default. Unlike liveness, Wasm
// initialization is lexical: a write inside a nested block cannot initialize
// a subsequent read in its parent, even if all paths perform that write.
function initialized(
  flow: Flow[],
  first: number,
  stop: number,
  scratch: number[],
  outputs: number[],
  locals: readonly Uint8Array[],
) {
  const required = new Set(scratch.filter((id) => locals[id]![0] === 0x64));
  if (!required.size) return true;
  const scopes: number[][] = [[]];
  for (let i = first; i < stop; i++) {
    const { op, local } = flow[i]!;
    if (op === 5 || op === 11) for (const id of scopes.pop()!) required.add(id);
    if (op === 2 || op === 3 || op === 4 || op === 5) scopes.push([]);
    if (local === undefined || !required.has(local)) continue;
    if (op === 0x20) return false;
    required.delete(local);
    scopes.at(-1)!.push(local);
  }
  return !outputs.some((id) => required.has(id));
}

function planArm(
  body: Uint8Array,
  flow: Flow[],
  first: number,
  stop: number,
  result: Uint8Array,
  locals: readonly Uint8Array[],
): ColdArmPlan | undefined {
  const start = flow[first]!.off;
  const end = flow[stop]!.off;
  // Even a short fallback can carry a complete dynamic operation. Reserve
  // enough space for the call before computing its local traffic.
  if (end - start < 20) return;
  const accesses: ColdArmPlan["accesses"] = [];
  const reads = new Set<number>();
  const writes = new Set<number>();
  let resume: number | undefined,
    depth = 0;
  let liveOut = flow[stop]!.live;
  for (let i = first; i < stop; i++) {
    const { targets, local, off, op } = flow[i]!;
    if (op === 2 || op === 3 || op === 4) depth++;
    if (op === 11) depth--;
    if (targets?.some((t) => t < first)) {
      // A sequence of failed checks can share one exit. Only plain branches
      // to the end of one void block can resume without a stack payload.
      if ((op !== 12 && op !== 13) || result.length) return;
      const label = flow[targets[0]!]!;
      if (label?.op !== 2 || body[label.off + 1] !== 0x40) return;
      const at = new Reader(body);
      at.pos = off + 1;
      const outer = at.u32() - depth;
      if (resume !== undefined && resume !== outer) return;
      resume = outer;
      liveOut |= flow[label.end + 1]!.live;
      accesses.push({ off, end: flow[i + 1]!.off, op, index: depth });
    }
    if (local === undefined) continue;
    accesses.push({ off, end: flow[i + 1]!.off, op, index: local });
    (op === 0x20 ? reads : writes).add(local);
  }

  const liveIn = (id: number) => !!(flow[first]!.live & (1n << BigInt(id)));
  const outputs = [...writes].filter((id) => liveOut & (1n << BigInt(id)));
  // Keep even unreachable read-only references as parameters: a non-null
  // parameter turned into a scratch local would require initialization.
  const params = new Set([...reads].filter((id) => !writes.has(id) || liveIn(id)));
  // A conditional write may need to return the old value on the other path,
  // even when the arm contains no explicit read of that local.
  for (const id of outputs) if (liveIn(id)) params.add(id);
  if (params.size > 24 || outputs.length > 12) return;
  const scratch = [...writes].filter((id) => !params.has(id));
  if (!initialized(flow, first, stop, scratch, outputs, locals)) return;
  if (resume !== undefined) {
    // A scratch reference initialized inside the new block is not
    // definitely assigned outside it, even on a fallthrough.
    if (outputs.some((id) => !params.has(id) && locals[id]![0] === 0x64)) return;
    result = Uint8Array.of(0x7f);
  }
  // Budget against the actual replacement in the caller, including local
  // indices above 127 and the extra continuation branch. Keep the original
  // threshold for long arms with a large live set.
  if (end - start < 48) {
    const localCost = (id: number) => (id < 128 ? 2 : id < 16384 ? 3 : 4);
    let cost = 4 + (resume === undefined ? 0 : 4);
    for (const id of params) cost += localCost(id);
    for (const id of outputs) cost += localCost(id);
    if (end - start - cost < 16) return;
  }
  return { start, end, inputs: [...params], scratch, outputs, result, accesses, resume };
}

/** For validated bodies, prefer an enclosing complete arm over any nested
 * candidate. Cold bits at each if select then (1), else (2) or both (3). */
export function coldArmPlans(
  body: Uint8Array,
  ops: readonly ArmOp[],
  cold: ReadonlyMap<number, number>,
  locals: readonly Uint8Array[],
): ColdArmPlan[] {
  if (!cold.size) return [];
  const flow = controlFlow(body, ops);
  if (!flow) return [];
  liveLocals(flow);
  const plans: ColdArmPlan[] = [];
  for (let i = 0; i < flow.length; i++) {
    const a = flow[i]!;
    if (a.op !== 4 && a.op !== 5) continue;
    const owner = a.owner ?? i;
    const off = flow[owner]!.off;
    if (!((cold.get(off) ?? 0) & (a.op === 4 ? 1 : 2))) continue;
    // Indexed signatures may consume stack parameters. Only move arms
    // whose stack is isolated by an inline void or single-value blocktype.
    const type = body[off + 1]!;
    if (type < 0x40 || type >= 0x80) continue;
    const result = type === 0x40 ? new Uint8Array() : body.subarray(off + 1, flow[owner + 1]!.off);
    const stop = a.alternate ?? a.end;
    const plan = planArm(body, flow, i + 1, stop, result, locals);
    if (plan) {
      plans.push(plan);
      i = stop - 1;
    }
  }
  return plans;
}
