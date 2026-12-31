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

/**
 * For the call of a registered initializer, which has its closure below `args` on the stack. Answers what takes the
 * place of both. A computed name, a mutable global or a control edge among `args` keeps the call.
 */
export function sharedFunctionMetadata(original: readonly Global[], closureRoot: number) {
  const globals = [...original];
  const names = new Set(original.map(({ name }) => name));
  const constant = (op: NeutralInstr) =>
    op.op === "i32.const" || op.op === "f64.const" || (op.op === "global.get" && original[op.index]?.mutable === false);

  function share(args: readonly NeutralInstr[], type: number): NeutralInstr[] | undefined {
    if (!args.every(constant)) return undefined;
    const index = globals.length;
    globals.push({
      name: freeName(names, `__function_metadata_${index}`),
      type: { kind: "ref", typeIdx: type },
      mutable: false,
      init: [...args, { op: "record.new", type }],
    });
    return [objectAs(closureRoot), globalGet(index), recordSet(closureRoot, CLOSURE_BAG_FIELD_IDX)];
  }
  return { globals, share };
}

export type SharedMetadata = ReturnType<typeof sharedFunctionMetadata>;
