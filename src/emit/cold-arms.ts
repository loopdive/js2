// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { WasmEncoder } from "./encoder.js";
import type { inspectWasmCode } from "./branch-hints.js";
import { Reader, codeImmediates } from "../wasm/code-immediates.js";
import { coldArmPlans, type ArmOp, type ColdArmPlan } from "./cold-arm-flow.js";
import { armTypes, customName, canRewriteCode } from "./cold-arm-types.js";

type Code = ReturnType<typeof inspectWasmCode>;
type Helper = { signature: number; body: Uint8Array };

function signature(plan: ColdArmPlan, locals: Uint8Array[]) {
  const out = new WasmEncoder();
  out.byte(0x60);
  out.vector(plan.inputs, (id) => out.bytes(locals[id]!));
  out.u32(plan.outputs.length + Number(plan.result.length > 0));
  out.bytes(plan.result);
  for (const id of plan.outputs) out.bytes(locals[id]!);
  return out.finish();
}

function helperBody(body: Uint8Array, plan: ColdArmPlan, locals: Uint8Array[]) {
  const ids = new Map([...plan.inputs, ...plan.scratch].map((id, i) => [id, i]));
  const out = new WasmEncoder();
  out.vector(plan.scratch, (id) => {
    out.u32(1);
    out.bytes(locals[id]!);
  });
  // The inner block replaces the caller's exit label. The outer one
  // joins normal completion (0) and an early exit (1) before live-outs.
  if (plan.resume !== undefined) out.bytes([2, 0x7f, 2, 0x40]);
  let pos = plan.start;
  for (const { off, end, op, index } of plan.accesses) {
    out.bytes(body.subarray(pos, off));
    out.byte(op);
    out.u32(op === 12 || op === 13 ? index : ids.get(index)!);
    pos = end;
  }
  out.bytes(body.subarray(pos, plan.end));
  if (plan.resume !== undefined) out.bytes([0x41, 0, 12, 1, 11, 0x41, 1, 11]);
  for (const id of plan.outputs) {
    out.byte(0x20);
    out.u32(ids.get(id)!);
  }
  out.byte(11);
  return out.finish();
}

function helperPool(typeCount: number, functionCount: number) {
  const types: Uint8Array[] = [],
    helpers: Helper[] = [];
  const typeIds = new Map<string, number>(),
    functions = new Map<string, number>();
  function intern(body: Uint8Array, plan: ColdArmPlan, locals: Uint8Array[]) {
    const sig = signature(plan, locals),
      key = sig.join(",");
    let type = typeIds.get(key);
    if (type === undefined) {
      type = typeCount + types.length;
      typeIds.set(key, type);
      types.push(sig);
    }
    const code = helperBody(body, plan, locals);
    const identity = type + "/" + code.join(",");
    let index = functions.get(identity);
    if (index === undefined) {
      index = functionCount + helpers.length;
      helpers.push({ signature: type, body: code });
      functions.set(identity, index);
    }
    return index;
  }
  return { types, helpers, intern };
}

function rewrite(
  fn: Code["functions"][number],
  plans: ColdArmPlan[],
  locals: Uint8Array[],
  pool: ReturnType<typeof helperPool>,
) {
  const out = new WasmEncoder(),
    sources: (number | null)[] = [];
  let pos = 0,
    branch = 0;
  for (const plan of plans) {
    out.bytes(fn.body.subarray(pos, plan.start));
    for (const id of plan.inputs) {
      out.byte(0x20);
      out.u32(id);
    }
    out.byte(0x10);
    out.u32(pool.intern(fn.body, plan, locals));
    // The arm's stack result remains below the returned live locals.
    for (let i = plan.outputs.length - 1; i >= 0; i--) {
      out.byte(0x21);
      out.u32(plan.outputs[i]!);
    }
    while (branch < fn.offsets.length && fn.offsets[branch]! < plan.start) sources.push(branch++);
    while (branch < fn.offsets.length && fn.offsets[branch]! < plan.end) branch++;
    if (plan.resume !== undefined) {
      // Restore both exits' live locals before transferring control.
      out.byte(13);
      out.u32(plan.resume);
      sources.push(null);
    }
    pos = plan.end;
  }
  out.bytes(fn.body.subarray(pos));
  while (branch < fn.offsets.length) sources.push(branch++);
  return { body: out.finish(), sources };
}

function extend(out: WasmEncoder, bytes: Uint8Array, size: number) {
  const r = new Reader(bytes);
  out.u32(r.u32() + size);
  out.bytes(bytes.subarray(r.pos));
}

function writeNames(out: WasmEncoder, payload: Uint8Array, first: number, count: number) {
  const r = new Reader(payload);
  r.blob();
  out.name("name");
  let added = false;
  while (r.pos < payload.length) {
    const tag = r.byte(),
      bytes = r.blob();
    out.section(tag, (s) => {
      if (tag !== 1 || added) return s.bytes(bytes);
      extend(s, bytes, count);
      for (let i = first; i < first + count; i++) {
        s.u32(i);
        s.name("__cold_continuation_" + i);
      }
      added = true;
    });
  }
}

function emit(binary: Uint8Array, code: Code, pool: ReturnType<typeof helperPool>, bodies: Uint8Array[]) {
  const { helpers, types } = pool;
  const out = new WasmEncoder();
  out.bytes(binary.subarray(0, 8));
  for (const { id, payload } of code.parts) {
    out.section(id, (s) => {
      if (id === 1) {
        extend(s, payload, types.length);
        for (const type of types) s.bytes(type);
      } else if (id === 3) {
        extend(s, payload, helpers.length);
        for (const h of helpers) s.u32(h.signature);
      } else if (id === 10) {
        s.u32(bodies.length + helpers.length);
        const writeBody = (body: Uint8Array) => {
          s.u32(body.length);
          s.bytes(body);
        };
        for (const body of bodies) writeBody(body);
        for (const h of helpers) writeBody(h.body);
      } else if (id === 0 && customName(payload) === "name") {
        writeNames(s, payload, bodies.length, helpers.length);
      } else s.bytes(payload);
    });
  }
  return out.finish();
}

/** Only final, named standalone binaries. Do not invalidate relocations,
 * source mappings or other instruction-offset metadata. */
export function outlineColdArms(binary: Uint8Array, code: Code, masks: ReadonlyMap<number, readonly number[]>) {
  if (!masks.size) return;
  if (!canRewriteCode(code.parts)) return;
  const section = (id: number) => code.parts.find((p) => p.id === id)!.payload;
  const types = armTypes(section(1), section(3));
  if (!types) return;
  const ops = new Map<number, ArmOp[]>();
  for (const j of masks.keys()) ops.set(j, []);
  codeImmediates(
    section(10),
    (offset, op, sub, j) => {
      ops.get(j)?.push({ off: offset - code.functions[j]!.start, op, sub });
    },
    false,
  );
  const pool = helperPool(types.count, code.functions.length);
  const bodies = code.functions.map((f) => f.body);
  const sources = new Map<number, (number | null)[]>();
  for (const [j, mask] of masks) {
    const fn = code.functions[j]!,
      locals = types.frame(j, fn.body)?.locals;
    if (!locals) continue;
    const cold = new Map<number, number>();
    for (const [i, bits] of mask.entries()) if (bits) cold.set(fn.offsets[i]!, bits);
    const plans = coldArmPlans(fn.body, ops.get(j)!, cold, locals);
    if (!plans.length) continue;
    const result = rewrite(fn, plans, locals, pool);
    bodies[j] = result.body;
    sources.set(j, result.sources);
  }
  if (pool.helpers.length) return { binary: emit(binary, code, pool, bodies), sources };
}
