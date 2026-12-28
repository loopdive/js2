// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { canonicalTypes } from "../../src/backend/wasmgc/program/canonical-gc-types.js";
import { absoluteFuncIndex } from "./absolute-func-index.js";
import type { NeutralInstr, PlainInstr } from "../../src/wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../src/wasm/physical/module-reservations.js";
import type { Instr, WasmModule } from "../../src/ir/types.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../src/runtime/wasmgc/values/closure-layouts.js";
import { PROP_ENTRY_FIELD } from "../../src/runtime/wasmgc/values/object-layouts.js";
import { indexPhysicalTypes } from "../../src/wasm/physical/type-layout.js";
import { walkInstructionDag } from "../../src/wasm/model/instruction-walk.js";

/** Increment an exported counter on a diagnostic copy of a closed Prepared module. */
export function counter(
  mod: Pick<PhysicalModuleStorage<NeutralInstr | Instr>, "imports" | "globals" | "exports">,
  name: string,
): PlainInstr[] {
  if (mod.imports.some((entry) => entry.desc.kind === "global")) throw new Error("Expected no imported globals");
  const index = mod.globals.length;
  mod.globals.push({ name, type: { kind: "i32" }, mutable: true, init: [{ op: "i32.const", value: 0 }] });
  mod.exports.push({ name, desc: { kind: "global", index } });
  return [{ op: "global.get", index }, { op: "i32.const", value: 1 }, { op: "i32.add" }, { op: "global.set", index }];
}

type ProofKind = "identity" | "slot";
export type ForcedCursorMiss = boolean | ProofKind;

/** `ops` with the plain field read where a bag read first makes a pending function object (pending-function-objects.ts). */
function withPlainBagReads(ops: readonly Instr[]): Instr[] {
  const plain: Instr[] = [];
  for (let i = 0; i < ops.length; i++) {
    const [owner, read, bag] = ops.slice(i, i + 3);
    const made =
      owner?.op === "local.tee" && read?.op === "struct.get" && read.fieldIdx === CLOSURE_BAG_FIELD_IDX
        ? ops.findIndex((op, at) => at > i + 2 && op.op === "if")
        : -1;
    if (bag?.op !== "local.tee" || made < 0) plain.push(ops[i]!);
    else {
      plain.push(read!);
      i = made;
    }
  }
  return plain;
}

function methodSubtypeProbe(
  op: Extract<Instr, { op: "block" }>,
  entries: ReturnType<typeof indexPhysicalTypes>["entries"],
  canonical: ReturnType<typeof canonicalTypes>,
  sameValue: (call: Instr | undefined) => boolean,
) {
  const probe = withPlainBagReads(op.body);
  const [fast, method, rootTest] = probe;
  if (
    op.blockType.kind !== "empty" ||
    probe.length !== 19 ||
    fast?.op !== "block" ||
    fast.blockType.kind !== "empty" ||
    method?.op !== "local.get" ||
    rootTest?.op !== "ref.test"
  )
    return;
  const guard = withPlainBagReads(fast.body);
  const [load, test, invert, miss, reload, cast, bag, save, hit] = guard;
  if (
    guard.length !== 9 ||
    load?.op !== "local.get" ||
    load.index !== method.index ||
    test?.op !== "ref.test" ||
    invert?.op !== "i32.eqz" ||
    miss?.op !== "br_if" ||
    miss.depth !== 0 ||
    reload?.op !== "local.get" ||
    reload.index !== method.index ||
    cast?.op !== "ref.cast" ||
    cast.typeIdx !== rootTest.typeIdx ||
    bag?.op !== "struct.get" ||
    bag.typeIdx !== cast.typeIdx ||
    bag.fieldIdx !== CLOSURE_BAG_FIELD_IDX ||
    save?.op !== "local.set" ||
    save.index !== method.index ||
    hit?.op !== "br" ||
    hit.depth !== 1
  )
    return;
  // Method tags use explicit subtypes, but the arity wrapper between the
  // tag and the closure root can declare its parent directly on the struct.
  const parentOf = (index: number) => {
    const d = entries[index]?.definition;
    const parent = d?.kind === "sub" ? d.superType : d?.kind === "struct" ? d.superTypeIdx : undefined;
    return typeof parent === "number" && parent >= 0 ? parent : undefined;
  };
  let type = test.typeIdx;
  for (let depth = 0; depth < 8; depth++) {
    const next = parentOf(type);
    if (next === undefined) return;
    type = next;
    if (canonical[type] !== canonical[cast.typeIdx]) continue;
    const [bagTest, bagCast, source, expected, fallback, negate, failed] = [probe[9], ...probe.slice(13)];
    if (bagTest?.op !== "ref.test") return;
    const parentIndex = parentOf(bagTest.typeIdx);
    if (parentIndex === undefined) return;
    const base = entries[parentIndex]?.definition;
    const parent = base?.kind === "sub" ? base.type : base;
    if (
      parent?.kind === "struct" &&
      bagCast?.op === "ref.cast" &&
      bagCast.typeIdx === bagTest.typeIdx &&
      source?.op === "struct.get" &&
      source.typeIdx === bagTest.typeIdx &&
      source.fieldIdx === parent.fields.length &&
      expected?.op === "local.get" &&
      sameValue(fallback) &&
      negate?.op === "i32.eqz" &&
      failed?.op === "br_if" &&
      failed.depth === 1
    )
      return { fast, test };
    return;
  }
}

// Diagnostics displace only the actual guard result, leaving all evaluated
// operands and both continuations intact.
export function instrumentCursorProofs(mod: WasmModule, body: Instr[], forceMiss: ForcedCursorMiss) {
  const resolved = { identity: counter(mod, "identity"), slot: counter(mod, "slot") };
  const recovered = { identity: counter(mod, "identityMiss"), slot: counter(mod, "slotMiss") };
  const accepted = counter(mod, "identityFallbackAccepted");
  const types = indexPhysicalTypes(mod.types).entries;
  const canonical = canonicalTypes(mod.types, new Map(), { id: 0 });
  const sameValue = mod.functions.findIndex((f) => f.name === "__object_is");
  const findOwn = mod.functions.findIndex((f) => f.name === "__ordinary_object_findOwn");
  const displaced = (kind: ProofKind) => forceMiss === true || forceMiss === kind;
  const replaceTest = (ops: Instr[], at: number) =>
    ops.splice(at + 1, 0, { op: "drop" }, { op: "i32.const", value: 0 });
  walkInstructionDag(body, (op) => {
    if (op.op !== "block") return;
    const method = methodSubtypeProbe(
      op,
      types,
      canonical,
      (call) => sameValue >= 0 && call?.op === "call" && absoluteFuncIndex(mod, call.funcIdx) === sameValue,
    );
    if (method) {
      if (displaced("identity")) replaceTest(method.fast.body, method.fast.body.indexOf(method.test));
      method.fast.body.splice(-1, 0, ...resolved.identity);
      op.body.splice(1, 0, ...recovered.identity);
      op.body.push(...accepted);
      return;
    }
    const fast = op.body[0];
    const hit = fast?.op === "block" && fast.body.at(-1);
    if (fast?.op !== "block" || !hit || hit.op !== "br" || hit.depth !== 1) return;
    const eq = fast.body.findIndex((step) => step.op === "ref.eq");
    if (eq < 0) return;
    if (op.blockType.kind === "empty") {
      // A checked descriptor saves and verifies the recovered cell before
      // leaving the block, so the resolver is no longer the final opcode.
      const fallback = op.body[4],
        save = op.body[5],
        absent = op.body[8],
        reject = op.body.at(-1);
      const key = fast.body[eq - 3],
        invert = fast.body[eq + 1],
        miss = fast.body[eq + 2];
      if (
        findOwn < 0 ||
        fallback?.op !== "call" ||
        absoluteFuncIndex(mod, fallback.funcIdx) !== findOwn ||
        save?.op !== "local.set" ||
        absent?.op !== "br_if" ||
        absent.depth !== 1 ||
        reject?.op !== "br_if" ||
        reject.depth !== 1 ||
        key?.op !== "struct.get" ||
        key.fieldIdx !== PROP_ENTRY_FIELD.key ||
        invert?.op !== "i32.eqz" ||
        miss?.op !== "br_if" ||
        miss.depth !== 0
      )
        return;
    } else if (op.blockType.kind !== "val" || op.body.at(-1)?.op !== "call") return;
    const kind = op.blockType.kind === "val" && op.blockType.type.kind === "i32" ? "identity" : "slot";
    if (displaced(kind)) replaceTest(fast.body, eq);
    fast.body.splice(-1, 0, ...resolved[kind]);
    op.body.splice(1, 0, ...recovered[kind]);
  });
}
