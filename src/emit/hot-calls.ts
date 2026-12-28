// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { OP } from "./opcodes.js";
import { WasmEncoder } from "./encoder.js";
import type { Direction, inspectWasmCode } from "./branch-hints.js";
import { type ArmOp, liveAtEntry } from "./cold-arm-flow.js";
import { armTypes, canRewriteCode, rewriteBodies, type FunctionFrame } from "./cold-arm-types.js";
import { closesBlock, codeImmediates, opensBlock, Reader } from "../wasm/code-immediates.js";

type Code = ReturnType<typeof inspectWasmCode>;
export type HotCall = readonly [caller: number, offset: number, callee: number];
/** Root function followed by the offset and target of each copied call.
 * The same helper can take a different arm at each of its callers. */
export type HotPath = readonly number[];
export type InlineProbe = { offset: number; path: HotPath };
type CopyPlan = {
  outlined?: Outlined;
  hotPaths?: readonly HotPath[];
  collect?: Map<number, InlineProbe[]>;
};
type Edit = { off: number; end: number; op: number; index: number; exitDepth?: number };
const maxTailWrapperBytes = 96;
// Only the late profile sees the final set of residual tail sites.
export function isProfiledCall(op: number | undefined, outlined: boolean) {
  return op === OP.call || (outlined && op === OP.return_call);
}
// Keep the training filter and hard limit on copied target bytes in sync.
export const MAX_HOT_BODY_BYTES = 768;
export const MAX_OUTLINED_BODY_BYTES = 4096;
// The late pass competes with the code already present in its caller.
const maxOutlinedCallerBytes = 8192;
function remainingCopyBudget(callerSize: number) {
  return Math.max(0, maxOutlinedCallerBytes - callerSize);
}
const maxLocals = 2000;

type Outlined = {
  directions: readonly (readonly Direction[] | undefined)[];
  copied: Map<number, Direction[]>;
};
type Body = {
  bytes: Uint8Array;
  frame: FunctionFrame;
  edits: Edit[];
  calls: Map<number, number>;
  live: bigint;
  copyable: boolean;
  hasTail?: boolean;
  hasHandler?: boolean;
};

// A tail transfer discards this frame before the target can raise an
// exception. Keep that boundary intact if a handler might intercept it.
function canCopy(root: Body, op: number, callee: Body | undefined, extra = 0): callee is Body {
  return (
    !!callee?.copyable &&
    root.frame.locals.length + extra + callee.frame.locals.length <= maxLocals &&
    (op !== OP.return_call || (!root.hasHandler && !callee.hasTail))
  );
}

function readIndex(f: Body, off: number) {
  const r = new Reader(f.bytes);
  r.pos = off + 1;
  const index = r.u32();
  return { index, end: r.pos };
}

// Only decoded instructions can confirm the requested edge. Keep unselected
// tail exits too, as callers may copy this body into an ordinary call site.
function recordCall(f: Body, j: number, off: number, op: number, depth: number, requested?: ReadonlySet<string>) {
  const { index, end } = readIndex(f, off);
  const selected = requested?.has(`${off},${index}`);
  if (selected) f.calls.set(off, index);
  if (op === OP.return_call) {
    if (f.bytes.length > maxTailWrapperBytes || f.hasTail || index === j) f.copyable = false;
    f.hasTail = true;
    f.edits.push({ off, end, op, index, exitDepth: depth });
  } else if (selected) f.edits.push({ off, end, op, index });
}

// Profile entries only control profitability. All instruction boundaries,
// indices, signatures and exit depths come from the current validated binary.
function inspect(code: Code, sites: readonly HotCall[], outlined: boolean) {
  const section = (id: number) => code.parts.find((p) => p.id === id)!.payload;
  if (!code.functions.length) return;
  const types = armTypes(section(1), section(3));
  if (!types) return;
  const edges = new Map<number, Set<string>>();
  const needed = new Set<number>();
  for (const [j, off, target] of sites) {
    if (!isProfiledCall(code.functions[j]?.body[off], outlined) || !code.functions[target] || j === target) continue;
    let row = edges.get(j);
    if (!row) edges.set(j, (row = new Set()));
    row.add(`${off},${target}`);
    needed.add(target);
  }
  const bodies = new Map<number, Body>();
  for (const j of new Set([...edges.keys(), ...needed])) {
    const bytes = code.functions[j]!.body;
    const frame = types.frame(j, bytes, maxLocals);
    if (frame)
      bodies.set(j, {
        bytes,
        frame,
        edits: [],
        calls: new Map(),
        live: -1n,
        copyable:
          bytes.length <= (outlined ? MAX_OUTLINED_BODY_BYTES : MAX_HOT_BODY_BYTES) &&
          !frame.locals.some((t) => t[0] === 0x7b),
      });
  }
  const ops: ArmOp[] = [];
  let depth = 0,
    previous = -1;
  codeImmediates(
    section(10),
    (at, op, sub, j) => {
      const f = bodies.get(j);
      if (!f) return;
      if (j !== previous) {
        ops.length = 0;
        depth = 0;
        previous = j;
      }
      const off = at - code.functions[j]!.start;
      if (op === OP.call || op === OP.return_call) {
        recordCall(f, j, off, op, depth, edges.get(j));
      } else if (op === OP.return && needed.has(j)) {
        f.edits.push({ off, end: off + 1, op, index: depth });
      } else if ((outlined || needed.has(j)) && op >= OP.local_get && op <= OP.local_tee) {
        f.edits.push({ off, op, ...readIndex(f, off) });
      }
      // A late copy must carry the hints of each nested body in emission order.
      if (outlined && (op === OP.if || op === OP.br_if)) {
        f.edits.push({ off, end: off, op, index: 0 });
      }
      // Collect only bounded callees with scratch slots. The outer end
      // completes the graph once, even when many callers copy this body.
      if (f.copyable && needed.has(j) && f.frame.params < f.frame.locals.length) {
        ops.push({ off, op, sub });
        if (op === OP.end && depth === 0) f.live = liveAtEntry(f.bytes, ops);
      }
      if (opensBlock(op)) depth++;
      if (closesBlock(op)) depth--;
      if (op === OP.try || op === OP.try_table) f.hasHandler = true;
      if (f.hasHandler || op === OP.throw_ref || op === OP.return_call_indirect || op === OP.return_call_ref)
        f.copyable = false;
    },
    false,
  );
  return bodies;
}

/** Rank only edges the copier can use. An unsupported tail transfer or
 * vector frame must not set the threshold for unrelated callees. */
export function hottestOutlinedCalls(code: Code, sites: { edge: HotCall; hits: number }[]): HotCall[] {
  if (!sites.length) return [];
  const bodies = inspect(
    code,
    sites.map((s) => s.edge),
    true,
  );
  if (!bodies) return [];
  const eligible = sites
    .filter(({ edge: [caller, off, target] }) => {
      const root = bodies.get(caller);
      const callee = bodies.get(target);
      return (
        root &&
        canCopy(root, root.bytes[off]!, callee) &&
        callee.bytes.length <= remainingCopyBudget(root.bytes.length) &&
        root.calls.get(off) === target
      );
    })
    .sort((a, b) => b.hits - a.hits);
  const peak = eligible[0]?.hits ?? 0;
  return eligible.filter(({ hits }) => hits * 3 >= peak).map(({ edge }) => edge);
}

// A site in a loop reuses its local slots. Recreate observable entry
// values, including null for a concrete nullable reference.
// Non-defaultable locals require definite assignment in the original body.
function reset(out: WasmEncoder, type: Uint8Array, index: number) {
  const tag = type[0]!;
  if (tag === 0x64) return;
  if (tag === 0x7f || tag === 0x7e) out.bytes([tag === 0x7f ? 0x41 : 0x42, 0]);
  else if (tag === 0x7d || tag === 0x7c) {
    out.byte(tag === 0x7d ? 0x43 : 0x44);
    out.bytes(new Uint8Array(tag === 0x7d ? 4 : 8));
  } else {
    out.byte(0xd0);
    out.bytes(tag === 0x63 ? type.subarray(1) : type);
  }
  out.byte(OP.local_set);
  out.u32(index);
}

// Keep the full encoding, including nullability and every byte of a heap
// index. A group's position follows its first occurrence in the body.
function localGroups(types: Uint8Array[], params: number, regroup: boolean) {
  const groups: { type: Uint8Array; slots: number[] }[] = [];
  const byType = new Map<string, (typeof groups)[number]>();
  for (let i = params; i < types.length; i++) {
    const type = types[i]!;
    const key = type.join(",");
    let group = byType.get(key);
    if (!group || (!regroup && group !== groups.at(-1))) {
      group = { type, slots: [] };
      byType.set(key, group);
      groups.push(group);
    }
    group.slots.push(i);
  }
  return groups;
}

function expand(
  j: number,
  root: Body,
  bodies: Map<number, Body>,
  outlined: Outlined | undefined,
  allow: ReadonlySet<string> | undefined,
  measure: boolean,
  canRegroup: boolean,
  remap?: number[],
): { bytes: Uint8Array; directions: Direction[]; probes: InlineProbe[] } | undefined {
  const slot = (index: number) => remap?.[index] ?? index;
  const extra: Uint8Array[] = [];
  const probes: InlineProbe[] = [];
  const route = [j];
  const path = new Set([j]);
  const out = new WasmEncoder();
  const directions: Direction[] = [];
  const callerBudget = outlined ? remainingCopyBudget(root.bytes.length) : 3072;
  let budget = callerBudget;
  function enter(target: Body, first: number) {
    const { frame } = target;
    out.byte(OP.block);
    out.i32(frame.signature);
    extra.push(...frame.locals);
    for (let i = frame.params; i > 0; i--) {
      out.byte(OP.local_set);
      out.u32(slot(first + i - 1));
    }
    for (let i = frame.params; i < frame.locals.length; i++) {
      if (target.live & (1n << BigInt(i))) reset(out, frame.locals[i]!, slot(first + i));
    }
  }
  function copy(id: number, f: Body, base: number) {
    let branch = 0;
    let pos = f.frame.start;
    for (const { off, end, op, index, exitDepth } of f.edits) {
      if (op === OP.if || op === OP.br_if) {
        directions.push(outlined?.directions[id]?.[branch++] ?? null);
        continue;
      }
      if (exitDepth !== undefined && base >= 0) {
        // This wrapper was entered by an ordinary call. Resume that caller
        // with the target's results, even from inside nested control flow.
        out.bytes(f.bytes.subarray(pos, off));
        out.byte(OP.call);
        out.u32(index);
        out.byte(OP.br);
        out.u32(exitDepth);
      } else if (f.calls.has(off)) {
        const target = bodies.get(index);
        if (
          !canCopy(root, op, target, extra.length) ||
          path.has(index) ||
          path.size > 3 ||
          target.bytes.length > budget
        )
          continue;
        const first = root.frame.locals.length + extra.length;
        // Demand at a helper's own entry says nothing about a specific
        // inlined copy. Keep the existing call for an unobserved route.
        if (allow && base >= 0 && !allow.has([...route, off, index].join(","))) continue;
        budget -= target.bytes.length;
        out.bytes(f.bytes.subarray(pos, off));
        // A block with the callee's signature consumes the already evaluated
        // arguments. Branches targeting the implicit function label now
        // target this block, including branches carrying multiple results.
        route.push(off, index);
        if (measure && base >= 0) probes.push({ offset: out.length, path: route.slice() });
        enter(target, first);
        path.add(index);
        copy(index, target, first);
        path.delete(index);
        route.length -= 2;
        // The block now holds the results of a tail call in the root.
        if (op === OP.return_call) out.byte(OP.return);
      } else if (base >= 0 || (remap && op >= OP.local_get && op <= OP.local_tee)) {
        out.bytes(f.bytes.subarray(pos, off));
        out.byte(op === OP.return ? OP.br : op);
        out.u32(op === OP.return ? index : slot(index + Math.max(base, 0)));
      } else continue;
      pos = end;
    }
    out.bytes(f.bytes.subarray(pos)); // original final end closes the typed block
  }
  copy(j, root, -1);
  if (budget === callerBudget) return;
  const local = new WasmEncoder();
  if (outlined) {
    const { locals, params } = root.frame;
    const types = locals.concat(extra);
    const groups = localGroups(types, params, !!remap);
    local.vector(groups, ({ type, slots }, e) => {
      e.u32(slots.length);
      e.bytes(type);
    });
    // Only retry a rejected late copy. Re-emitting with this permutation
    // charges actual LEB widths and relocates probes alongside instructions.
    if (canRegroup && local.length + out.length > maxOutlinedCallerBytes) {
      const indices: number[] = [];
      let next = params;
      for (const { slots } of localGroups(types, params, true)) for (const i of slots) indices[i] = next++;
      return expand(j, root, bodies, outlined, allow, measure, false, indices);
    }
  } else {
    local.u32(root.frame.groups + extra.length);
    local.bytes(root.bytes.subarray(root.frame.first, root.frame.start));
    for (const type of extra) {
      local.u32(1);
      local.bytes(type);
    }
  }
  for (const probe of probes) probe.offset += local.length;
  local.bytes(out.finish());
  return { bytes: local.finish(), directions, probes };
}

export function inlineHotCalls(
  binary: Uint8Array,
  code: Code,
  sites: readonly HotCall[],
  { outlined, hotPaths, collect }: CopyPlan = {},
) {
  if (!sites.length || !canRewriteCode(code.parts)) return binary;
  const bodies = inspect(code, sites, !!outlined);
  if (!bodies) return binary;
  const allow = hotPaths && new Set(hotPaths.map((route) => route.join(",")));
  const replacements = new Map<number, Uint8Array>();
  const canRegroup = !!outlined && canRewriteCode(code.parts, true);
  let growth = Math.floor(binary.length / (outlined ? 64 : 4)) + 4096;
  for (const [j, body] of bodies) {
    if (!body.calls.size) continue;
    const next = expand(j, body, bodies, outlined, allow, !!collect, canRegroup);
    if (!next || next.bytes.length - body.bytes.length > growth) continue;
    // Remapped locals and their declarations can make the final body
    // larger than the sum of input sizes. Reject the whole copy together
    // with its relocated hints if it overshoots.
    if (outlined && next.bytes.length > maxOutlinedCallerBytes) continue;
    growth -= next.bytes.length - body.bytes.length;
    replacements.set(j, next.bytes);
    outlined?.copied.set(j, next.directions);
    if (next.probes.length) collect?.set(j, next.probes);
  }
  const result = rewriteBodies(binary, code, replacements);
  // A rejected rewrite has none of the proposed probe offsets.
  if (result === binary) collect?.clear();
  return result;
}
