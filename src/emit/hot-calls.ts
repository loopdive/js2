// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { WasmEncoder } from "./encoder.js";
import type { Direction, inspectWasmCode } from "./branch-hints.js";
import { type ArmOp, liveAtEntry } from "./cold-arm-flow.js";
import { armTypes, canRewriteCode, rewriteBodies, type FunctionFrame } from "./cold-arm-types.js";
import { codeImmediates, Reader } from "../wasm/code-immediates.js";

type Code = ReturnType<typeof inspectWasmCode>;
export type HotCall = readonly [caller: number, offset: number, callee: number];
type Edit = { off: number; end: number; op: number; index: number };
// Keep the training filter and hard limit on copied target bytes in sync.
export const MAX_HOT_BODY_BYTES = 768;
export const MAX_OUTLINED_BODY_BYTES = 4096;
const maxLocals = 2000;

type Outlined = {
  directions: readonly (readonly Direction[] | undefined)[];
  copied: Map<number, Direction[]>;
};
type Body = { bytes: Uint8Array; frame: FunctionFrame; edits: Edit[]; live: bigint; copyable: boolean };

// Profile entries only control profitability. All instruction boundaries,
// indices, signatures and exit depths come from the current validated binary.
function inspect(code: Code, sites: readonly HotCall[], outlined: boolean) {
  const section = (id: number) => code.parts.find((p) => p.id === id)!.payload;
  if (!code.functions.length) return;
  const types = armTypes(section(1), section(3));
  if (!types) return;
  const edges = new Map<number, Map<number, number>>();
  const needed = new Set<number>();
  for (const [j, off, target] of sites) {
    if (code.functions[j]?.body[off] !== 0x10 || !code.functions[target] || j === target) continue;
    let row = edges.get(j);
    if (!row) edges.set(j, (row = new Map()));
    row.set(off, target);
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
      if (op === 16 || (needed.has(j) && (op === 15 || (op >= 32 && op <= 34)))) {
        const r = new Reader(f.bytes);
        r.pos = off + 1;
        const index = op === 15 ? depth : r.u32();
        if (op !== 16 || edges.get(j)?.get(off) === index) f.edits.push({ off, end: r.pos, op, index });
      }
      // A late copy must carry the hints of each nested body in emission order.
      if (outlined && (op === 4 || op === 13)) {
        f.edits.push({ off, end: off, op, index: 0 });
      }
      // Collect only bounded callees with scratch slots. The outer end
      // completes the graph once, even when many callers copy this body.
      if (f.copyable && needed.has(j) && f.frame.params < f.frame.locals.length) {
        ops.push({ off, op, sub });
        if (op === 11 && depth === 0) f.live = liveAtEntry(f.bytes, ops);
      }
      if (op === 2 || op === 3 || op === 4) depth++;
      if (op === 11) depth--;
      // Tail transfers and exceptional handler depths cannot be translated
      // into an ordinary block exit. Such a function can still be a caller.
      if ([6, 7, 9, 10, 18, 19, 21, 24, 25, 31].includes(op)) f.copyable = false;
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
    .filter(({ edge: [caller, , target] }) => bodies.has(caller) && bodies.get(target)?.copyable)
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
  out.byte(0x21);
  out.u32(index);
}

function expand(j: number, root: Body, bodies: Map<number, Body>, outlined?: Outlined) {
  const extra: Uint8Array[] = [];
  const path = new Set([j]);
  const out = new WasmEncoder();
  const directions: Direction[] = [];
  const callerBudget = outlined ? 8192 : 3072;
  let budget = callerBudget;
  function copy(id: number, f: Body, base: number) {
    let branch = 0;
    let pos = f.frame.start;
    for (const { off, end, op, index } of f.edits) {
      if (op === 4 || op === 13) {
        directions.push(outlined?.directions[id]?.[branch++] ?? null);
        continue;
      }
      if (op === 16) {
        const target = bodies.get(index);
        if (!target?.copyable || path.has(index) || path.size > 3 || target.bytes.length > budget) continue;
        const frame = target.frame;
        const first = root.frame.locals.length + extra.length;
        if (first + frame.locals.length > maxLocals) continue;
        budget -= target.bytes.length;
        out.bytes(f.bytes.subarray(pos, off));
        // A block with the callee's signature consumes the already evaluated
        // arguments. Branches targeting the implicit function label now
        // target this block, including branches carrying multiple results.
        out.byte(2);
        out.i32(frame.signature);
        extra.push(...frame.locals);
        for (let i = frame.params; i > 0; i--) {
          out.byte(0x21);
          out.u32(first + i - 1);
        }
        for (let i = frame.params; i < frame.locals.length; i++) {
          if (target.live & (1n << BigInt(i))) reset(out, frame.locals[i]!, first + i);
        }
        path.add(index);
        copy(index, target, first);
        path.delete(index);
      } else if (base >= 0) {
        out.bytes(f.bytes.subarray(pos, off));
        out.byte(op === 15 ? 12 : op);
        out.u32(op === 15 ? index : index + base);
      } else continue;
      pos = end;
    }
    out.bytes(f.bytes.subarray(pos)); // original final end closes the typed block
  }
  copy(j, root, -1);
  if (budget === callerBudget) return;
  const local = new WasmEncoder();
  local.u32(root.frame.groups + extra.length);
  local.bytes(root.bytes.subarray(root.frame.first, root.frame.start));
  for (const type of extra) {
    local.u32(1);
    local.bytes(type);
  }
  local.bytes(out.finish());
  return { bytes: local.finish(), directions };
}

export function inlineHotCalls(binary: Uint8Array, code: Code, sites: readonly HotCall[], outlined?: Outlined) {
  if (!sites.length || !canRewriteCode(code.parts)) return binary;
  const bodies = inspect(code, sites, !!outlined);
  if (!bodies) return binary;
  const replacements = new Map<number, Uint8Array>();
  let growth = Math.floor(binary.length / (outlined ? 64 : 4)) + 4096;
  for (const [j, body] of bodies) {
    if (!body.edits.some((e) => e.op === 16)) continue;
    const next = expand(j, body, bodies, outlined);
    if (!next || next.bytes.length - body.bytes.length > growth) continue;
    growth -= next.bytes.length - body.bytes.length;
    replacements.set(j, next.bytes);
    outlined?.copied.set(j, next.directions);
  }
  return rewriteBodies(binary, code, replacements);
}
