// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { BranchHint } from "../emit/branch-hint-section.js";
import { WasmEncoder } from "../emit/encoder.js";
import { readFunctionNames } from "../emit/name-section.js";
import { OP, SECTION } from "../emit/opcodes.js";
import type { WasmSection } from "../emit/wasm-sections.js";
import { MODULE_INIT_UNIT_NAME } from "../ir/modules/module-init.js";
import { codeImmediates, instructionReader, Reader } from "../wasm/code-immediates.js";

/** Consider startup arguments and numeric bounds in lifted closures. A name is a hint, never a proof of semantics. */
function candidates(names: Uint8Array, imports: number) {
  const functions = new Map<number, "startup" | "closure">();
  for (const [index, name] of readFunctionNames(names)) {
    if (
      name === MODULE_INIT_UNIT_NAME ||
      (name.startsWith(MODULE_INIT_UNIT_NAME + "_") && /^\d+$/.test(name.slice(MODULE_INIT_UNIT_NAME.length + 1)))
    )
      functions.set(index - imports, "startup");
    else if (/__closure_\d+/.test(name)) functions.set(index - imports, "closure");
  }
  return functions;
}

/** All globals are private and defined here. A mutable global can only be read by code. */
function globalReads(bodies: Uint8Array) {
  const read = new Set<number>();
  const input = new Reader(bodies);
  codeImmediates(
    bodies,
    (offset, op) => {
      if (op !== OP.global_get) return;
      input.pos = offset + 1;
      read.add(input.u32());
    },
    false,
  );
  return read;
}

const tag = [OP.i32_const, 1, OP.i32_shl, OP.i32_const, 1, OP.i32_or, OP.i64_extend_i32_u];
const direct = (op: number | undefined) => op === OP.call || op === OP.return_call;

function callArgument(op: number, body: Uint8Array, at: number) {
  return (
    direct(body[at]) ||
    (op === OP.i32_const && direct(body[at + tag.length]) && tag.every((b, i) => body[at + i] === b))
  );
}

// Only ordered comparisons. Unsigned bounds commonly check addresses or array lengths.
// Keep those constants visible to the optimizer, along with tag checks and equality tests.
function bound(op: number, next: number | undefined) {
  if (next === undefined) return false;
  return op === OP.f64_const
    ? next >= OP.f64_lt && next <= OP.f64_ge
    : next === OP.i32_lt_s || next === OP.i32_le_s || next === OP.i32_gt_s || next === OP.i32_ge_s;
}

/** Keep the exact instruction, including NaN payloads, signed zero, and signed LEBs.
 * Leave boxing itself in the program, so it remains visible to the optimizer. */
function lift(
  body: Uint8Array,
  base: number,
  values: Uint8Array[],
  read: (index: number) => boolean,
  startup: boolean,
  hints: readonly BranchHint[],
) {
  const { r, valType, instruction } = instructionReader(body, undefined, false);
  for (let groups = r.u32(); groups; groups--) {
    r.u32();
    valType();
  }
  let out: WasmEncoder | undefined;
  let start = 0;
  let branch = 0;
  const moved: BranchHint[] = [];
  while (r.pos < body.length) {
    const at = r.pos;
    const op = instruction(0);
    const hint = hints[branch];
    if (hint?.offset === at) {
      if (op !== OP.if && op !== OP.br_if) throw new Error("expected hinted branch");
      // The pending slice [start, at) follows the bytes already written.
      moved.push({ offset: at - start + (out?.length ?? 0), usually: hint.usually });
      branch++;
    }
    if (op !== OP.i32_const && op !== OP.f64_const) continue;
    const next = body[r.pos];
    if (startup && next === OP.global_set) {
      // Only remove a pure immediate and its write together. Live stores stay fully visible.
      const index = new Reader(body);
      index.pos = r.pos + 1;
      if (read(index.u32())) continue;
      (out ??= new WasmEncoder()).bytes(body.subarray(start, at));
      r.pos = index.pos;
    } else {
      if (startup ? !callArgument(op, body, r.pos) : !bound(op, next)) continue;
      if (values.length === 4096) return false;
      (out ??= new WasmEncoder()).bytes(body.subarray(start, at));
      out.byte(OP.global_get);
      out.u32(base + values.length);
      values.push(body.subarray(at, r.pos));
    }
    start = r.pos;
  }
  if (!out) return;
  if (branch !== hints.length) throw new Error("unmatched branch hint");
  out.bytes(body.subarray(start));
  return { body: out.finish(), moved };
}

export function commandArguments(
  sections: WasmSection[],
  names: Uint8Array,
  base: number,
  hints: Map<number, readonly BranchHint[]>,
) {
  const bodies = sections.find(({ id }) => id === SECTION.code)?.content;
  if (!bodies) return;
  const imports = sections.find(({ id }) => id === SECTION.import);
  const imported = imports ? new Reader(imports.content).u32() : 0;
  const selected = candidates(names, imported);
  if (!selected.size) return;
  const input = new Reader(bodies);
  const count = input.u32();
  const values: Uint8Array[] = [];
  let reads: Set<number> | undefined;
  const read = (index: number) => (reads ??= globalReads(bodies)).has(index);
  let changed = false;
  const output = new WasmEncoder();
  output.u32(count);
  for (let i = 0; i < count; i++) {
    const body = input.blob();
    const choice = selected.get(i);
    const branches = hints.get(imported + i);
    const edit = choice && lift(body, base, values, read, choice === "startup", branches ?? []);
    if (edit === false) return;
    if (branches && edit) hints.set(imported + i, edit.moved);
    const result = edit?.body ?? body;
    changed ||= body !== result;
    output.u32(result.length);
    output.bytes(result);
  }
  if (changed) return { bodies: output.finish(), values };
}
