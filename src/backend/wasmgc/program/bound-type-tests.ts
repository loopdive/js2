// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { holding, mayContain, seek } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";

const BLOCKS = seek(["block"]);

const testsReferences = holding("br_on_non_null");

type Block = Extract<NeutralInstr, { op: "block" }>;

// Only the original five-operand binder tail may be deferred. Keep the
// local.tee that records the raw (possibly null) value for other consumers.
function bound(block: Block) {
  if (block.blockType.kind !== "val" || block.blockType.type.kind !== "eqref") return;
  const ops = block.body;
  const [field, save, skip, base, key, diagnostic, slot, call] = ops.slice(-8);
  if (
    field?.op !== "record.get" ||
    field.field !== PROP_ENTRY_FIELD.value ||
    save?.op !== "local.tee" ||
    skip?.op !== "br_on_non_null" ||
    skip.depth !== 0 ||
    (base?.op !== "local.get" && base?.op !== "global.get") ||
    key?.op !== "global.get" ||
    (diagnostic?.op !== "i32.const" && diagnostic?.op !== "local.get") ||
    slot?.op !== "i32.const" ||
    call?.op !== "call"
  )
    return;
  if (ops.length !== 10 && ops.length !== 11) return;
  const view = ops[0],
    read = ops.at(-9);
  if (
    (view?.op !== "local.get" && view?.op !== "global.get") ||
    (ops.length === 10 ? read?.op !== "record.get" : ops[1]?.op !== "i32.const" || read?.op !== "sequence.get")
  )
    return;
  return ops.slice(-5);
}

// The inliner first pushes the remaining arguments, then pops the frame
// in reverse order. No user operation, global read, exceptional edge or
// observation of the method result may cross the deferred call.
function forward(ops: NeutralInstr[], at: number, fallback: NeutralInstr[]) {
  let pos = at + 1;
  while (ops[pos]?.op === "local.get") pos++;
  const methodAt = pos + (pos - at - 1);
  const method = ops[methodAt];
  if (method?.op !== "local.set") return;
  const writes = new Set<number>();
  while (ops[pos]?.op === "local.set") {
    const store = ops[pos++]!;
    if (store.op !== "local.set" || writes.has(store.index)) return;
    writes.add(store.index);
  }
  if (methodAt >= pos || fallback.some((o) => o.op === "local.get" && writes.has(o.index))) return;
  const chain: Block[] = [];
  let head = ops[pos];
  while (head?.op === "block" && head.blockType.kind !== "type" && chain.length < 4) {
    chain.push(head);
    head = head.body[0];
  }
  const last = chain.pop();
  if (!last || last.blockType.kind !== "empty") return;
  const [get, test, invert, fail] = last.body;
  if (
    get?.op !== "local.get" ||
    get.index !== method.index ||
    test?.op !== "object.is" ||
    test.type < 0 ||
    invert?.op !== "i32.eqz" ||
    fail?.op !== "br_if" ||
    fail.depth !== 0
  )
    return;

  // A test for a declared type succeeds only for a non-null payload. A non-null
  // mismatch uses the original miss directly. On null, bind once and rejoin
  // the same guard with the bound value in the original method local.
  const exit: NeutralInstr = { op: "br_if", depth: 1 };
  const guard: Block = {
    op: "block",
    blockType: { kind: "empty" },
    body: [
      get,
      test,
      { op: "br_if", depth: 0 },
      get,
      { op: "object.is_null" },
      invert,
      exit,
      ...fallback,
      { op: "local.tee", index: method.index },
      test,
      invert,
      exit,
    ],
  };
  let next: Block = { ...last, body: [guard, ...last.body.slice(4)] };
  for (const block of chain.reverse()) next = { ...block, body: [next, ...block.body.slice(1)] };
  return { pos, next };
}

export function fuseBoundTypeTests<M extends PhysicalModuleStorage<NeutralInstr>>(mod: M): M {
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
    if (!mayContain(ops, BLOCKS)) return ops;
    const known = memo.get(ops);
    if (known) return known;
    const out = ops.map((op) => rewriteChildren(op, rewrite));
    memo.set(ops, out);
    for (const [i, op] of out.entries()) {
      if (op.op !== "block") continue;
      const fallback = bound(op);
      const fused = fallback && forward(out, i, fallback);
      if (!fused) continue;
      out[i] = { ...op, body: op.body.slice(0, -6) };
      out[fused.pos] = fused.next;
    }
    return out;
  }
  const functions = mod.functions.map((fn) => (testsReferences(fn.body) ? withBody(fn, rewrite(fn.body)) : fn));
  return { ...mod, functions };
}
