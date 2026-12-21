// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { EQ_HEAP_TYPE } from "../../../runtime/wasmgc/values/prototype-receiver-bodies.js";
import { rewriteChildren, walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { preservesProjectedTypeIdentities } from "./canonical-gc-types.js";

const ANY_HEAP_TYPE = -18;
const EQ: ValType = { kind: "eqref" };
const scalar = (t: ValType) => t.kind === "i32" || t.kind === "i64" || t.kind === "f32" || t.kind === "f64";
const carrier = (heap: number) => heap === EQ_HEAP_TYPE || heap === ANY_HEAP_TYPE;

/** In a closed module the general GC hierarchy can only receive local GC structs,
 * arrays, i31s or null. Function and exception references are disjoint, and the
 * extern conversion would be the only way to manufacture another anyref. */
export function projectClosedEqref<M extends PhysicalModuleStorage>(mod: M): M {
  if (mod.imports.length || mod.canonicalRuntimeRecGroup || mod.tables.some((t) => t.elementType !== "funcref"))
    return mod;
  const flat = indexPhysicalTypes(mod.types).entries;
  const publicTypes = new Set<number>();
  const addressTaken = new Set<number>();
  const functionType = (index: number) => mod.functions[physicalFunctionIndex(mod, index)]!.typeIdx;
  for (const { desc } of mod.exports) {
    if (desc.kind === "memory") continue;
    if (desc.kind === "global" && scalar(mod.globals[desc.index]!.type)) continue;
    if (desc.kind !== "func") return mod;
    const type = functionType(desc.index);
    const d = flat[type]!.definition;
    const signature = d.kind === "sub" ? d.type : d;
    if (signature.kind !== "func" || !signature.params.every(scalar) || !signature.results.every(scalar)) return mod;
    publicTypes.add(type);
  }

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
  const seen = new WeakSet<Instr[]>();
  for (const root of roots)
    walkInstructionDag(
      root,
      (op) => {
        if (op.op === "any.convert_extern" || op.op === "extern.convert_any" || op.op === "ref.null.extern")
          eligible = false;
        if (op.op === "ref.func") addressTaken.add(functionType(op.funcIdx));
      },
      seen,
    );
  if (!eligible) return mod;
  for (const { funcIndices } of mod.elements) for (const index of funcIndices) addressTaken.add(functionType(index));

  const rewritten = new WeakMap<Instr[], Instr[]>();
  function body(root: Instr[]): Instr[] {
    const pending = [root];
    while (pending.length) {
      const current = pending.at(-1)!;
      if (rewritten.has(current)) {
        pending.pop();
        continue;
      }
      const children = new Set<Instr[]>();
      for (const op of current)
        walkChildren(op, (child) => {
          if (!rewritten.has(child)) children.add(child);
        });
      if (children.size) {
        for (const child of children) pending.push(child);
        continue;
      }
      const out: Instr[] = [];
      for (const instruction of current) {
        let op = instruction;
        // A projected eqref always passes the nullable test. Only inline
        // a straight-line comparison, so no branch loses its target. The
        // consumed operand must itself be a removable, effect-free load.
        if (
          op.op === "if" &&
          op.blockType.kind === "val" &&
          op.blockType.type.kind === "i32" &&
          out.at(-1)?.op === "ref.test_null.eq" &&
          out.at(-2)?.op === "local.get"
        ) {
          const yes = rewritten.get(op.then)!;
          if (yes.length === 3 && yes[0]?.op === "local.get" && yes[1]?.op === "local.get" && yes[2]?.op === "ref.eq") {
            changed = true;
            out.splice(-2, 2, ...yes);
            continue;
          }
        }
        if ("blockType" in op && op.blockType.kind === "val")
          op = { ...op, blockType: { kind: "val", type: value(op.blockType.type) } };
        if ((op.op === "ref.cast" || op.op === "ref.cast_null" || op.op === "ref.test") && carrier(op.typeIdx)) {
          changed = true;
          if (op.op === "ref.test")
            out.push({ op: "ref.is_null", sourcePos: op.sourcePos }, { op: "i32.eqz", sourcePos: op.sourcePos });
          else if (op.op === "ref.cast") out.push({ op: "ref.as_non_null", sourcePos: op.sourcePos });
        } else if (op.op === "ref.null" && op.typeIdx === ANY_HEAP_TYPE) {
          changed = true;
          out.push({ op: "ref.null.eq", sourcePos: op.sourcePos });
        } else out.push(rewriteChildren(op, (child) => rewritten.get(child)!));
      }
      rewritten.set(current, out);
    }
    return rewritten.get(root)!;
  }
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
