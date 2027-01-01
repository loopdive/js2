// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a program with kernels for the graphics processor imports from its host, under the name of this module: the
 * kernels in C (`packages/frontend-python/src/staged/torch/webgpu/kernels.ts`) call it, `src/runtime/webgpu-kernels.ts` is it.
 * Addresses `to` and `from` of the graphics processor are places in the one buffer that holds everything there.
 */
export const WEBGPU_KERNEL_HOST = "webgpu";

/** The same as a capability that an embedder provides. */
export const EMBEDDER_WEBGPU_KERNELS = { capabilityId: "webgpu-kernels", providerId: "embedder" } as const;

export interface WebgpuKernelHost {
  /** `shaders`: the address of the text in WGSL, which ends with a 0, as that of `shader` below. */
  start(shaders: number): void;
  /** The buffer needs this many bytes from now on. */
  reserve(size: number): void;
  /** Run the entry point `shader` in `groups` workgroups with `count` arguments of 32 bits. */
  run(shader: number, groups: number, args: number, count: number): void;
  /** From the memory of the program to the buffer. */
  write(to: number, from: number, size: number): void;
  /** From the buffer to the memory of the program, which waits for it. The answer is the first number of the buffer. */
  read(to: number, from: number, size: number): Promise<number>;
}
