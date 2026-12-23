// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { rewriteChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { closedScalarInterface, projectionRewriter } from "./closed-projection.js";
import { preservesProjectedTypeIdentities } from "./canonical-gc-types.js";

const ANY_HEAP_TYPE = -18;
const EQ: ValType = { kind: "eqref" };
const carrier = (heap: number) => heap === COMPARABLE_OBJECT || heap === ANY_HEAP_TYPE;

/** In a closed module the general GC hierarchy can only receive local GC structs,
 * arrays, i31s or null. Function and exception references are disjoint, and the
 * extern conversion would be the only way to manufacture another anyref. */
export function projectClosedEqref<M extends PhysicalModuleStorage<NeutralInstr>>(mod: M): M {
  const boundary = closedScalarInterface(mod);
  if (!boundary) return mod;
  const { publicTypes, functionType } = boundary;
  const addressTaken = new Set<number>();
  let eligible = true;
  let changed = false;
  function value(t: ValType): ValType {
    if (
      t.kind === "externref" ||
      t.kind === "ref_extern" ||
      ((t.kind === "ref" || t.kind === "ref_null") && t.typeIdx < 0)
    )
      eligible = false;
    if (t.kind !== "anyref") return t;
    changed = true;
    return EQ;
  }
  function definition(t: TypeDef): TypeDef {
    switch (t.kind) {
      case "func":
        return { ...t, params: t.params.map(value), results: t.results.map(value) };
      case "array":
        return { ...t, element: value(t.element) };
      case "struct":
        return { ...t, fields: t.fields.map((f) => ({ ...f, type: value(f.type) })) };
      case "sub":
        return { ...t, type: definition(t.type) as typeof t.type };
      case "rec":
        return { ...t, types: t.types.map(definition) };
    }
  }

  const types = mod.types.map(definition);
  if (!eligible) return mod;
  const roots = [
    ...mod.functions.map((f) => f.body),
    ...mod.globals.map((g) => g.init),
    ...mod.elements.map((e) => e.offset),
  ];
  const seen = new WeakSet<NeutralInstr[]>();
  for (const root of roots)
    walkInstructionDag(
      root,
      (op) => {
        if (op.op === "value.to_object" || op.op === "value.from_object" || op.op === "value.null") eligible = false;
        if (op.op === "function.value") addressTaken.add(functionType(op.function));
      },
      seen,
    );
  if (!eligible) return mod;
  for (const { funcIndices } of mod.elements) for (const index of funcIndices) addressTaken.add(functionType(index));

  const body = projectionRewriter((current, child) => {
    const out: NeutralInstr[] = [];
    for (const instruction of current) {
      let op = instruction;
      // A projected eqref always passes the nullable test. Only inline
      // a straight-line comparison, so no branch loses its target. The
      // consumed operand must itself be a removable, effect-free load.
      const test = out.at(-1);
      if (
        op.op === "if" &&
        op.blockType.kind === "val" &&
        op.blockType.type.kind === "i32" &&
        test?.op === "object.is" &&
        test.nullable &&
        out.at(-2)?.op === "local.get"
      ) {
        const yes = child(op.then);
        if (
          yes.length === 3 &&
          yes[0]?.op === "local.get" &&
          yes[1]?.op === "local.get" &&
          yes[2]?.op === "object.same"
        ) {
          changed = true;
          out.splice(-2, 2, ...yes);
          continue;
        }
      }
      if ("blockType" in op && op.blockType.kind === "val")
        op = { ...op, blockType: { kind: "val", type: value(op.blockType.type) } };
      if ((op.op === "object.as" || (op.op === "object.is" && !op.nullable)) && carrier(op.type)) {
        changed = true;
        if (op.op === "object.is")
          out.push({ op: "object.is_null", sourcePos: op.sourcePos }, { op: "i32.eqz", sourcePos: op.sourcePos });
        else if (op.op === "object.as" && !op.nullable) out.push({ op: "object.non_null", sourcePos: op.sourcePos });
      } else if (op.op === "object.null" && op.type === ANY_HEAP_TYPE) {
        changed = true;
        out.push({ op: "object.null", sourcePos: op.sourcePos, type: COMPARABLE_OBJECT });
      } else out.push(rewriteChildren(op, child));
    }
    return out;
  });
  const functions = mod.functions.map((f) => ({
    ...f,
    locals: f.locals.map((local) => ({ ...local, type: value(local.type) })),
    body: body(f.body),
  }));
  const globals = mod.globals.map((g) => ({ ...g, type: value(g.type), init: body(g.init) }));
  const elements = mod.elements.map((e) => ({ ...e, offset: body(e.offset) }));
  if (!eligible || !changed || !preservesProjectedTypeIdentities(mod.types, types, publicTypes, addressTaken))
    return mod;
  return { ...mod, types, functions, globals, elements };
}
