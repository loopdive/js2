// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The part of WebGPU that `webgpu-kernels.ts` uses: the TypeScript of this repository does not know it yet. */
export interface GPUBuffer {
  readonly size: number;
  mapAsync(mode: number): Promise<void>;
  getMappedRange(): ArrayBuffer;
  destroy(): void;
}

export interface GPUComputePassEncoder {
  setPipeline(pipeline: object): void;
  setBindGroup(index: number, group: object, offsets: readonly number[]): void;
  dispatchWorkgroups(x: number, y: number): void;
  end(): void;
}

export interface GPUCommandEncoder {
  beginComputePass(): GPUComputePassEncoder;
  copyBufferToBuffer(from: GPUBuffer, start: number, to: GPUBuffer, place: number, size: number): void;
  finish(): object;
}

export interface GPUDevice {
  readonly limits: { readonly maxBufferSize: number; readonly maxStorageBufferBindingSize: number };
  readonly lost: Promise<{ readonly message: string }>;
  readonly queue: {
    submit(commands: readonly object[]): void;
    writeBuffer(to: GPUBuffer, place: number, from: BufferSource, start: number, size: number): void;
  };
  addEventListener(name: "uncapturederror", listener: (event: { readonly error: Error }) => void): void;
  createBuffer(description: { readonly size: number; readonly usage: number }): GPUBuffer;
  createBindGroup(description: object): object;
  createBindGroupLayout(description: object): object;
  createCommandEncoder(): GPUCommandEncoder;
  createComputePipeline(description: object): object;
  createPipelineLayout(description: object): object;
  createShaderModule(description: { readonly code: string }): object;
}
