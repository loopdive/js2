// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

const scalar = (t: ValType) => ["i32", "i64", "f32", "f64"].includes(t.kind);

/** `WasmModule.javaScriptExports`, for the storage the projections work on. */
export type JavaScriptReadModule = PhysicalModuleStorage<NeutralInstr> & {
  readonly javaScriptExports?: ReadonlySet<string>;
};

/** No external producer or consumer can retain an instance of a projected GC type. (#8773) The exports only JavaScript
 * reads do not count: it sees every reference of the module alike. */
export function closedScalarInterface(mod: JavaScriptReadModule) {
  if (mod.imports.length || mod.canonicalRuntimeRecGroup || mod.tables.some((t) => t.elementType !== "funcref")) return;
  const flat = indexPhysicalTypes(mod.types).entries;
  const publicTypes = new Set<number>();
  const functionType = (index: number) => mod.functions[physicalFunctionIndex(mod, index)]!.typeIdx;
  for (const { name, desc } of mod.exports) {
    if (desc.kind === "memory" || mod.javaScriptExports?.has(name)) continue;
    if (desc.kind === "global" && scalar(mod.globals[desc.index]!.type)) continue;
    if (desc.kind !== "func") return;
    const type = functionType(desc.index);
    const d = flat[type]!.definition;
    const signature = d.kind === "sub" ? d.type : d;
    if (signature.kind !== "func" || !signature.params.every(scalar) || !signature.results.every(scalar)) return;
    publicTypes.add(type);
  }

  return { publicTypes, functionType, flat };
}

/** Rewrite the shared instruction graph bottom-up, without recursing on Wasm block depth.
 * A transform may inspect the finished children before deciding how to rewrite their parent. */
export function projectionRewriter(
  transform: (ops: NeutralInstr[], child: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr[],
) {
  const rewritten = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function body(root: NeutralInstr[]): NeutralInstr[] {
    const pending = [root];
    while (pending.length) {
      const current = pending.at(-1)!;
      if (rewritten.has(current)) {
        pending.pop();
        continue;
      }
      const children = new Set<NeutralInstr[]>();
      for (const op of current)
        walkChildren(op, (child) => {
          if (!rewritten.has(child)) children.add(child);
        });
      if (children.size) {
        for (const child of children) pending.push(child);
        continue;
      }
      rewritten.set(
        current,
        transform(current, (child) => rewritten.get(child)!),
      );
    }
    return rewritten.get(root)!;
  }
  return body;
}
