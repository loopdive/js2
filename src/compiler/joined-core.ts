// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Add the functions of an already compiled numeric module, keeping the caller's indices unchanged. */
import { ByteReader } from "../link/byte-reader.js";
import { copyBody, type IndexMap, type IndexSpace } from "../link/instructions.js";
import type { ParsedObject } from "../link/reader.js";
import { addSignature, defineFunction } from "../runtime/platform/host-functions.js";
import type { Instr } from "../wasm/model/instructions.js";
import type { FuncTypeDef } from "../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../wasm/physical/validate-module.js";
import { bodyWith, numberAt, valueType } from "./joined-library.js";

export function appendCore(
  module: PhysicalModuleStorage,
  core: ParsedObject,
  imports: number[],
  memory: number,
  prefix: string,
): IndexMap {
  const functions = imports.concat(
    core.functions.map(({ typeIdx }, index) => addCoreFunction(module, core, typeIdx, prefix + index, [])),
  );
  const places: Partial<Record<IndexSpace, readonly number[]>> = {
    type: core.types.map((type) => addSignature(module, signatureOf(type))),
    function: functions,
    global: core.globals.map(({ type, mutable, init }) => {
      const value: Instr = { op: "i32.const", value: numberAt(init) };
      return module.globals.push({ name: "", type: valueType(type), mutable, init: [value] }) - 1;
    }),
    table: [module.tables.length],
    memory: [memory],
  };
  const map: IndexMap = (space, index) => {
    const place = places[space]?.[index];
    if (place === undefined) throw new Error(`${core.name}: there is no ${space} ${index}`);
    return place;
  };
  const own = module.functions.length - core.code.length;
  for (const [index, code] of core.code.entries()) {
    const out = bodyWith(code);
    copyBody(new ByteReader(code.body), code.body.length, out, map);
    module.functions[own + index]!.code = out.finish();
  }
  return map;
}

export const signatureOf = ({
  params,
  results,
}: ParsedObject["types"][number]): Pick<FuncTypeDef, "params" | "results"> => ({
  params: params.map(valueType),
  results: results.map(valueType),
});

export function addCoreFunction(
  module: PhysicalModuleStorage,
  core: ParsedObject,
  type: number,
  name: string,
  body: Instr[],
): number {
  return physicalFunctionIndex(
    module,
    defineFunction(module, name, signatureOf(core.types[type]!), { locals: [], body }),
  );
}
