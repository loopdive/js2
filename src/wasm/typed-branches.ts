// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { WasmEncoder } from "../emit/encoder.js";
import type { inspectWasmCode } from "../emit/branch-hints.js";
import { armTypes, canRewriteCode, rewriteBodies } from "./cold-arm-types.js";
import { codeImmediates, Reader } from "./code-immediates.js";

type Code = ReturnType<typeof inspectWasmCode>;
export type TypedBranch = readonly [caller: number, offset: number, base: number, leaf: number];
type Site = {
  j: number;
  off: number;
  end: number;
  prev: number;
  local: number;
  base: number;
  leaves: readonly number[];
  source: number;
};

// Only duplicate a local read, never the producer of a tee. Decode on the
// actual module even if the training and target binaries happen to agree.
export function typedBranchSites(code: Code) {
  const sites: Site[] = [];
  if (!code.functions.length || !canRewriteCode(code.parts)) return sites;
  const section = (id: number) => code.parts.find((p) => p.id === id)!.payload;
  const types = armTypes(section(1), section(3));
  if (!types?.finalDescendants.size) return sites;
  let previous = -1,
    caller = -1,
    locals: Uint8Array[] | undefined;
  codeImmediates(
    section(10),
    (at, op, sub, j) => {
      const { start, body } = code.functions[j]!;
      const off = at - start,
        prev = previous;
      previous = op === 0x20 || op === 0x22 ? off : -1;
      if (op !== 0xfb || sub !== 20 || prev < 0) return;
      const r = new Reader(body);
      r.pos = prev + 1;
      const local = r.u32();
      if (r.pos !== off) return;
      r.byte();
      r.u32();
      const base = r.sleb(),
        leaves = types.finalDescendants.get(base);
      if (!leaves || leaves.length > 16) return;
      if (caller !== j) {
        caller = j;
        locals = types.frame(j, body)?.locals;
      }
      const type = locals?.[local];
      if (!type) return;
      const ref = new Reader(type);
      const tag = ref.byte();
      const heap = tag === 0x63 || tag === 0x64 ? ref.sleb() : tag - 128;
      // Concrete structs, structref and eqref are below eq. Widen anyref
      // only when the original local can actually contain a non-eq value.
      if (heap < 0 && ![-18, -19, -21].includes(heap)) return;
      sites.push({ j, off, end: r.pos, prev, local, base, leaves, source: heap === -18 ? 0x6e : 0x6d });
    },
    false,
  );
  return sites;
}

// Match only adjacent instructions. An intervening pure global comparison
// can fail early if it exits to the very same label with the same stack.
function checkedCast(body: Uint8Array, site: Site) {
  const r = new Reader(body);
  r.pos = site.end;
  if (r.byte() !== 0x45 || r.byte() !== 0x0d) return;
  const depth = r.u32(),
    first = r.pos;
  if (body[r.pos] === 0x23) {
    r.byte();
    r.u32();
    if (r.byte() !== 0x41) return;
    r.sleb();
    if (r.byte() !== 0x47 || r.byte() !== 0x0d || r.u32() !== depth) return;
  }
  const guard = body.subarray(first, r.pos);
  if (r.byte() !== 0x20 || r.u32() !== site.local) return;
  if (r.byte() !== 0xfb || r.u32() !== 22 || r.sleb() !== site.base) return;
  return { depth, guard, end: r.pos };
}

function specialize(body: Uint8Array, site: Site, leaf: number, fuse: boolean) {
  const out = new WasmEncoder();
  const cast = fuse && checkedCast(body, site);
  if (!cast) {
    // The test itself consumes the value produced by local.get or local.tee.
    out.bytes([0xfb, 20]);
    out.i32(leaf);
    out.bytes([4, 0x7f, 0x41, 1, 5, 0x20]);
    out.u32(site.local);
    out.bytes(body.subarray(site.off, site.end));
    out.byte(11);
    return { start: site.off, end: site.end, bytes: out.finish() };
  }
  if (body[site.prev] === 0x22) {
    out.byte(0x21);
    out.u32(site.local);
  }
  out.bytes(cast.guard);
  // A single reference result is a block type in its own right. No added
  // signatures or shifted indices. Both success edges supply the cast value.
  out.bytes([2, 0x64]);
  out.i32(site.base);
  out.byte(0x20);
  out.u32(site.local);
  for (const type of [leaf, site.base]) {
    out.bytes([0xfb, 24, 1, 0, site.source]);
    out.i32(type);
  }
  out.bytes([0x1a, 0x0c]);
  out.u32(cast.depth + 1);
  out.byte(11);
  return { start: site.prev, end: cast.end, bytes: out.finish() };
}

export function specializeTypedBranches(binary: Uint8Array, code: Code, hints: readonly TypedBranch[]) {
  if (!hints.length) return binary;
  const selected = new Map(hints.map(([j, off, base, leaf]) => [`${j}:${off}:${base}`, leaf]));
  const sites = typedBranchSites(code);
  const fused = rewrite(binary, code, sites, selected, true);
  // A br_if may carry implicit label arguments below the condition. If
  // the new block hides them, validate and keep the independent boolean
  // rewrites instead. The retry never changes the original branch stack.
  return fused === binary ? rewrite(binary, code, sites, selected, false) : fused;
}

function rewrite(binary: Uint8Array, code: Code, sites: Site[], selected: Map<string, number>, fuse: boolean) {
  const replacements = new Map<number, Uint8Array>();
  let growth = Math.floor(binary.length / 64) + 4096;
  let caller = -1,
    pos = 0,
    out = new WasmEncoder();
  function flush() {
    if (caller < 0) return;
    out.bytes(code.functions[caller]!.body.subarray(pos));
    replacements.set(caller, out.finish());
  }
  for (const site of sites) {
    const { j, off, base, leaves } = site;
    const leaf = selected.get(`${j}:${off}:${base}`);
    if (leaf === undefined || !leaves.includes(leaf)) continue;
    const body = code.functions[j]!.body;
    const edit = specialize(body, site, leaf, fuse);
    const cost = edit.bytes.length - (edit.end - edit.start);
    if (cost > growth || (caller === j && edit.start < pos)) continue;
    if (caller !== j) {
      flush();
      caller = j;
      pos = 0;
      out = new WasmEncoder();
    }
    growth -= cost;
    out.bytes(body.subarray(pos, edit.start));
    out.bytes(edit.bytes);
    pos = edit.end;
  }
  flush();
  return rewriteBodies(binary, code, replacements);
}
