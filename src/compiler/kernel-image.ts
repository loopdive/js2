// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a finished module needs for the kernels of Python's libraries: their memory and the functions of the host. */
import type { KernelImage } from "../frontend/python/staged/kernels.js";
import { pagesOf } from "../backend/linear/memory-image.js";
import type { WasmModule } from "../ir/types.js";
import { connectHosts, defineFunction, openModule, START_UP } from "../runtime/platform/host-functions.js";
import { EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK } from "../shared/contracts/host-time.js";
import { EMBEDDER_WEBGPU_KERNELS, WEBGPU_KERNEL_HOST } from "../shared/contracts/webgpu-kernels-abi.js";

const CLOCKS = [EMBEDDER_CLOCK, EMBEDDER_MONOTONIC_CLOCK];

/** `program` with the image. */
export function withKernelImage(program: WasmModule, { hosts, segments, memorySize }: KernelImage): WasmModule {
  const module = openModule(program);
  module.memories = module.memories.map(() => ({ min: pagesOf(memorySize) }));
  module.dataSegments = [...module.dataSegments, ...segments];
  if (hosts.length === 0) return module;
  module.platformCapabilityImportProvenance = new Map([
    ...(module.platformCapabilityImportProvenance ?? []),
    ...connectHosts(module, hosts).map(
      (entry) => [entry, CLOCKS.find(({ name }) => name === entry.name) ?? EMBEDDER_WEBGPU_KERNELS] as const,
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
