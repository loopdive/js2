// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A program in CUDA: the part for the main processor as the input of the shared compiler, and its kernels. */
import { type CProgram, cUnits } from "../c/program.js";
import { Layout } from "../llvm/layout.js";
import { LLVM_LIBRARY } from "../llvm/library.js";
import { LlvmProgram } from "../llvm/module.js";
import { parseLlvm } from "../llvm/parse-module.js";
import { type Kernel, kernelsOf } from "./kernels.js";
import { RUNTIME } from "./runtime.js";

/** What clang writes for each of the two processors, as LLVM's text. */
export interface CudaSource {
  readonly name: string;
  readonly main: string;
  readonly device: string;
}

export interface CudaProgram extends CProgram {
  /** A launch names a kernel by its place in this list. */
  readonly kernels: readonly Kernel[];
}

/** The function that launches a kernel has the kernel's name with this before it. */
const STUB = "__device_stub__";

/** `_Z18__device_stub__add` launches `_Z3add`. */
function launchedKernel(name: string): string | undefined {
  const [, length, plain] = /^_Z(\d+)__device_stub__(.*)$/.exec(name) ?? [];
  if (length) return `_Z${Number(length) - STUB.length}${plain}`;
  return name.startsWith(STUB) ? name.slice(STUB.length) : undefined;
}

export function cudaProgram({ name: fileName, main, device }: CudaSource): CudaProgram {
  const kernels = kernelsOf(device);
  const places = new Map(kernels.map(({ name }, index) => [name, index]));
  const numberOf = (name: string): number | undefined => places.get(launchedKernel(name) ?? "");
  const units = cUnits({ name: "<cuda>", text: LLVM_LIBRARY + RUNTIME });
  const module = new LlvmProgram(parseLlvm(main), Layout.of(main), units, fileName, numberOf);
  const input = module.translate({ position: { file: fileName, line: 1, column: 1 } });
  const { hosts, segments, data } = module;
  return { input, hosts, segments, memorySize: data.size, kernels };
}
