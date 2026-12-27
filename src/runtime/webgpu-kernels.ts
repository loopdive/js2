// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The host of a program with kernels for the graphics processor: it collects what the program asks for and hands it to
 * WebGPU when the program reads a result. The program needs JavaScript Promise Integration for that.
 */
import { WEBGPU_KERNEL_HOST, type WebgpuKernelHost } from "../shared/contracts/webgpu-kernels-abi.js";
import type { GPUBuffer, GPUComputePassEncoder, GPUCommandEncoder, GPUDevice } from "./webgpu-types.js";

/** The arguments of a run, and how far apart those of two runs have to lie. */
const ARGUMENT_BYTES = 96;
const ARGUMENT_STEP = 256;
const MOST_RUNS = 4096;
/** The most workgroups in one direction that every implementation has. */
const MOST_GROUPS = 65535;

const STORAGE = 0x80;
const UNIFORM = 0x40;
const COPY_FROM = 0x04;
const COPY_TO = 0x08;
const MAP_READ = 0x01;
const IN_COMPUTE = 4;

/** A device that can hold as much as the processor allows; undefined where programs with kernels for it cannot run. */
export async function webgpuDevice(
  gpu: { requestAdapter(options?: object): Promise<unknown> } | undefined,
): Promise<GPUDevice | undefined> {
  if (!Suspending) return undefined;
  const adapter = (await gpu?.requestAdapter({ powerPreference: "high-performance" })) as
    | { readonly limits: Record<string, number>; requestDevice(options: object): Promise<GPUDevice> }
    | null
    | undefined;
  if (!adapter) return undefined;
  const { maxBufferSize, maxStorageBufferBindingSize } = adapter.limits;
  return adapter.requestDevice({ requiredLimits: { maxBufferSize, maxStorageBufferBindingSize } });
}

/** JavaScript Promise Integration, which TypeScript does not know yet, and older browsers do not have. */
const { Suspending, promising } = WebAssembly as unknown as {
  readonly Suspending?: new (call: (...args: never[]) => Promise<number>) => WebAssembly.ImportValue;
  promising(call: () => unknown): () => Promise<void>;
};

/** The imports of a program that uses `host`. It has to be started with `waitingCall`, because it waits in `read`. */
export const kernelImports = (host: WebgpuKernelHost): WebAssembly.Imports => ({
  [WEBGPU_KERNEL_HOST]: { ...host, read: new Suspending!(host.read) },
});
export const waitingCall = promising;

/** `host` for a program that `print` shows the output of while it waits, and that ends there when `signal` says so. */
export function observedHost(host: WebgpuKernelHost, print: () => void, signal?: AbortSignal): WebgpuKernelHost {
  const read: WebgpuKernelHost["read"] = async (...places) => {
    print();
    const answer = await host.read(...places);
    signal?.throwIfAborted();
    return answer;
  };
  return { ...host, read };
}

/** `memory` answers the memory of the program, which exists once it has been instantiated. */
export function webgpuKernelHost(device: GPUDevice, memory: () => WebAssembly.Memory): WebgpuKernelHost {
  const { queue } = device;
  const layout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: IN_COMPUTE, buffer: { type: "storage" } },
      { binding: 1, visibility: IN_COMPUTE, buffer: { type: "uniform", hasDynamicOffset: true } },
    ],
  });
  const argumentBuffer = device.createBuffer({ size: MOST_RUNS * ARGUMENT_STEP, usage: UNIFORM | COPY_TO });
  const argumentWords = new Int32Array((MOST_RUNS * ARGUMENT_STEP) / 4);
  const pipelines = new Map<number, object>();
  let shaders: object;
  let tensors: GPUBuffer | undefined;
  let bindings: object;
  let encoder: GPUCommandEncoder | undefined;
  let pass: GPUComputePassEncoder | undefined;
  let runs = 0;
  let failure: string | undefined;
  device.addEventListener("uncapturederror", ({ error }) => (failure ??= error.message));
  void device.lost.then(({ message }) => (failure ??= message || "the graphics processor is gone"));

  function textAt(address: number): string {
    const bytes = new Uint8Array(memory().buffer);
    return new TextDecoder().decode(bytes.slice(address, bytes.indexOf(0, address)));
  }

  function pipeline(shader: number): object {
    let known = pipelines.get(shader);
    if (!known) {
      known = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        compute: { module: shaders, entryPoint: textAt(shader) },
      });
      pipelines.set(shader, known);
    }
    return known;
  }

  /** The commands so far, behind the open pass. */
  function commands(): GPUCommandEncoder {
    pass?.end();
    pass = undefined;
    return (encoder ??= device.createCommandEncoder());
  }

  function submit(): void {
    if (!encoder) return;
    if (runs) queue.writeBuffer(argumentBuffer, 0, argumentWords, 0, (runs * ARGUMENT_STEP) / 4);
    queue.submit([commands().finish()]);
    encoder = undefined;
    runs = 0;
  }

  return {
    start(text) {
      shaders = device.createShaderModule({ code: textAt(text) });
    },

    reserve(size) {
      if (tensors && size <= tensors.size) return;
      const most = Math.min(device.limits.maxBufferSize, device.limits.maxStorageBufferBindingSize);
      if (size > most) throw new Error(`the graphics processor has ${most} bytes for tensors, and these need ${size}`);
      const wanted = Math.min(most, Math.max(1 << 24, 2 * size));
      const larger = device.createBuffer({ size: wanted - (wanted % 4), usage: STORAGE | COPY_FROM | COPY_TO });
      if (tensors) {
        commands().copyBufferToBuffer(tensors, 0, larger, 0, tensors.size);
        submit();
        tensors.destroy();
      }
      tensors = larger;
      bindings = device.createBindGroup({
        layout,
        entries: [
          { binding: 0, resource: { buffer: tensors } },
          { binding: 1, resource: { buffer: argumentBuffer, size: ARGUMENT_BYTES } },
        ],
      });
    },

    run(shader, groups, args, count) {
      if (!groups) return;
      if (runs === MOST_RUNS) submit();
      argumentWords.set(new Int32Array(memory().buffer, args, count), (runs * ARGUMENT_STEP) / 4);
      pass ??= commands().beginComputePass();
      pass.setPipeline(pipeline(shader));
      pass.setBindGroup(0, bindings, [runs++ * ARGUMENT_STEP]);
      const rows = Math.ceil(groups / MOST_GROUPS);
      pass.dispatchWorkgroups(Math.ceil(groups / rows), rows);
    },

    write(to, from, size) {
      // What was asked for before must not see it.
      submit();
      if (size) queue.writeBuffer(tensors!, to, memory().buffer, from, size);
    },

    async read(to, from, size) {
      const result = device.createBuffer({ size: size + 4, usage: MAP_READ | COPY_TO });
      const last = commands();
      last.copyBufferToBuffer(tensors!, 0, result, 0, 4);
      if (size) last.copyBufferToBuffer(tensors!, from, result, 4, size);
      submit();
      await result.mapAsync(MAP_READ).catch((error: Error) => (failure ??= error.message));
      if (failure !== undefined) throw new Error(`WebGPU: ${failure}`);
      const found = result.getMappedRange();
      new Uint8Array(memory().buffer, to, size).set(new Uint8Array(found, 4));
      const [first] = new Int32Array(found, 0, 1);
      result.destroy();
      return first!;
    },
  };
}
