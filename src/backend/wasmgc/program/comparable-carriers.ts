// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import { ANY_OBJECT, COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { keepsTypeIdentities } from "./type-identities.js";

const COMPARABLE: ValType = { kind: "eqref" };
const value = (type: ValType): ValType => (type.kind === "anyref" ? COMPARABLE : type);

function definition(type: TypeDef): TypeDef {
  switch (type.kind) {
    case "func":
      return { ...type, params: type.params.map(value), results: type.results.map(value) };
    case "array":
      return { ...type, element: value(type.element) };
    case "struct":
      return { ...type, fields: type.fields.map((field) => ({ ...field, type: value(field.type) })) };
    case "sub":
      return { ...type, type: definition(type.type) as typeof type.type };
    case "rec":
      return { ...type, types: type.types.map(definition) };
  }
}

/**
 * Type every JavaScript value of a closed module `eqref` instead of `anyref`. All of them are small integers or objects
 * the module made itself: a host object could only come through an import or a parameter, and a closed module has
 * neither. An engine cannot tell from `anyref`, so each `ref.test` of a type with subtypes first asked whether the
 * reference is a Wasm object at all, and each identity comparison needed a test and a cast.
 */
export function comparableCarriers<M extends PhysicalModuleStorage<NeutralInstr>>(mod: M): M {
  const types = mod.types.map(definition);
  if (!keepsTypeIdentities(mod, types)) return mod;
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function body(ops: NeutralInstr[]): NeutralInstr[] {
    const known = memo.get(ops);
    if (known) return known;
    const out: NeutralInstr[] = [];
    memo.set(ops, out);
    for (const op of ops) out.push(instruction(op));
    return out;
  }
  function instruction(op: NeutralInstr): NeutralInstr {
    if (op.op === "object.null")
      return (op.type ?? ANY_OBJECT) === ANY_OBJECT ? { ...op, type: COMPARABLE_OBJECT } : op;
    const nested = rewriteChildren(op, body);
    return "blockType" in nested && nested.blockType.kind === "val"
      ? { ...nested, blockType: { kind: "val", type: value(nested.blockType.type) } }
      : nested;
  }
  return {
    ...mod,
    types,
    functions: mod.functions.map((fn) => ({
      ...fn,
      locals: fn.locals.map((local) => ({ ...local, type: value(local.type) })),
      body: body(fn.body),
    })),
    globals: mod.globals.map((global) => ({ ...global, type: value(global.type), init: body(global.init) })),
    elements: mod.elements.map((element) => ({ ...element, offset: body(element.offset) })),
  };
}
