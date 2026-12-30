// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A command with GC objects can give the rest of its WASI memory to a reactor built by compileC. */
import { OP, TYPE } from "../emit/opcodes.js";
import { parseObject, type ParsedObject } from "../link/reader.js";
import { contractPosition, openModule, replaceBody, signatureAt } from "../runtime/platform/host-functions.js";
import { connectCopies, hostAreaEnd } from "../runtime/platform/wasi/command-module.js";
import { WASI } from "../runtime/platform/wasi/system-calls.js";
import { systemContract } from "../shared/contracts/system-calls.js";
import type { Instr } from "../wasm/model/instructions.js";
import { sameValTypes } from "../wasm/physical/function-types.js";
import type { PhysicalModuleStorage } from "../wasm/physical/module-reservations.js";
import { appendCore, signatureOf } from "./joined-core.js";
import { numberAt } from "./joined-library.js";

export interface WasiReactor {
  /** A trusted compileC library without main. Its stack and data must leave the WASI buffers free. */
  readonly binary: Uint8Array;
  readonly simd?: boolean;
}

function entry(core: ParsedObject, name: string, params: number, results: number): number {
  const item = core.exports.find((row) => row.name === name && row.kind === 0);
  const func = item && core.functions[item.index - core.imports.length];
  const type = func && core.types[func.typeIdx];
  if (
    !item ||
    !type ||
    type.params.length !== params ||
    type.results.length !== results ||
    [...type.params, ...type.results].some((code) => code !== TYPE.i32)
  )
    throw new Error("C reactor: missing or incompatible export " + name);
  return item.index;
}

function hostFunctions(module: PhysicalModuleStorage, core: ParsedObject): number[] {
  return core.imports.map(({ module: from, name, kind, typeIdx }) => {
    const pos = module.imports.findIndex((item) => item.module === from && item.name === name);
    const desc = module.imports[pos]?.desc;
    if (kind !== 0 || from !== WASI || desc?.kind !== "func")
      throw new Error("C reactor: expected a command import for " + name);
    const host = signatureAt(module, desc.typeIdx);
    const wanted = signatureOf(core.types[typeIdx!]!);
    if (!sameValTypes(host.params, wanted.params) || !sameValTypes(host.results, wanted.results))
      throw new Error("C reactor: incompatible import " + name);
    return pos;
  });
}

/** Both sides use memory zero. Only the GC command's host area may precede the C stack and static data. */
function shareMemory(module: PhysicalModuleStorage, core: ParsedObject): void {
  const end = hostAreaEnd(module);
  const [memory] = module.memories;
  if (
    !memory ||
    module.memories.length !== 1 ||
    memory.min !== Math.ceil(end / 65536) ||
    memory.max !== undefined ||
    !module.types.some(({ kind }) => kind !== "func") ||
    module.dataSegments.some((row) => !row.passive && row.offset + row.bytes.length > end)
  )
    throw new Error("C reactor: expected a GC command with only WASI buffers");
  const data = core.data.map(({ target, bytes }) => {
    if (!target || target.memory !== 0 || target.offsetExpr[0] !== OP.i32_const)
      throw new Error("C reactor: expected active data at a constant address");
    const offset = numberAt(target.offsetExpr);
    if (offset < end) throw new Error("C reactor: data overlaps WASI buffers");
    return { offset, bytes };
  });
  module.memories = [{ min: Math.max(memory.min, core.memories[0]!.min) }];
  module.dataSegments = [...module.dataSegments, ...data];
}

export function withReactor<M extends PhysicalModuleStorage>(program: M, options: WasiReactor): M {
  const module = openModule(program);
  const stub = contractPosition(module, systemContract("reactor"));
  if (stub === undefined) throw new Error("C reactor: no binding in this command");
  const core = parseObject("C reactor", options.binary);
  if (
    core.memories.length !== 1 ||
    core.tables.length ||
    core.tags.length ||
    core.elements.length ||
    core.start !== undefined ||
    module.startFuncIdx !== undefined ||
    module.imports.some(({ desc }) => desc.kind !== "func") ||
    core.globals.some(({ type, init }) => type !== TYPE.i32 || init[0] !== OP.i32_const)
  )
    throw new Error("C reactor: incompatible module layout");
  const init = entry(core, "_start", 0, 0);
  const run = entry(core, "reactor", 3, 1);
  shareMemory(module, core);
  if (options.simd) connectCopies(module, true);
  const map = appendCore(module, core, hostFunctions(module, core), 0, "reactor:");
  // The C library's _start initializes its stack once, before the host starts the command.
  module.startFuncIdx = map("function", init);
  replaceBody(module, stub, {
    locals: [],
    body: [
      ...[0, 1, 2].flatMap((index): Instr[] => [{ op: "local.get", index }, { op: "i32.trunc_sat_f64_s" }]),
      { op: "call", funcIdx: map("function", run) },
      { op: "f64.convert_i32_s" },
    ],
  });
  return module;
}
