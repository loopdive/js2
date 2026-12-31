// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { localGet as get, localSet as set } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { isLocalAccess, walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import { escaped } from "../../../wasm/model/branch-targets.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { remapReceiverLocals } from "./receiver-arguments.js";

// A nested write cannot initialize a sibling or enclosing continuation here.
// A straight-line write kills the incoming value on every following path.
function readsIncoming(body: NeutralInstr[], local: number): boolean {
  const pending = new Set([body]);
  for (const ops of pending) {
    for (const op of ops) {
      if (isLocalAccess(op) && op.index === local) {
        if (op.op === "local.get") return true;
        break;
      }
      walkChildren(op, (child) => pending.add(child));
    }
  }
  return false;
}

export function accesses(body: NeutralInstr[]) {
  const used = new Set<number>();
  const written = new Set<number>();
  let size = 0;
  walkInstructionDag(body, (op) => {
    size++;
    if (!isLocalAccess(op)) return;
    used.add(op.index);
    if (op.op !== "local.get") written.add(op.index);
  });
  return { used, written, size };
}

/** Move only the miss arm of the authenticated cursor operation. The hit and
 * the common suffix retain their original operand stack and evaluation order. */
export function outlineCursorSliceMisses<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  probe: number | undefined,
  projected?: number,
): M {
  if (probe === undefined || mod.imports.length) return mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  const types = [...mod.types];
  const functions = [...mod.functions];
  for (const [index, fn] of mod.functions.entries()) {
    const at = fn.body.findIndex((op, i, ops) => {
      if (op.op !== "call") return false;
      const target = physicalFunctionIndex(mod, op.funcIdx);
      if (target !== probe && target !== projected) return false;
      const save = ops[i + 1],
        read = ops[i + 2],
        check = ops[i + 3],
        branch = ops[i + 4];
      return (
        save?.op === "local.set" &&
        read?.op === "local.get" &&
        save.index === read.index &&
        check?.op === "object.is_null" &&
        branch?.op === "if" &&
        branch.blockType.kind === "val" &&
        branch.else?.length === 1 &&
        branch.else[0]?.op === "local.get" &&
        branch.else[0].index === save.index
      );
    });
    if (at < 0) continue;
    const branch = fn.body[at + 4]!;
    if (branch.op !== "if" || branch.blockType.kind !== "val") continue;
    const sig = entries[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") continue;
    const arity = sig.params.length;
    const prefix = fn.body.slice(0, at + 4);
    const suffix = fn.body.slice(at + 5);
    const { used, written, size } = accesses(branch.then);
    if (size < 80 || escaped(branch.then)) continue;
    if ([...accesses(suffix).used].some((i) => written.has(i) && readsIncoming(suffix, i))) continue;
    const saved = branch.else![0]!;
    if (saved.op !== "local.get") continue;
    const prior = accesses(prefix).written;
    const inputs = [...used].filter((i) => (i < arity || prior.has(i)) && readsIncoming(branch.then, i));
    const inputSet = new Set(inputs);
    const localType = (i: number) => (i < arity ? sig.params[i]! : fn.locals[i - arity]!.type);
    const locals = [...used].filter((i) => !inputSet.has(i));
    const map = new Map([...inputs, ...locals].map((local, i) => [local, i]));
    const helper = functions.length;
    const typeIdx = entries.length + types.length - mod.types.length;
    types.push({ kind: "func", params: inputs.map(localType), results: [branch.blockType.type] });
    functions.push({
      name: "__module_cold_chunk_cursor_slice_" + index,
      exported: false,
      typeIdx,
      locals: locals.map((i) => ({ name: fn.locals[i - arity]?.name ?? "argument_" + i, type: localType(i) })),
      body: remapReceiverLocals(branch.then, (i) => map.get(i)!),
    });
    const body = [
      ...prefix,
      { ...branch, then: [...inputs.map(get), { op: "call" as const, funcIdx: helper }] },
      ...suffix,
    ];
    const hotLocals = [...accesses(body).used].filter((i) => i >= arity);
    const hotMap = new Map(hotLocals.map((local, i) => [local, arity + i]));
    functions[index] = {
      ...fn,
      locals: hotLocals.map((i) => fn.locals[i - arity]!),
      body: remapReceiverLocals(body, (i) => hotMap.get(i) ?? i),
    };
  }
  return functions.length === mod.functions.length ? mod : { ...mod, functions, types };
}

/** Recognize statement boundaries without accepting instruction sequences
 * that keep live stack operands across the new function boundary. Structured
 * operands with no block parameters can use only their own stack. */
function emptyStack(
  ops: readonly NeutralInstr[],
  end: number,
  signature: (index: number) => FuncTypeDef | undefined,
  target: (op: Extract<NeutralInstr, { op: "call" }>) => number,
): boolean {
  let depth = 0;
  for (let i = 0; i < end; i++) {
    const op = ops[i]!;
    let pop = 0;
    let push = 0;
    switch (op.op) {
      case "local.get":
      case "global.get":
      case "i32.const":
      case "f64.const":
      case "object.null":
        push = 1;
        break;
      case "local.set":
      case "drop":
        pop = 1;
        break;
      case "local.tee":
      case "object.is_null":
      case "object.as":
      case "object.non_null":
      case "object.is":
      case "record.get":
      case "i32.eqz":
        pop = push = 1;
        break;
      case "i32.ge_s":
      case "sequence.get":
      case "object.same":
        pop = 2;
        push = 1;
        break;
      case "call": {
        const sig = signature(target(op));
        if (!sig) return false;
        pop = sig.params.length;
        push = sig.results.length;
        break;
      }
      case "if":
      case "block":
        if (op.blockType.kind === "type") return false;
        pop = Number(op.op === "if");
        push = Number(op.blockType.kind === "val");
        break;
      default:
        return false;
    }
    if (depth < pop) return false;
    depth += push - pop;
  }
  return depth === 0;
}

/** A dispatch miss continues after the evaluated receiver, context and
 * dispatch. The suffix stays at function depth and keeps its result and
 * exception control flow, with the original live locals as private inputs. */
export function outlineScannerDispatchMisses<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  dispatches: readonly (number | undefined)[],
): M {
  if (mod.imports.length || !dispatches.some((target) => target !== undefined)) return mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  const signature = (index: number) => {
    const sig = entries[mod.functions[index]?.typeIdx ?? -1]?.definition;
    return sig?.kind === "func" ? sig : undefined;
  };
  const target = (op: Extract<NeutralInstr, { op: "call" }>) => physicalFunctionIndex(mod, op.funcIdx);
  const types = [...mod.types];
  const functions = [...mod.functions];
  for (const [index, fn] of mod.functions.entries()) {
    const sig = signature(index);
    if (!sig || sig.results.length !== 1 || sig.results[0]?.kind !== "anyref") continue;
    const { body } = fn;
    const at = body.findIndex((op, i) => {
      if (op.op !== "call" || !dispatches.includes(target(op))) return false;
      const [save, read, zero, compare, admitted] = body.slice(i + 1, i + 6);
      return (
        save?.op === "local.set" &&
        read?.op === "local.get" &&
        read.index === save.index &&
        zero?.op === "i32.const" &&
        zero.value === 0 &&
        compare?.op === "i32.ge_s" &&
        admitted?.op === "if" &&
        admitted.blockType.kind === "empty" &&
        !admitted.else?.length &&
        admitted.then.at(-1)?.op === "return"
      );
    });
    if (at < 0 || !emptyStack(body, at + 6, signature, target)) continue;
    const head = body.slice(0, at + 6);
    const tail = body.slice(at + 6);
    const { used, size } = accesses(tail);
    if (size < 80) continue;
    const arity = sig.params.length;
    const prior = accesses(head).written;
    const inputs = [...used].filter((i) => (i < arity || prior.has(i)) && readsIncoming(tail, i));
    const live = new Set(inputs);
    const scratch = [...used].filter((i) => !live.has(i));
    const typeOf = (i: number) => sig.params[i] ?? fn.locals[i - arity]!.type;
    const coldMap = new Map([...inputs, ...scratch].map((local, i) => [local, i]));
    const typeIdx = entries.length + types.length - mod.types.length;
    types.push({ kind: "func", params: inputs.map(typeOf), results: sig.results });
    const helper =
      functions.push({
        name: "__module_cold_chunk_scanner_dispatch_" + index,
        exported: false,
        typeIdx,
        locals: scratch.map((i) => ({ name: fn.locals[i - arity]?.name ?? "argument_" + i, type: typeOf(i) })),
        body: remapReceiverLocals(tail, (i) => coldMap.get(i)!),
      }) - 1;
    const hot = [...head, ...inputs.map(get), { op: "call" as const, funcIdx: helper }];
    const locals = [...accesses(hot).used].filter((i) => i >= arity);
    const hotMap = new Map(locals.map((local, i) => [local, arity + i]));
    functions[index] = {
      ...fn,
      locals: locals.map((i) => fn.locals[i - arity]!),
      body: remapReceiverLocals(hot, (i) => hotMap.get(i) ?? i),
    };
  }
  return functions.length === mod.functions.length ? mod : { ...mod, functions, types };
}
