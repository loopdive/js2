// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A program that addresses its memory itself, as a WASI command: its memory gets its first contents, the host's
 * functions take the place of the stubs that stand for them, and its start-up becomes `_start`.
 */
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { localGet } from "../../wasmgc/values/emit-idioms.js";
import {
  type HostFunction,
  importHostFunctions,
  openModule,
  position,
  replaceBody,
  START_UP,
} from "../host-functions.js";
import type { FuncTypeDef } from "../../../wasm/model/module-records.js";
import { WASI } from "./system-calls.js";

export interface AddressedProgram {
  /** Without a module, the function is one of WASI. */
  readonly hosts: readonly { readonly name: string; readonly host: string; readonly module?: string }[];
  readonly segments: readonly { readonly offset: number; readonly bytes: Uint8Array }[];
  /** The program's functions that the host can call besides `_start`. */
  readonly exports?: readonly string[];
}

/** `program` belongs to its command afterwards. */
export function toAddressedCommand<M extends PhysicalModuleStorage>(
  program: M,
  { hosts, segments, exports = [] }: AddressedProgram,
): M {
  const module = openModule(program);
  if (module.imports.length) throw new Error("addressed command: the program must be closed");
  const start = module.exports.find(({ name }) => name === START_UP);
  if (!start) throw new Error("addressed command: the program has no start-up");
  module.dataSegments = [...module.dataSegments, ...segments];
  module.exports = [
    { name: "memory", desc: { kind: "memory", index: 0 } },
    { name: "_start", desc: start.desc },
    ...exports.map((exported) => ({
      name: exported,
      desc: module.exports.find(({ name }) => name === exported)!.desc,
    })),
  ];
  const stubs = hosts.map(({ name }) => position(module.functions, name));
  const calls = hosts.map(({ host, module: from = WASI }, index): HostFunction => {
    const { params, results } = module.types[module.functions[stubs[index]!]!.typeIdx] as FuncTypeDef;
    return { module: from, name: host, params, results };
  });
  importHostFunctions(module, calls);
  calls.forEach(({ params }, funcIdx) =>
    replaceBody(module, stubs[funcIdx], {
      locals: [],
      body: [...params.map((_, index) => localGet(index)), { op: "call", funcIdx }],
    }),
  );
  return module;
}
