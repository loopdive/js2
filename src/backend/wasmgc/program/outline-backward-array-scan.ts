// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { isLocalAccess, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { remapReceiverLocals } from "./receiver-arguments.js";

const maskOps = new Set([
  "local.get",
  "local.set",
  "local.tee",
  "global.get",
  "i32.const",
  "f64.const",
  "i32.and",
  "i32.or",
  "f64.lt",
  "f64.abs",
  "i32.trunc_sat_f64_s",
  "object.null",
]);

function hitArm(ops: readonly NeutralInstr[], at: number): boolean {
  const [save, read, nil, invert, success] = ops.slice(at + 1);
  return (
    ops.length === at + 6 &&
    save?.op === "local.set" &&
    read?.op === "local.get" &&
    read.index === save.index &&
    nil?.op === "object.is_null" &&
    invert?.op === "i32.eqz" &&
    success?.op === "if" &&
    success.blockType.kind === "empty" &&
    !success.else?.length &&
    success.then.length === 2 &&
    success.then[0]?.op === "local.get" &&
    success.then[0].index === save.index &&
    success.then[1]?.op === "return"
  );
}

function splitAt(body: NeutralInstr[], isScan: (op: NeutralInstr) => boolean) {
  for (const [at, op] of body.entries()) {
    if (op.op === "if" && op.blockType.kind === "empty" && !op.else?.length) {
      const probe = op.then.findIndex(isScan);
      if (probe >= 0 && hitArm(op.then, probe) && op.then.slice(0, probe).every((op) => maskOps.has(op.op)))
        return { head: body.slice(0, at + 1), tail: body.slice(at + 1) };
      return;
    }
    if (isScan(op)) {
      if (hitArm(body.slice(0, at + 6), at)) return { head: body.slice(0, at + 6), tail: body.slice(at + 6) };
      return;
    }
    if (!maskOps.has(op.op)) return;
  }
}

/** Keep the original generic loop at function depth. Prefix scratch is private
 * to the fast attempt and the slow continuation receives only original args. */
export function outlineBackwardArrayScans<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  scan: number | undefined,
  projected?: number,
): M {
  if (scan === undefined) return mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const isScan = (op: NeutralInstr) => {
    if (op.op !== "call") return false;
    const target = physicalFunctionIndex(mod, op.funcIdx);
    return target === scan || target === projected;
  };
  const functions = [...mod.functions];
  let changed = false;
  for (const [index, fn] of mod.functions.entries()) {
    const sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func" || sig.results.length !== 1 || sig.results[0]?.kind !== "anyref") continue;
    const prefix = splitAt(fn.body, isScan);
    if (!prefix) continue;
    const arity = sig.params.length;
    const touched = new Set<number>();
    const writes = new Set<number>();
    walkInstructionDag(prefix.head, (op) => {
      if (isLocalAccess(op)) {
        if (op.index >= arity) touched.add(op.index);
        if (op.op !== "local.get") writes.add(op.index);
      }
    });
    if ([...writes].some((local) => local < arity)) continue;
    let size = 0,
      sharedScratch = false;
    walkInstructionDag(prefix.tail, (op) => {
      size++;
      if ((op.op === "local.get" && writes.has(op.index)) || op.op === "function.tail_call") sharedScratch = true;
    });
    if (sharedScratch || size < 80) continue;
    const locals = [...touched];
    const remap = new Map(locals.map((local, i) => [local, arity + i]));
    const cold =
      functions.push({
        ...fn,
        name: "__module_cold_chunk_array_scan_" + index,
        exported: false,
        body: prefix.tail,
      }) - 1;
    functions[index] = {
      ...fn,
      locals: locals.map((local) => fn.locals[local - arity]!),
      body: [
        ...remapReceiverLocals(prefix.head, (local) => remap.get(local) ?? local),
        ...sig.params.map((_, i) => get(i)),
        { op: "call", funcIdx: cold },
      ],
    };
    changed = true;
  }
  return changed ? { ...mod, functions } : mod;
}
