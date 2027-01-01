// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8920) What every environment needs to answer a finished closed program's questions with functions of the host. */
import { commitDefinedFuncOrdinal, inLiveShiftRange, mintDefinedFunc } from "../../wasm/physical/function-handles.js";
import { liveFunctionShifter } from "../../wasm/physical/live-function-shift.js";
import type { HostStub } from "../../shared/contracts/host-stub.js";
import type { FuncHandle, Instr, ValType } from "../../wasm/model/instructions.js";
import { isDropped } from "../../wasm/physical/started-module.js";
import type { FuncTypeDef, Import, WasmExport, WasmFunction } from "../../wasm/model/module-records.js";
import { physicalTypeDefinition } from "../../wasm/physical/type-layout.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { changeBody } from "../../wasm/physical/stored-body.js";
import { importCount, physicalFunctionIndex } from "../../wasm/physical/validate-module.js";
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

type Signature = Pick<HostFunction, "params" | "results">;

/** The signature of the function type `index`. A group of recursive types is one record with several of these indices. */
export function signatureAt({ types }: Pick<PhysicalModuleStorage, "types">, index: number): FuncTypeDef {
  const definition = physicalTypeDefinition(types, index);
  if (definition?.kind !== "func") throw new Error(`host functions: type ${index} is not a function signature`);
  return definition;
}

export function addSignature({ types }: PhysicalModuleStorage, { params, results }: Signature): number {
  types.push({ kind: "func", params: [...params], results: [...results] });
  return types.reduce((count, type) => count + (type.kind === "rec" ? type.types.length : 1), -1);
}

/** Imports `hosts` behind the functions the module imports already and in front of its own. */
export function importHostFunctions(module: PhysicalModuleStorage, hosts: readonly HostFunction[]): Import[] {
  const first = importCount(module, "func");
  const imports = hosts.map(
    ({ module: from, name, ...signature }): Import => ({
      module: from,
      name,
      desc: { kind: "func", typeIdx: addSignature(module, signature) },
    }),
  );
  module.imports.push(...imports);
  const shift = liveFunctionShifter(first, hosts.length);
  const moved = (handle: FuncHandle): FuncHandle => (inLiveShiftRange(handle, first) ? handle + hosts.length : handle);
  for (const fn of module.functions) changeBody(fn, shift);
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
  signature: Signature,
  { locals, body }: Pick<WasmFunction, "locals" | "body">,
): FuncHandle {
  const handle = mintDefinedFunc(module);
  commitDefinedFuncOrdinal(module, handle);
  module.functions.push({ name, typeIdx: addSignature(module, signature), locals, body, exported: false });
  return handle;
}

/**
 * Turns the imports of the open `module` from the one at `first` into functions of its own, which keep their indices.
 * Nobody asks them, so none has an answer that looks like one.
 */
export function fillSlots(module: PhysicalModuleStorage, first: number): void {
  const slots = module.imports.splice(first).map(({ name, desc }): WasmFunction => {
    if (desc.kind !== "func") throw new Error("host functions: a slot is a function");
    const body = signatureAt(module, desc.typeIdx).results.map(
      ({ kind }): Instr => (kind === "f64" ? { op: "f64.const", value: NaN } : { op: "i32.const", value: -1 }),
    );
    return { name, typeIdx: desc.typeIdx, locals: [], body, exported: false };
  });
  module.functions.unshift(...slots);
  module.funcOrdinalToPosition = module.funcOrdinalToPosition.map((position) => position + slots.length);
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
  const { functions, imports } = module;
  const callee = functions[physicalFunctionIndex(module, desc.index) - imports.length]!;
  const { params, results } = signatureAt(module, callee.typeIdx);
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

/** Imports the host's functions as `importHostFunctions` does, and makes each stub call its own. */
export function connectHosts(module: PhysicalModuleStorage, stubs: readonly HostStub[]): Import[] {
  const first = importCount(module, "func");
  const places = stubs.map(({ name }) => position(module.functions, name)!);
  const calls = stubs.map(({ host, from }, index): HostFunction => {
    const { params, results } = signatureAt(module, module.functions[places[index]!]!.typeIdx);
    return { module: from, name: host, params, results };
  });
  const imports = importHostFunctions(module, calls);
  calls.forEach(({ params }, index) =>
    replaceBody(module, places[index], {
      locals: [],
      body: [...params.map((_, param) => localGet(param)), { op: "call", funcIdx: first + index }],
    }),
  );
  return imports;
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
