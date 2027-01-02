// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a finished module needs for the kernels of Python's libraries: their memory and the functions of the host. */
import type { KernelImage } from "../../packages/frontend-python/src/staged/kernel-code.js";
import { pagesOf } from "../backend/linear/memory-image.js";
import { emitBinary } from "../emit/binary.js";
import { STACK_POINTER, STACK_SIZE } from "../frontend/addressed-module.js";
import type { WasmModule } from "../ir/types.js";
import { joinFunctions, withCode } from "../link/compiled-functions.js";
import { connectHosts, defineFunction, openModule, START_UP } from "../runtime/platform/host-functions.js";
import { EMBEDDER_RANDOM } from "../shared/contracts/host-random.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK } from "../shared/contracts/host-time.js";
import { EMBEDDER_WEBGPU_KERNELS, WEBGPU_KERNEL_HOST } from "../shared/contracts/webgpu-kernels-abi.js";

const SERVICES = [EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK, EMBEDDER_RANDOM];

export interface CompletedModule {
  readonly module: WasmModule;
  /** Its binary, where functions that were compiled beforehand are in the module as empty ones. */
  readonly emit?: () => { readonly binary: Uint8Array };
}

/** `program` with the image. */
export function withKernelImage(program: WasmModule, image: KernelImage): CompletedModule {
  const { compiled } = image;
  const module = withMemoryAndHosts(program, image);
  if (compiled.length === 0) return { module };
  const codes = new Map<number, Uint8Array>();
  for (const { functions, stubs } of compiled) {
    const linked = joinFunctions(module, functions, stubs, { pointer: STACK_POINTER, size: STACK_SIZE });
    for (const [index, code] of linked) codes.set(index, code);
  }
  return { module, emit: () => ({ binary: withCode(emitBinary(module), codes) }) };
}

export const binaryOf = ({ module, emit }: CompletedModule): Uint8Array => emit?.().binary ?? emitBinary(module);

function withMemoryAndHosts(program: WasmModule, { hosts, segments, memorySize }: KernelImage): WasmModule {
  const module = openModule(program);
  // The backend for linear memory has placed its objects behind the kernels' part.
  const min = pagesOf(memorySize);
  module.memories =
    !module.memories.length && segments.length
      ? [{ min }]
      : module.memories.map((memory) => ({ ...memory, min: Math.max(memory.min, min) }));
  module.dataSegments = [...module.dataSegments, ...segments];
  if (hosts.length === 0) return module;
  module.platformCapabilityImportProvenance = new Map([
    ...(module.platformCapabilityImportProvenance ?? []),
    ...connectHosts(module, hosts).map(
      (entry) => [entry, SERVICES.find(({ name }) => name === entry.name) ?? EMBEDDER_WEBGPU_KERNELS] as const,
    ),
  ]);
  // A program that only asks for the time has none.
  if (module.memories.length) module.exports.push({ name: "memory", desc: { kind: "memory", index: 0 } });
  return module;
}

/** Let the engine call what the host would call first, unless the program waits: no engine waits in a start of its own. */
export function startByItself(module: WasmModule): void {
  if (module.imports.some(({ module: from }) => from === WEBGPU_KERNEL_HOST)) return;
  const { index } = module.exports.find(({ name }) => name === START_UP)!.desc;
  module.exports = module.exports.filter(({ name }) => name !== START_UP);
  module.startFuncIdx =
    module.startFuncIdx === undefined
      ? index
      : defineFunction(
          module,
          "__start",
          { params: [], results: [] },
          { locals: [], body: [module.startFuncIdx, index].map((funcIdx) => ({ op: "call", funcIdx })) },
        );
}
