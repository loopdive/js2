// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9945) Every evaluation of a function gets a fresh closure. Only the immutable
// arguments for its future properties can live in the module's initial image.
import { globalGet, objectAs, recordSet } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import type { GlobalDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { freeName } from "./function-names.js";

type Global = GlobalDef<NeutralInstr>;

/** Called on a registered initializer. Leave its closure operand on the stack.
 * Each other argument must be a single constant instruction in this same
 * buffer. A computed name, mutable global or control edge keeps the call. */
export function sharedFunctionMetadata(original: readonly Global[], closureRoot: number) {
  const globals = [...original];
  const names = new Set(original.map(({ name }) => name));
  const constant = (op: NeutralInstr) =>
    op.op === "i32.const" || op.op === "f64.const" || (op.op === "global.get" && original[op.index]?.mutable === false);

  function store(out: NeutralInstr[], { type, width }: { type: number; width: number }): boolean {
    const start = out.length - width;
    if (start < 0) return false;
    for (let i = start; i < out.length; i++) if (!constant(out[i]!)) return false;
    const index = globals.length;
    globals.push({
      name: freeName(names, `__function_metadata_${index}`),
      type: { kind: "ref", typeIdx: type },
      mutable: false,
      init: [...out.splice(start), { op: "record.new", type }],
    });
    out.push(objectAs(closureRoot), globalGet(index), recordSet(closureRoot, CLOSURE_BAG_FIELD_IDX));
    return true;
  }
  return { globals, store };
}
