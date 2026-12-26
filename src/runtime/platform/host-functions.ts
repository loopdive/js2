// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8920) What every environment needs to answer a finished closed program's questions with functions of the host. */
import { commitDefinedFuncOrdinal, inLiveShiftRange, mintDefinedFunc } from "../../wasm/physical/function-handles.js";
import { liveFunctionShifter } from "../../wasm/physical/live-function-shift.js";
import type { FuncHandle, Instr, ValType } from "../../wasm/model/instructions.js";
import { isDropped } from "../../wasm/physical/started-module.js";
import type { FuncTypeDef, Import, WasmExport, WasmFunction } from "../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";
import { localGet } from "../wasmgc/values/emit-idioms.js";

/** The export that starts a program whose instance does not. */
export const START_UP = "__module_init";

export interface HostFunction {
  readonly module: string;
  readonly name: string;
  readonly params: readonly ValType[];
  readonly results: readonly ValType[];
}

/** A copy of `program` to add to. The functions its instructions name may be renumbered in place: it is used up. */
export function openModule<M extends PhysicalModuleStorage>(program: M): M {
  const { types, imports, functions, globals, exports, funcOrdinalToPosition } = program;
  return {
    ...program,
    types: [...types],
    imports: [...imports],
    functions: [...functions],
    globals: [...globals],
    exports: [...exports],
    funcOrdinalToPosition: [...funcOrdinalToPosition],
  };
}

/** Imports `hosts` into a module without imports, in front of its own functions: the first is function 0. */
export function importHostFunctions(module: PhysicalModuleStorage, hosts: readonly HostFunction[]): Import[] {
  const imports = hosts.map(({ module: from, name, params, results }): Import => {
    const typeIdx = module.types.push({ kind: "func", params: [...params], results: [...results] }) - 1;
    return { module: from, name, desc: { kind: "func", typeIdx } };
  });
  module.imports.push(...imports);
  const shift = liveFunctionShifter(0, hosts.length);
  const moved = (handle: FuncHandle): FuncHandle => (inLiveShiftRange(handle, 0) ? handle + hosts.length : handle);
  for (const { body } of module.functions) shift(body);
  for (const { init } of module.globals) shift(init);
  if (module.startFuncIdx !== undefined) module.startFuncIdx = moved(module.startFuncIdx);
  module.elements = module.elements.map((row) => ({ ...row, funcIndices: row.funcIndices.map(moved) }));
  module.declaredFuncRefs = module.declaredFuncRefs.map(moved);
  module.exports = module.exports.map((entry) =>
    entry.desc.kind === "func" ? { ...entry, desc: { ...entry.desc, index: moved(entry.desc.index) } } : entry,
  );
  return imports;
}

/** Adds a function to the module and answers its index. */
export function defineFunction(
  module: PhysicalModuleStorage,
  name: string,
  { params, results }: Pick<FuncTypeDef, "params" | "results">,
  { locals, body }: Pick<WasmFunction, "locals" | "body">,
): FuncHandle {
  const handle = mintDefinedFunc(module);
  commitDefinedFuncOrdinal(module, handle);
  const typeIdx = module.types.push({ kind: "func", params, results }) - 1;
  module.functions.push({ name, typeIdx, locals, body, exported: false });
  return handle;
}

/** The mutable global `name`, added for the first who asks, and exported if the embedder needs it. */
export function ensureGlobal(
  { globals, exports }: PhysicalModuleStorage,
  name: string,
  type: ValType,
  init: Instr,
  isExported = false,
): number {
  const known = globals.findIndex((global) => global.name === name);
  if (known >= 0) return known;
  const index = globals.push({ name, type, mutable: true, init: [init] }) - 1;
  if (isExported) exports.push({ name, desc: { kind: "global", index } });
  return index;
}

/** The signature of an exported function, and the call of it with the parameters of a function that has the same. */
export function forwardedCall(
  module: PhysicalModuleStorage,
  { desc }: WasmExport,
): { readonly signature: Pick<FuncTypeDef, "params" | "results">; readonly call: Instr[] } {
  const { types, functions, imports } = module;
  const callee = functions[physicalFunctionIndex(module, desc.index) - imports.length]!;
  const { params, results } = types[callee.typeIdx] as FuncTypeDef;
  return {
    signature: { params, results },
    call: [...params.map((_, index) => localGet(index)), { op: "call", funcIdx: desc.index }],
  };
}

/** The export behind a function that begins with `before`. */
export function exportBehind(module: PhysicalModuleStorage, entry: WasmExport, before: Instr[]): WasmExport {
  const { signature, call } = forwardedCall(module, entry);
  const index = defineFunction(module, entry.name, signature, { locals: [], body: [...before, ...call] });
  return { ...entry, desc: { kind: "func", index } };
}

/** Gives the program's own function at `position` another body; nothing where the program has no such function. */
export function replaceBody(
  { functions }: PhysicalModuleStorage,
  position: number | undefined,
  code: Pick<WasmFunction, "locals" | "body">,
): void {
  if (position !== undefined) functions[position] = { ...functions[position]!, ...code };
}

/** Where the one entry of that name is; undefined when there is none. */
export function position(
  rows: readonly { readonly name: string }[],
  sought: string,
  isIt = (name: string): boolean => name === sought,
): number | undefined {
  const found = rows.flatMap(({ name }, at) => (isIt(name) ? [at] : []));
  if (found.length > 1) throw new Error(`host functions: more than one ${sought}`);
  return found[0];
}

/** Of a module, whatever its instructions. */
type Functions = { readonly functions: readonly { readonly name: string }[] };

/** Where the program's function for a contract of `host-time.ts` is. The realm it belongs to starts its name. */
export const contractPosition = ({ functions }: Functions, contract: string): number | undefined =>
  position(functions, contract, (name) => name.endsWith(`:${contract}`));

/** The same for a program that still uses that function. */
export function askedPosition(
  program: { readonly functions: readonly Pick<WasmFunction<{ readonly op: string }>, "name" | "body">[] },
  contract: string,
): number | undefined {
  const at = contractPosition(program, contract);
  return at === undefined || isDropped(program.functions[at]!) ? undefined : at;
}
