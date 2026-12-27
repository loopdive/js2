// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { BlockType, ValType } from "../../../wasm/model/instructions.js";
import { keptList, rewriteChildren, withBody } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { Packed } from "../../../wasm/physical/packed-code.js";
import { projectionRewriter } from "./closed-projection.js";
import type { Sought } from "../../../wasm/physical/code-columns.js";

type Retype = (type: ValType) => ValType;

/** `type` with the types of its values mapped by `value`, and the index of its supertype by `parent`. */
export function retypeDefinition(type: TypeDef, value: Retype, parent = (index: number): number => index): TypeDef {
  switch (type.kind) {
    case "func":
      return { ...type, params: type.params.map(value), results: type.results.map(value) };
    case "array":
      return { ...type, element: value(type.element) };
    case "struct": {
      const { superTypeIdx, fields } = type;
      return {
        ...type,
        ...(superTypeIdx !== undefined && { superTypeIdx: parent(superTypeIdx) }),
        fields: fields.map((field) => ({ ...field, type: value(field.type) })),
      };
    }
    case "sub":
      return {
        ...type,
        superType: type.superType === null ? null : parent(type.superType),
        type: retypeDefinition(type.type, value, parent) as typeof type.type,
      };
    case "rec":
      return { ...type, types: type.types.map((member) => retypeDefinition(member, value, parent)) };
  }
}

/** The value types that a definition names. */
export function typesIn(type: TypeDef): ValType[] {
  const found: ValType[] = [];
  retypeDefinition(type, (named) => {
    found.push(named);
    return named;
  });
  return found;
}

type Block = Extract<NeutralInstr, { blockType: BlockType }>;

/** The instructions with a block type. */
export const TYPED_BLOCKS = ["block", "loop", "if", "try_table"] as const satisfies readonly Block["op"][];

function retypeBlock(op: Block, value: Retype): Block {
  if (op.blockType.kind !== "val") return op;
  const type = value(op.blockType.type);
  return type === op.blockType.type ? op : { ...op, blockType: { kind: "val", type } };
}

function retypeLocals<F extends { readonly locals: WasmFunction["locals"] }>(fn: F, value: Retype): F {
  const locals = keptList(
    fn.locals,
    fn.locals.map((local) => {
      const type = value(local.type);
      return type === local.type ? local : { ...local, type };
    }),
  );
  return locals === fn.locals ? fn : { ...fn, locals };
}

/** `mod` with the types of its locals and globals mapped by `value`, and those of its blocks in the same code. */
export function retypePacked<M extends PhysicalModuleStorage<NeutralInstr>>(mod: Packed<M>, value: Retype): Packed<M> {
  mod.code.changeParts((part) => ("blockType" in part ? retypeBlock(part as Block, value) : part));
  return {
    ...mod,
    functions: mod.functions.map((fn) => retypeLocals(fn, value)),
    globals: mod.globals.map((global) => ({ ...global, type: value(global.type) })),
  };
}

/**
 * The functions, globals and element segments with every value type mapped by `value`. `emit` sees each instruction
 * after its nested bodies and block type, and writes what replaces it behind `out`, the code before it. Bodies that
 * instructions share stay shared. `replaced` names {@link TYPED_BLOCKS} and what `emit` replaces.
 */
export function retypeCode(
  mod: PhysicalModuleStorage<NeutralInstr>,
  value: Retype,
  replaced: Sought,
  emit: (op: NeutralInstr, out: NeutralInstr[]) => void,
) {
  const body = projectionRewriter(replaced, (ops, child) => {
    const out: NeutralInstr[] = [];
    for (const op of ops) {
      const nested = rewriteChildren(op, child);
      emit("blockType" in nested ? retypeBlock(nested, value) : nested, out);
    }
    return out;
  });
  return {
    functions: mod.functions.map((fn) => retypeLocals(withBody(fn, body(fn.body)), value)),
    globals: mod.globals.map((global) => ({ ...global, type: value(global.type), init: body(global.init) })),
    elements: mod.elements.map((element) => ({ ...element, offset: body(element.offset) })),
  };
}
