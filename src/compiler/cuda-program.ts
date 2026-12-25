// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compile a program in CUDA to a WASI command that imports a few functions of a GPU, and kernels for WebGPU. */
import { emitBinary } from "../emit/binary.js";
import { type CudaSource, cudaProgram } from "../frontend/cuda/program.js";
import { wgslOfKernel } from "../ir/backend/wgsl/kernel.js";
import { toAddressedCommand } from "../runtime/platform/wasi/addressed-command.js";
import { compileSourceProgram } from "./source-program.js";

export interface WebGpuKernel {
  readonly name: string;
  readonly wgsl: string;
  /** How many bytes the threads of a group share, without those that a launch asks for. */
  readonly groupMemory: number;
}

export interface WebGpuProgram {
  readonly binary: Uint8Array;
  readonly kernels: readonly WebGpuKernel[];
}

export function compileCuda(source: CudaSource): WebGpuProgram {
  const { input, memorySize, kernels, ...program } = cudaProgram(source);
  const module = compileSourceProgram(input, source.name, "linear", memorySize);
  return {
    binary: emitBinary(toAddressedCommand(module, program)),
    kernels: kernels.map(({ name, code, groupMemory }) => ({ name, wgsl: wgslOfKernel(code), groupMemory })),
  };
}
