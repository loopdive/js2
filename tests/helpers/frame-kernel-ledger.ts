// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { createEmptyModule, type StructTypeDef } from "../../src/ir/types.js";
import type { IrBindingId } from "../../src/ir/identity.js";
import type { Instr, ValType } from "../../src/wasm/model/instructions.js";
import {
  PhysicalModuleReservations,
  type PhysicalReservation,
  type TypeReservation,
} from "../../src/wasm/physical/module-reservations.js";
import type { PreparedFrameAllocator } from "../../src/runtime/wasmgc/async/prepared-async-frame-types.js";

export const ext = { kind: "externref" } as const;
export const i32 = { kind: "i32" } as const;
export const get = (index: number): Instr => ({ op: "local.get", index });

/** A frame kernel's module and ledger; `fn` reserves a function under its own name. */
export function frameKernelLedger() {
  const module = createEmptyModule();
  const tx = new PhysicalModuleReservations(module);
  const fn = (name: string, params: readonly ValType[], results: readonly ValType[]) =>
    tx.reserveFunction(name, name, { params, results });
  return { module, tx, fn };
}

/** The sealed prefix of every frame: state, sent, mode, abrupt, error. */
export const frameFixedFields = () =>
  ["state", "sent", "mode", "abrupt", "error"].map((name, index) => ({
    name,
    type: index === 0 || index === 2 ? i32 : ext,
    mutable: true,
  }));

/** Frame-engine handles over a reservation ledger; it reserves nothing itself. */
export function preparedFrameAllocator(tx: PhysicalModuleReservations) {
  const tokens = new Map<object, PhysicalReservation>();
  const handle = <T extends PhysicalReservation & { object: object }>(
    token: T,
  ): { bindingId: IrBindingId; target: T["object"] } => {
    tokens.set(token.object, token);
    return { bindingId: token.key as IrBindingId, target: token.object };
  };
  const struct = (token: TypeReservation) => {
    if (token.object.kind !== "struct") throw Error("expected struct");
    return handle(token) as { bindingId: IrBindingId; target: StructTypeDef };
  };
  const allocator: PreparedFrameAllocator = {
    function(h) {
      const t = tokens.get(h.target);
      if (!t || t.kind !== "function") throw Error("foreign function");
      tx.physicalIndex(t);
      return { index: t.handle, target: h.target };
    },
    type(h) {
      const t = tokens.get(h.target);
      if (!t || t.kind !== "type") throw Error("foreign type");
      return { index: tx.physicalIndex(t), target: h.target };
    },
    tag(h) {
      const t = tokens.get(h.target);
      if (!t || t.kind !== "tag") throw Error("foreign tag");
      return { index: tx.physicalIndex(t), target: h.target };
    },
  };
  return {
    handle,
    struct,
    allocator,
    assertCurrent() {
      if (tx.state !== "filling") throw Error("wrong transaction phase");
      tx.physicalIndices([...tokens.values()]);
    },
  };
}
