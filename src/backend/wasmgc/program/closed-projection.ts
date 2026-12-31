// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { keptList, walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { isScalar } from "../../../wasm/physical/numeric-signatures.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { mayContain, type Sought } from "../../../wasm/physical/code-columns.js";

/** `WasmModule.javaScriptExports`, for the storage the projections work on. */
export type JavaScriptReadModule = PhysicalModuleStorage<NeutralInstr> & {
  readonly javaScriptExports?: ReadonlySet<string>;
};

/** What a projection of types may read of a module, whatever holds its code. */
export type TypedStorage = Omit<JavaScriptReadModule, "functions" | "globals" | "elements"> & {
  readonly functions: readonly { readonly typeIdx: number }[];
  readonly elements: readonly { readonly funcIndices: readonly number[] }[];
};

/**
 * No outside code can make an instance of a projected GC type and hand it to the module. An exported variable (#9514)
 * takes nothing in: a binding of a module is read-only for its importers. The functions and tags only JavaScript uses
 * (#8773) do take values, but JavaScript can only pass on what the module gave it, and it sees all references alike.
 */
export function closedScalarInterface(mod: TypedStorage) {
  if (mod.imports.length || mod.canonicalRuntimeRecGroup || mod.tables.some((t) => t.elementType !== "funcref")) return;
  const flat = indexPhysicalTypes(mod.types).entries;
  const publicTypes = new Set<number>();
  for (const { name, desc } of mod.exports) {
    if (desc.kind === "memory" || desc.kind === "global" || mod.javaScriptExports?.has(name)) continue;
    if (desc.kind !== "func") return;
    const type = mod.functions[physicalFunctionIndex(mod, desc.index)]!.typeIdx;
    const d = flat[type]!.definition;
    const signature = d.kind === "sub" ? d.type : d;
    if (signature.kind !== "func" || !signature.params.every(isScalar) || !signature.results.every(isScalar)) return;
    publicTypes.add(type);
  }

  return { publicTypes, flat };
}

/** No external reference can bypass the invalidator for a cached own field. */
export function closedFieldInterface(mod: PhysicalModuleStorage<NeutralInstr>, privateReaders?: ReadonlySet<string>) {
  if (
    mod.tables.length ||
    mod.exports.some(({ desc }) => desc.kind === "global" && !isScalar(mod.globals[desc.index]!.type))
  )
    return;
  return closedScalarInterface({ ...mod, javaScriptExports: privateReaders });
}

/** Rewrite the shared instruction graph bottom-up, without recursing on Wasm block depth.
 * A transform may inspect the finished children before deciding how to rewrite their parent. It changes only lists with
 * something of what is `sought`, at any depth; the others stay as they are. */
export function projectionRewriter(
  sought: Sought,
  transform: (ops: NeutralInstr[], child: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr[],
) {
  const rewritten = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  const child = (ops: NeutralInstr[]) => rewritten.get(ops) ?? ops;
  function body(root: NeutralInstr[]): NeutralInstr[] {
    if (!mayContain(root, sought)) return root;
    const pending = [root];
    while (pending.length) {
      const current = pending.at(-1)!;
      if (rewritten.has(current)) {
        pending.pop();
        continue;
      }
      const children = new Set<NeutralInstr[]>();
      for (const op of current)
        walkChildren(op, (nested) => {
          if (!rewritten.has(nested) && mayContain(nested, sought)) children.add(nested);
        });
      if (children.size) {
        for (const nested of children) pending.push(nested);
        continue;
      }
      rewritten.set(current, keptList(current, transform(current, child)));
    }
    return rewritten.get(root)!;
  }
  return body;
}
