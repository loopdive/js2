// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { rememberedByCode } from "../../../wasm/model/code-answers.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { InvocationContextSlots } from "../../../wasm/model/module-records.js";
import { codeRows, rowsOf, seek } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { freeName } from "./function-names.js";

const GLOBAL_WRITES = seek(["global.set"]);
const globalsWritten = rememberedByCode(
  (body: NeutralInstr[]) => new Set(rowsOf(body, GLOBAL_WRITES).map((row) => codeRows().operand[row]!)),
);

/**
 * (#8731) Every export starts with the invocation state (`this`, the argument count, the extra arguments, the record
 * of `new`) the module itself starts with. A chain of tail calls that no dispatcher began leaves its last state to
 * the host's next entry. The reset stands at the start, since a throw skips the end of an entry, and beside the
 * function, since a call from the program keeps its state.
 */
export function cleanEntries<M extends PhysicalModuleStorage<NeutralInstr>>(mod: M, slots: InvocationContextSlots): M {
  const state = new Set([...slots.globals, ...slots.constructRecord]);
  const written = new Set<number>();
  for (const { body } of mod.functions)
    for (const global of globalsWritten(body)) if (state.has(global)) written.add(global);
  if (written.size === 0) return mod;
  const reset = [...written].flatMap((index): NeutralInstr[] => [
    ...mod.globals[index]!.init,
    { op: "global.set", index },
  ]);
  const functions = [...mod.functions];
  const signatures = indexPhysicalTypes(mod.types).entries;
  const names = new Set(functions.map((fn) => fn.name));
  const entries = new Map<number, number>();
  const entry = (handle: number): number => {
    const f = physicalFunctionIndex(mod, handle);
    const made = entries.get(f);
    if (made !== undefined) return made;
    const fn = mod.functions[f]!;
    const { definition } = signatures[fn.typeIdx]!;
    const type = definition.kind === "sub" ? definition.type : definition;
    if (type.kind !== "func") throw new Error("an export of a type that is no function");
    const index =
      functions.push({
        name: freeName(names, `${fn.name}__entry`),
        exported: true,
        typeIdx: fn.typeIdx,
        locals: [],
        body: [
          ...reset,
          ...type.params.map((_, param): PlainInstr => ({ op: "local.get", index: param })),
          { op: "call", funcIdx: handle },
        ],
      }) - 1;
    entries.set(f, index);
    return index;
  };
  const exports = mod.exports.map((e) =>
    e.desc.kind === "func" ? { ...e, desc: { ...e.desc, index: entry(e.desc.index) } } : e,
  );
  return { ...mod, functions, exports };
}
