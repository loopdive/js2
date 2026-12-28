// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { BUILTIN_REALM_INITIALIZED } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { OBJECT_FIELD as O, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { subtypesOf } from "./canonical-gc-types.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

/** Only the authenticated native dispatch can carry a checked parent into a nested
 * scanner route. The owner and parent are never reassigned. Audit its actual calls
 * and keep the original nested checks if anything can change either object link. */
export function asciiDispatchParent(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: Pick<NativeReceiverSlots, "state" | "initialize" | "object"> & { readonly propEntry?: number },
  id: number,
  owner: number,
  canonical: readonly number[],
) {
  const root = mod.functions[id]!.body[0];
  if (root?.op !== "block" || root.blockType.kind !== "empty") return;
  const [state, ready, notReady, decline] = root.body;
  if (
    state?.op !== "global.get" ||
    state.index !== slots.state ||
    ready?.op !== "i32.const" ||
    ready.value !== BUILTIN_REALM_INITIALIZED ||
    notReady?.op !== "i32.ne" ||
    decline?.op !== "br_if" ||
    decline.depth !== 0
  )
    return;
  let parent: number | undefined;
  for (const [i, op] of root.body.entries()) {
    const field = root.body[i + 1],
      save = root.body[i + 2];
    if (
      op.op === "local.get" &&
      op.index === owner &&
      field?.op === "record.get" &&
      field.type === slots.object &&
      field.field === O.proto &&
      save?.op === "local.set"
    ) {
      if (parent !== undefined) return;
      parent = save.index;
    }
  }
  if (parent === undefined || parent === owner) return;
  const init = mod.functions[slots.initialize]!.body;
  const [before, failureCode, compare, failed, again, initialized] = init;
  // Builtin getters can call realm initialization. Its guarded early return is
  // effect-free at the already-verified state and no audited callee may reset it.
  const isState = (op: NeutralInstr | undefined) => op?.op === "global.get" && op.index === slots.state;
  if (
    !isState(before) ||
    failureCode?.op !== "i32.const" ||
    failureCode.value !== -1 ||
    compare?.op !== "i32.eq" ||
    failed?.op !== "if" ||
    failed.else ||
    !isState(again) ||
    initialized?.op !== "if" ||
    initialized.else ||
    initialized.then.length !== 1 ||
    initialized.then[0]?.op !== "return"
  )
    return;
  // Both locals are initialized in the native entry block, never in a
  // shared child array or a loop that could assign them after the proof.
  const writes = (op: NeutralInstr, local: number) =>
    (op.op === "local.set" || op.op === "local.tee") && op.index === local;
  if (
    root.body.filter((op) => writes(op, owner)).length !== 1 ||
    root.body.filter((op) => writes(op, parent)).length !== 1
  )
    return;
  let reassigned = false;
  function checkNested(op: NeutralInstr) {
    walkChildren(op, (child) =>
      walkInstructionDag(child, (step) => {
        if (writes(step, owner) || writes(step, parent!)) reassigned = true;
      }),
    );
  }
  for (const op of root.body) checkNested(op);
  if (reassigned || mod.functions[id]!.body.slice(1).some((op) => writes(op, owner) || writes(op, parent))) return;
  const effects = scannerEffects(mod, slots, mod.functions[id]!.body, canonical);
  if (!effects) return;
  return { owner, parent, ...(slots.propEntry !== undefined && { effects }) };
}

/** A native scanner entered in the authenticated realm. Keep object
 * identity, descriptor kind and global bindings as separate facts. */
export function scannerEffects(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: Pick<NativeReceiverSlots, "state" | "initialize" | "object"> & { readonly propEntry?: number },
  prefix: NeutralInstr[],
  canonical: readonly number[],
) {
  const objects = subtypesOf(indexPhysicalTypes(mod.types).entries, canonical, slots.object);
  // An immediate throw has no path back to a later probe unless a handler
  // can resume execution. Defer those callees, even if a handler might be
  // discovered later. A returning use of the same callee always queues it.
  // Record fact-specific invalidations for the same returning paths. A
  // payload store changes neither descriptor kind nor prototype identity.
  const globals = new Set<number>();
  let stableDescriptors = true;
  const pending = new Set([prefix]);
  let exits: Set<NeutralInstr[]> | undefined = new Set();
  for (const ops of pending) {
    for (const [at, op] of ops.entries()) {
      if (op.op === "global.set") globals.add(op.index);
      if (op.op === "record.set" && op.type === slots.propEntry && op.field === PROP_ENTRY_FIELD.flags)
        stableDescriptors = false;
      if (exits && op.op === "try_table") {
        for (const body of exits) pending.add(body);
        exits = undefined;
      }
      if (op.op === "call" || op.op === "return_call") {
        const target = physicalFunctionIndex(mod, op.funcIdx);
        if (target === slots.initialize) continue;
        const body = mod.functions[target]?.body;
        if (!body) return;
        if (exits && op.op === "call" && ops[at + 1]?.op === "throw") exits.add(body);
        else pending.add(body);
      }
      if (
        op.op === "call_indirect" ||
        op.op === "return_call_indirect" ||
        op.op === "function.call" ||
        op.op === "function.tail_call" ||
        (op.op === "global.set" && op.index === slots.state) ||
        (op.op === "record.set" && objects.has(op.type) && (op.field === O.proto || op.field === O.flags))
      )
        return;
      walkChildren(op, (child) => pending.add(child));
    }
  }
  return { stableDescriptors, globals };
}
