// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { projectionRewriter } from "./closed-projection.js";

type Retype = (type: ValType) => ValType;

export function retypeDefinition(type: TypeDef, value: Retype): TypeDef {
  switch (type.kind) {
    case "func":
      return { ...type, params: type.params.map(value), results: type.results.map(value) };
    case "array":
      return { ...type, element: value(type.element) };
    case "struct":
      return { ...type, fields: type.fields.map((field) => ({ ...field, type: value(field.type) })) };
    case "sub":
      return { ...type, type: retypeDefinition(type.type, value) as typeof type.type };
    case "rec":
      return { ...type, types: type.types.map((member) => retypeDefinition(member, value)) };
  }
}

/**
 * The functions, globals and element segments with every value type mapped by `value`. `emit` sees each instruction
 * after its nested bodies and block type, and writes what replaces it behind `out`, the code before it. Bodies that
 * instructions share stay shared.
 */
export function retypeCode(
  mod: PhysicalModuleStorage<NeutralInstr>,
  value: Retype,
  emit: (op: NeutralInstr, out: NeutralInstr[]) => void,
) {
  const body = projectionRewriter((ops, child) => {
    const out: NeutralInstr[] = [];
    for (const op of ops) {
      const nested = rewriteChildren(op, child);
      emit(
        "blockType" in nested && nested.blockType.kind === "val"
          ? { ...nested, blockType: { kind: "val", type: value(nested.blockType.type) } }
          : nested,
        out,
      );
    }
    return out;
  });
  return {
    functions: mod.functions.map((fn) => ({
      ...fn,
      locals: fn.locals.map((local) => ({ ...local, type: value(local.type) })),
      body: body(fn.body),
    })),
    globals: mod.globals.map((global) => ({ ...global, type: value(global.type), init: body(global.init) })),
    elements: mod.elements.map((element) => ({ ...element, offset: body(element.offset) })),
  };
}
